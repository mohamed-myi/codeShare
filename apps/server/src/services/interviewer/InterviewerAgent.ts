import type {
  ExecutionResult,
  InterviewerMessage,
  InterviewerStatePayload,
  InterviewerTrigger,
  Problem,
} from "@codeshare/shared";
import { INTERVIEWER_LIMITS, SocketEvents } from "@codeshare/shared";
import { roomCodeLogFields } from "../../lib/logger.js";
import { appMetrics } from "../../lib/metrics/appMetrics.js";
import type { Room } from "../../models/Room.js";
import {
  type AgentDeps,
  type AgentRoomAccess,
  type Emission,
  messageEmission,
} from "./agentDeps.js";
import { InterventionFlow } from "./agentIntervention.js";
import { ProblemFlow } from "./agentProblem.js";
import { ScorecardFlow } from "./agentScorecard.js";
import {
  appendMessage,
  idleSession,
  type MessageInput,
  recordEdit,
  recordExecution,
  startCoding,
} from "./agentSession.js";
import { DocObserver } from "./docObserver.js";
import { INTERVIEW_OVER, isInterviewOver } from "./interviewerRoom.js";
import type { AgentSnapshot } from "./interviewerState.js";
import { DEFAULT_TRIGGER_CONFIG, type TriggerConfig } from "./triggerEngine.js";

export type { AgentDeps as InterviewerAgentDeps, AgentRoomAccess };

const DEFAULT_EVALUATION_INTERVAL_MS = 5_000;

/** Room counters the agent decides with; refreshed from each read and each reservation. */
export interface AgentBudget {
  used: number;
  lastAt: number | null;
}

/**
 * One agent per room session. Observes the shared Yjs document, decides when to speak via
 * the deterministic trigger engine, and uses the LLM only to phrase (or veto) an
 * intervention. Every emit follows a save of its state, so a runner that lost its lease
 * says nothing. All failures degrade to silence: the agent must never break the room.
 */
export class InterviewerAgent {
  readonly deps: AgentDeps;
  readonly triggerConfig: TriggerConfig;
  readonly now: () => number;
  readonly doc: DocObserver;
  session: AgentSnapshot;
  room: Room;
  budget: AgentBudget;
  problem: Problem | null = null;
  destroyed = false;

  private timer: NodeJS.Timeout | null = null;
  private changeCount = 0;
  private savedCount = 0;
  private readonly problems: ProblemFlow;
  private readonly interventions: InterventionFlow;
  private readonly scorecards: ScorecardFlow;

  constructor(deps: AgentDeps) {
    this.deps = deps;
    this.triggerConfig = { ...DEFAULT_TRIGGER_CONFIG, ...deps.triggerConfig };
    this.now = deps.now ?? Date.now;
    this.session = deps.restored ? structuredClone(deps.restored) : idleSession();
    this.room = deps.room;
    this.budget = budgetOf(deps.room);
    this.doc = new DocObserver({
      roomCode: deps.room.roomCode,
      retainDoc: deps.retainDoc,
      logger: deps.logger,
      now: this.now,
      onEdit: (edit) => {
        recordEdit(this.session, edit);
        this.touch();
      },
    });
    this.problems = new ProblemFlow(this);
    this.interventions = new InterventionFlow(this);
    this.scorecards = new ScorecardFlow(this);
  }

  get roomCode(): string {
    return this.room.roomCode;
  }

  /** Starts ticking; resolves once the state is announced and the first tick ran. */
  async start(): Promise<void> {
    if (this.timer || this.destroyed) {
      return;
    }
    this.timer = setInterval(
      () => void this.refreshAndTick(),
      this.deps.evaluationIntervalMs ?? DEFAULT_EVALUATION_INTERVAL_MS,
    );
    this.timer.unref();
    await this.guard("interviewer_start_failed", async () => {
      await this.scorecards.resume();
      await this.tick();
    });
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.doc.close();
  }

  getStatePayload(): InterviewerStatePayload {
    return {
      enabled: this.room.interviewerEnabled,
      phase: this.session.phase,
      interventionsUsed: this.budget.used,
      interventionLimit: this.triggerConfig.maxInterventions,
      transcript: this.session.transcript.slice(-INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES),
    };
  }

  snapshot(): AgentSnapshot {
    return structuredClone(this.session);
  }

  hasUnsavedChanges(): boolean {
    return this.changeCount > this.savedCount;
  }

  /** Reads the room again. False when the room is gone or the session no longer runs. */
  async refreshRoom(): Promise<boolean> {
    const room = await this.deps.rooms.get();
    if (!room || this.destroyed) {
      return false;
    }
    this.room = room;
    this.budget = budgetOf(room);
    return true;
  }

  /** Evaluation tick: arms new sessions, attaches the doc, checks triggers. */
  async tick(): Promise<void> {
    // From the start of a wrap-up, the session keeps its problem until the scorecard ends it.
    if (this.destroyed || this.scorecards.isWrapping || this.session.phase === "wrapped") {
      return;
    }
    // Kept synchronous up to the first await, so a tick claims the LLM before later events.
    if (!this.problems.isReady()) {
      await this.problems.catchUp();
      return;
    }
    this.doc.attachIfNeeded();
    await this.interventions.onTick();
  }

  async handleUserMessage(text: string, authorName: string, socketId?: string): Promise<void> {
    if (!this.isAccepting()) {
      return;
    }
    if (this.room.mode === "interview") {
      if (!(await this.refreshRoom()) || !this.isAccepting()) {
        return;
      }
      if (this.isPastSessionProblem()) {
        // The handler can't tell the session's problem, so the answer comes from here.
        // Older instances omit the socket id. Only a candidate can chat in interview mode.
        const sender =
          socketId ?? this.room.users.find((user) => user.role === "candidate")?.socketId;
        if (sender && (await this.deps.durability.holdsLease()) && !this.destroyed) {
          this.deps.io.to(sender).emit(SocketEvents.INTERVIEWER_ERROR, { message: INTERVIEW_OVER });
        }
        return;
      }
    }
    const message = appendMessage(this.session, { role: "user", text, authorName });
    const trigger: InterviewerTrigger =
      this.session.phase === "awaiting_approach" ? "approach_reply" : "user_message";
    startCoding(this.session, this.now());
    this.touch();
    this.deps.logger.info({
      event: "interviewer_user_message",
      ...roomCodeLogFields(this.roomCode),
      trigger,
    });
    const isEchoed = this.commit([messageEmission(message)]);
    // Direct replies skip the cooldown (ignoring a question feels broken) but
    // still consume the intervention budget so chat cannot bypass spend caps.
    await this.interventions.intervene(trigger, { bypassCooldown: true });
    await isEchoed;
  }

  async handleExecutionResult(result: ExecutionResult): Promise<void> {
    if (!this.isAccepting()) {
      return;
    }
    if (this.room.mode === "interview" && !(await this.isOnSessionProblem())) {
      return;
    }
    recordExecution(this.session.history, result);
    startCoding(this.session, this.now());
    this.touch();

    if (result.type === "submit" && result.passed === result.total && result.total > 0) {
      this.session.history.solved = true;
      void this.scorecards.wrapUp("solved");
      return;
    }
    void this.flush();
    if (result.passed < result.total) {
      // Failure feedback is time-critical; bypass the cooldown but keep budget.
      void this.interventions.intervene("execution_failed", { bypassCooldown: true });
    }
  }

  async endInterview(): Promise<void> {
    if (this.destroyed || !this.problem || this.session.phase === "wrapped") {
      return;
    }
    await this.scorecards.wrapUp("session_end");
  }

  async noteCustomTestAdded(): Promise<void> {
    if (this.room.mode === "interview" && !(await this.isOnSessionProblem(false))) {
      return;
    }
    this.session.history.customTestsAdded += 1;
    this.touch();
    void this.flush();
  }

  /** Sends the current state to the room. */
  async announce(): Promise<boolean> {
    return this.commit([this.stateEmission()]);
  }

  /** Saves unsaved changes, such as edit signals, without emitting. */
  async flush(): Promise<boolean> {
    return this.hasUnsavedChanges() ? this.commit([]) : true;
  }

  /** Saves the state, then emits. Emits nothing when the save fails or the agent stopped. */
  async commit(emissions: Emission[]): Promise<boolean> {
    const version = this.changeCount;
    const isSaved = await this.deps.durability.persist(this.snapshot());
    if (!isSaved || this.destroyed) {
      return false;
    }
    this.savedCount = Math.max(this.savedCount, version);
    const room = this.deps.io.to(this.roomCode);
    for (const [event, payload] of emissions) {
      room.emit(event, payload);
    }
    return true;
  }

  /** Appends an interviewer message and commits it, with the state when `withState` is set. */
  async speak(
    input: Omit<MessageInput, "role">,
    options: { withState?: boolean; before?: Emission[]; after?: Emission[] } = {},
  ): Promise<boolean> {
    const message = this.append({ ...input, role: "interviewer" });
    const emissions = [...(options.before ?? []), messageEmission(message)];
    if (options.withState) emissions.push(this.stateEmission());
    if (!(await this.commit([...emissions, ...(options.after ?? [])]))) {
      return false;
    }
    appMetrics.interviewerInterventions.inc();
    this.deps.logger.info({
      event: "interviewer_message_sent",
      ...roomCodeLogFields(this.roomCode),
      trigger: input.trigger,
      line_ref: input.lineRef,
      interventions_used: this.budget.used,
    });
    return true;
  }

  append(input: MessageInput): InterviewerMessage {
    const message = appendMessage(this.session, input);
    this.touch();
    return message;
  }

  stateEmission(): Emission {
    return [SocketEvents.INTERVIEWER_STATE, this.getStatePayload()];
  }

  touch(): void {
    this.changeCount += 1;
  }

  async runLLM<T>(operation: () => Promise<T>): Promise<T> {
    return this.deps.llmLimiter ? this.deps.llmLimiter.run(operation) : operation();
  }

  /** Runs a background step; a failure is logged, never thrown. */
  async guard(event: string, step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.deps.logger.error(
        { event, err: error, ...roomCodeLogFields(this.roomCode) },
        "Interviewer step failed",
      );
    }
  }

  /** The session has a problem and isn't wrapped up, so room events can reach it. */
  private isAccepting(): boolean {
    return !this.destroyed && this.problem !== null && this.session.phase !== "wrapped";
  }

  /**
   * After the end of an interview the session stays on the problem it was on, while the room
   * may move on. Run results, custom tests and chat from the newer problem don't belong to it.
   */
  private isPastSessionProblem(): boolean {
    return isInterviewOver(this.room) && this.room.problemId !== this.session.armedProblemId;
  }

  /**
   * Reads the room again, so a pick made since the last tick is seen, then checks the event
   * still belongs to the session. Only interview rooms need it: they are the only ones that
   * can end. Collaboration rooms skip the read, so their events stay synchronous.
   */
  private async isOnSessionProblem(needsProblem = true): Promise<boolean> {
    if (!(await this.refreshRoom())) {
      return false;
    }
    return (!needsProblem || this.isAccepting()) && !this.isPastSessionProblem();
  }

  private async refreshAndTick(): Promise<void> {
    await this.guard("interviewer_tick_failed", async () => {
      if (await this.refreshRoom()) await this.tick();
    });
  }
}

function budgetOf(room: Room): AgentBudget {
  return {
    used: room.interviewerInterventionsUsed,
    lastAt: room.interviewerLastInterventionAt,
  };
}
