import crypto from "node:crypto";
import type {
  ExecutionResult,
  InterviewerMessage,
  InterviewerStatePayload,
  InterviewerTrigger,
  Problem,
} from "@codeshare/shared";
import { INTERVIEWER_LIMITS, interventionResponseSchema, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server } from "socket.io";
import type * as Y from "yjs";
import type { OpenAICompleteOptions, OpenAIMessage } from "../../clients/OpenAIClient.js";
import { roomCodeLogFields } from "../../lib/logger.js";
import { appMetrics } from "../../lib/metrics/appMetrics.js";
import type { OperationLimiter } from "../../lib/operationLimiter.js";
import {
  type InterviewerRoomView,
  interviewerViewOf,
  type Reservation,
  reserveIntervention,
  reserveScorecard,
} from "../../models/interviewerBudget.js";
import type { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { type DocLease, DocUnavailableError } from "../../ws/roomDocs.js";
import { buildInterventionMessages, INTERVENTION_JSON_SCHEMA } from "./prompts.js";
import {
  type ExecutionHistory,
  generateScorecard,
  summarizeExecutionHistory,
} from "./ScorecardService.js";
import {
  DEFAULT_TRIGGER_CONFIG,
  type EditEvent,
  evaluateTriggers,
  type TriggerConfig,
} from "./triggerEngine.js";

const EDIT_BUFFER_LIMIT = 300;
const DEFAULT_EVALUATION_INTERVAL_MS = 5_000;
const DEFAULT_MAX_SCORECARDS = 3;

type Phase = InterviewerStatePayload["phase"];
type ScorecardTrigger = "solved" | "session_end";

export interface InterviewerAgentDeps {
  io: Server;
  logger: Logger;
  roomCode: string;
  // Spend caps and the problem are read and changed only through the store.
  store: Pick<RoomStore, "get" | "update">;
  /** Keeps the room's doc loaded on this instance while the agent observes it. */
  retainDoc: (roomCode: string) => Promise<DocLease>;
  findProblem: (problemId: string) => Promise<Problem | null>;
  complete: (messages: OpenAIMessage[], options?: OpenAICompleteOptions) => Promise<string>;
  reserveLLMCall: () => Promise<boolean>;
  llmLimiter?: OperationLimiter;
  triggerConfig?: Partial<TriggerConfig>;
  evaluationIntervalMs?: number;
  maxScorecards?: number;
  now?: () => number;
}

/**
 * One agent per room. Observes the shared Yjs document server-side, decides
 * when to speak via the deterministic trigger engine, and uses the LLM only
 * to phrase (or veto) an already-justified intervention. All failures degrade
 * to silence -- the agent must never block or break the room.
 */
export class InterviewerAgent {
  private readonly deps: InterviewerAgentDeps;
  private readonly triggerConfig: TriggerConfig;
  private readonly now: () => number;

  private phase: Phase = "awaiting_approach";
  private transcript: InterviewerMessage[] = [];
  private edits: EditEvent[] = [];
  private lastEditAt: number | null = null;
  private charsSinceLastAnalysis = 0;
  private codingStartedAt: number | null = null;
  private sessionStartedAt: number | null = null;
  private armedProblemId: string | null = null;
  private problem: Problem | null = null;
  private history: ExecutionHistory = {
    runAttempts: 0,
    submitAttempts: 0,
    bestPassed: 0,
    bestTotal: 0,
    solved: false,
    customTestsAdded: 0,
  };

  private timer: NodeJS.Timeout | null = null;
  private observedDoc: Y.Doc | null = null;
  private docLease: DocLease | null = null;
  private docRequest: Promise<void> | null = null;
  private previousCode = "";
  private llmBusy = false;
  private isWrapping = false;
  private destroyed = false;
  // Last room values read or written, for the state payload.
  private view: InterviewerRoomView = {
    interviewerEnabled: true,
    interviewerInterventionsUsed: 0,
  };
  private readonly onDocUpdate = () => this.recordDocChange();

  constructor(deps: InterviewerAgentDeps) {
    this.deps = deps;
    this.triggerConfig = { ...DEFAULT_TRIGGER_CONFIG, ...deps.triggerConfig };
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.timer || this.destroyed) {
      return;
    }
    this.timer = setInterval(
      () => void this.tick(),
      this.deps.evaluationIntervalMs ?? DEFAULT_EVALUATION_INTERVAL_MS,
    );
    this.timer.unref();
    void this.tick();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.detachDoc();
  }

  getStatePayload(): InterviewerStatePayload {
    return {
      enabled: this.view.interviewerEnabled,
      phase: this.phase,
      interventionsUsed: this.view.interviewerInterventionsUsed,
      interventionLimit: this.triggerConfig.maxInterventions,
      transcript: this.transcript.slice(-INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES),
    };
  }

  /** Records room values committed elsewhere, such as the toggle. */
  observeRoom(view: InterviewerRoomView): void {
    this.view = { ...view };
  }

  /** Evaluation tick: arms new sessions, attaches the doc, checks triggers. */
  async tick(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    const room = await this.readRoom();
    if (!room || this.destroyed) {
      return;
    }

    if (room.problemId !== this.armedProblemId) {
      await this.armSession(room.problemId);
      return;
    }

    if (!this.problem || this.phase === "wrapped") {
      return;
    }

    this.attachDocIfNeeded();

    const trigger = evaluateTriggers(
      {
        now: this.now(),
        phase: this.phase,
        edits: this.edits,
        lastEditAt: this.lastEditAt,
        charsSinceLastAnalysis: this.charsSinceLastAnalysis,
        codingStartedAt: this.codingStartedAt,
        lastInterventionAt: room.interviewerLastInterventionAt,
        interventionsUsed: room.interviewerInterventionsUsed,
      },
      this.triggerConfig,
    );

    if (trigger) {
      await this.intervene(trigger);
    }
  }

  /** A snapshot of the room, or undefined when it's gone or the store fails. */
  private async readRoom(): Promise<Room | undefined> {
    try {
      const room = await this.deps.store.get(this.deps.roomCode);
      if (room) this.observeRoom(interviewerViewOf(room));
      return room;
    } catch (error) {
      this.deps.logger.warn(
        {
          event: "interviewer_room_read_failed",
          err: error,
          ...roomCodeLogFields(this.deps.roomCode),
        },
        "Interviewer could not read the room; staying silent",
      );
      return undefined;
    }
  }

  async handleUserMessage(displayName: string, text: string): Promise<void> {
    if (this.destroyed || !this.problem || this.phase === "wrapped") {
      return;
    }

    this.appendMessage({ role: "user", text });
    const trigger: InterviewerTrigger =
      this.phase === "awaiting_approach" ? "approach_reply" : "user_message";
    if (this.phase === "awaiting_approach") {
      this.phase = "coding";
      this.codingStartedAt = this.now();
    }
    this.deps.logger.info({
      event: "interviewer_user_message",
      ...roomCodeLogFields(this.deps.roomCode),
      display_name: displayName,
      trigger,
    });
    // Direct replies skip the cooldown (ignoring a question feels broken) but
    // still consume the intervention budget so chat cannot bypass spend caps.
    await this.intervene(trigger, { bypassCooldown: true });
  }

  handleExecutionResult(result: ExecutionResult): void {
    if (this.destroyed || !this.problem || this.phase === "wrapped") {
      return;
    }

    if (result.type === "run") {
      this.history.runAttempts += 1;
    } else {
      this.history.submitAttempts += 1;
    }
    if (result.total >= this.history.bestTotal && result.passed > this.history.bestPassed) {
      this.history.bestPassed = result.passed;
      this.history.bestTotal = result.total;
    } else if (this.history.bestTotal === 0) {
      this.history.bestTotal = result.total;
      this.history.bestPassed = result.passed;
    }
    if (this.phase === "awaiting_approach") {
      this.phase = "coding";
      this.codingStartedAt = this.now();
    }

    if (result.type === "submit" && result.passed === result.total && result.total > 0) {
      this.history.solved = true;
      void this.wrapUp("solved");
      return;
    }

    if (result.passed < result.total) {
      // Failure feedback is time-critical; bypass the cooldown but keep budget.
      void this.intervene("execution_failed", { bypassCooldown: true });
    }
  }

  async endInterview(): Promise<void> {
    if (this.destroyed || !this.problem || this.phase === "wrapped") {
      return;
    }
    await this.wrapUp("session_end");
  }

  noteCustomTestAdded(): void {
    this.history.customTestsAdded += 1;
  }

  private async armSession(problemId: string | null): Promise<void> {
    this.armedProblemId = problemId;
    this.problem = null;
    if (!this.armedProblemId) {
      return;
    }

    let loadedProblem: Problem | null = null;
    try {
      loadedProblem = await this.deps.findProblem(this.armedProblemId);
    } catch (error) {
      this.deps.logger.error(
        {
          event: "interviewer_problem_load_failed",
          err: error,
          ...roomCodeLogFields(this.deps.roomCode),
        },
        "Interviewer could not load the selected problem",
      );
      return;
    }
    // The room's problem may have switched again while findProblem was in
    // flight; abandon this arm and let the next tick handle the newer one.
    if (!loadedProblem || this.destroyed) {
      return;
    }
    const current = await this.readRoom();
    if (current?.problemId !== this.armedProblemId || this.destroyed) {
      return;
    }
    this.problem = loadedProblem;

    this.phase = "awaiting_approach";
    this.sessionStartedAt = this.now();
    this.codingStartedAt = this.now();
    this.edits = [];
    this.lastEditAt = null;
    this.charsSinceLastAnalysis = 0;
    this.history = {
      runAttempts: 0,
      submitAttempts: 0,
      bestPassed: 0,
      bestTotal: 0,
      solved: false,
      customTestsAdded: 0,
    };
    this.detachDoc();
    this.attachDocIfNeeded();

    // The opener is deterministic: no LLM call needed to say hello.
    this.sendInterviewerMessage(
      `Hi, I'll be your interviewer for "${this.problem.title}". Before you write any code, walk me through your approach -- what's your plan?`,
      "session_start",
    );
    this.emitState();
  }

  private attachDocIfNeeded(): void {
    if (this.observedDoc || this.docRequest || this.destroyed) {
      return;
    }
    this.docRequest = this.deps.retainDoc(this.deps.roomCode).then(
      (lease) => {
        this.docRequest = null;
        if (this.destroyed || this.observedDoc) {
          lease.release();
          return;
        }
        this.docLease = lease;
        this.observedDoc = lease.doc;
        this.previousCode = lease.doc.getText("monaco").toString();
        lease.doc.on("update", this.onDocUpdate);
      },
      (error: unknown) => {
        this.docRequest = null;
        this.deps.logger.warn(
          {
            event: "interviewer_doc_load_failed",
            err: error,
            ...roomCodeLogFields(this.deps.roomCode),
          },
          "Interviewer could not load the room's code; it retries on the next tick",
        );
      },
    );
  }

  private detachDoc(): void {
    if (this.observedDoc) {
      this.observedDoc.off("update", this.onDocUpdate);
      this.observedDoc = null;
    }
    this.docLease?.release();
    this.docLease = null;
    this.previousCode = "";
  }

  private recordDocChange(): void {
    if (!this.observedDoc || this.destroyed) {
      return;
    }
    const code = this.observedDoc.getText("monaco").toString();
    const sizeDelta = code.length - this.previousCode.length;

    let firstDiff = 0;
    const minLength = Math.min(code.length, this.previousCode.length);
    while (firstDiff < minLength && code[firstDiff] === this.previousCode[firstDiff]) {
      firstDiff += 1;
    }
    let line = 1;
    for (let i = 0; i < firstDiff; i++) {
      if (code[i] === "\n") {
        line += 1;
      }
    }

    this.previousCode = code;
    const at = this.now();
    this.edits.push({ at, sizeDelta, line });
    if (this.edits.length > EDIT_BUFFER_LIMIT) {
      this.edits.splice(0, this.edits.length - EDIT_BUFFER_LIMIT);
    }
    this.lastEditAt = at;
    this.charsSinceLastAnalysis += Math.abs(sizeDelta);
  }

  /** Waits for a pending load, so a prompt never gets empty code by mistake. */
  private async currentCode(): Promise<string> {
    if (!this.observedDoc) {
      this.attachDocIfNeeded();
      await this.docRequest;
    }
    if (!this.observedDoc) throw new DocUnavailableError("load_failed");
    return this.observedDoc.getText("monaco").toString();
  }

  private async intervene(
    trigger: InterviewerTrigger,
    options?: { bypassCooldown?: boolean },
  ): Promise<void> {
    const problem = this.problem;
    if (this.llmBusy || !problem || this.phase === "wrapped") {
      return;
    }
    // Busy before the store call, so a second trigger can't reserve too.
    this.llmBusy = true;
    try {
      // Read first, so code that can't load spends no budget and starts no cooldown.
      const code = await this.readCodeForPrompt(trigger);
      if (code === undefined || this.problem !== problem) {
        return;
      }
      // Every LLM attempt consumes budget and starts the cooldown, even if the
      // model chooses silence: the spend happened either way.
      const reserved = await this.updateRoom("reserve_intervention", (room) =>
        reserveIntervention(room, {
          nowMs: this.now(),
          maxInterventions: this.triggerConfig.maxInterventions,
          cooldownMs: this.triggerConfig.cooldownMs,
          bypassCooldown: options?.bypassCooldown ?? false,
        }),
      );
      if (!reserved?.ok || this.destroyed || (this.phase as Phase) === "wrapped") {
        return;
      }
      this.view = { ...this.view, interviewerInterventionsUsed: reserved.used };
      if (trigger === "milestone") {
        this.charsSinceLastAnalysis = 0;
      }
      // One premature-coding nudge maximum: after it, treat the candidate as
      // coding so the trigger cannot re-fire every cooldown and drain the budget.
      if (trigger === "premature_coding") {
        this.phase = "coding";
        this.codingStartedAt = this.now();
      }
      await this.askModel(trigger, code);
    } finally {
      this.llmBusy = false;
    }
  }

  /** Runs a room change through the store. Undefined when the room is gone or the store fails. */
  private async updateRoom<T>(action: string, mutate: (room: Room) => T): Promise<T | undefined> {
    try {
      return await this.deps.store.update(this.deps.roomCode, mutate);
    } catch (error) {
      this.deps.logger.error(
        {
          event: "interviewer_room_update_failed",
          err: error,
          ...roomCodeLogFields(this.deps.roomCode),
          action,
        },
        "Interviewer could not update the room",
      );
      return undefined;
    }
  }

  /** Undefined, and logged, when the code can't load. */
  private async readCodeForPrompt(trigger: InterviewerTrigger): Promise<string | undefined> {
    try {
      return await this.currentCode();
    } catch (error) {
      this.deps.logger.error(
        {
          event: "interviewer_intervention_failed",
          err: error,
          ...roomCodeLogFields(this.deps.roomCode),
          trigger,
        },
        "Interviewer intervention failed; staying silent",
      );
      return undefined;
    }
  }

  private async askModel(trigger: InterviewerTrigger, code: string): Promise<void> {
    const problem = this.problem;
    if (!problem) {
      return;
    }
    const llmStart = Date.now();
    try {
      if (!(await this.deps.reserveLLMCall())) {
        this.deps.logger.warn({
          event: "interviewer_llm_quota_exhausted",
          ...roomCodeLogFields(this.deps.roomCode),
          trigger,
        });
        return;
      }

      const messages = buildInterventionMessages({
        problem,
        code,
        transcript: this.transcript,
        trigger,
        elapsedMs: this.now() - (this.sessionStartedAt ?? this.now()),
        lastExecutionSummary:
          this.history.runAttempts + this.history.submitAttempts > 0
            ? summarizeExecutionHistory(this.history)
            : undefined,
      });

      const raw = await this.runLLM(() =>
        this.deps.complete(messages, {
          jsonSchema: INTERVENTION_JSON_SCHEMA,
          temperature: 0.6,
          maxTokens: 300,
        }),
      );
      appMetrics.llmLatencyMs.record(Date.now() - llmStart);

      const parsed = interventionResponseSchema.parse(JSON.parse(raw));
      if (parsed.action === "none" || !parsed.message.trim()) {
        this.deps.logger.info({
          event: "interviewer_intervention_skipped",
          ...roomCodeLogFields(this.deps.roomCode),
          trigger,
          reason: "model_chose_silence",
        });
        return;
      }

      // The session may have wrapped (submit passed, scorecard sent) while the
      // completion was in flight; a late chat message after the scorecard
      // reads as broken, so drop it.
      if ((this.phase as Phase) === "wrapped" || this.destroyed) {
        this.deps.logger.info({
          event: "interviewer_intervention_skipped",
          ...roomCodeLogFields(this.deps.roomCode),
          trigger,
          reason: "session_wrapped_mid_flight",
        });
        return;
      }

      this.sendInterviewerMessage(parsed.message.trim(), trigger, parsed.lineRef ?? undefined);
    } catch (error) {
      this.deps.logger.error(
        {
          event: "interviewer_intervention_failed",
          err: error,
          ...roomCodeLogFields(this.deps.roomCode),
          trigger,
          duration_ms: Date.now() - llmStart,
        },
        "Interviewer intervention failed; staying silent",
      );
    }
  }

  private async wrapUp(trigger: ScorecardTrigger): Promise<void> {
    // Wrapping blocks a second scorecard while the reservation is in flight.
    if (!this.problem || this.isWrapping) {
      return;
    }
    this.isWrapping = true;
    try {
      if (!(await this.claimScorecard(trigger)) || this.destroyed) {
        return;
      }
      await this.sendScorecard(trigger);
    } finally {
      this.isWrapping = false;
    }
  }

  private async sendScorecard(trigger: ScorecardTrigger): Promise<void> {
    this.phase = "wrapped";
    this.emitState();

    if (trigger === "solved") {
      this.sendInterviewerMessage(
        "Nice work -- that's all test cases passing. Let me put together your scorecard.",
        "solved",
      );
    }

    this.deps.io
      .to(this.deps.roomCode)
      .emit(SocketEvents.SCORECARD_PENDING, { requestedBy: trigger });

    const llmStart = Date.now();
    try {
      const code = await this.codeForScorecard();
      if (!(await this.deps.reserveLLMCall())) {
        throw new Error("Daily LLM quota exhausted before scorecard generation.");
      }
      const scorecard = await this.runLLM(() =>
        generateScorecard(
          { complete: this.deps.complete },
          {
            problem: this.problem as Problem,
            code,
            transcript: this.transcript,
            history: this.history,
            durationMs: this.now() - (this.sessionStartedAt ?? this.now()),
          },
        ),
      );
      appMetrics.llmLatencyMs.record(Date.now() - llmStart);
      appMetrics.scorecardsGenerated.inc();
      this.deps.io.to(this.deps.roomCode).emit(SocketEvents.SCORECARD_READY, scorecard);
      this.deps.logger.info({
        event: "interviewer_scorecard_generated",
        ...roomCodeLogFields(this.deps.roomCode),
        trigger,
        duration_ms: Date.now() - llmStart,
      });
    } catch (error) {
      this.deps.logger.error(
        {
          event: "interviewer_scorecard_failed",
          err: error,
          ...roomCodeLogFields(this.deps.roomCode),
          duration_ms: Date.now() - llmStart,
        },
        "Scorecard generation failed",
      );
      this.deps.io.to(this.deps.roomCode).emit(SocketEvents.INTERVIEWER_ERROR, {
        message: "Scorecard generation failed. You can try End Interview again.",
      });
      // Re-open so the user can retry.
      this.phase = "coding";
      this.emitState();
    }
  }

  /** A failed read isn't a scorecard attempt, so it gives the reserved slot back. */
  private async codeForScorecard(): Promise<string> {
    try {
      return await this.currentCode();
    } catch (error) {
      // Not retried: a second decrement would free a slot that was used.
      await this.updateRoom("release_scorecard", (room) => {
        room.interviewerScorecardsUsed = Math.max(0, room.interviewerScorecardsUsed - 1);
      });
      throw error;
    }
  }

  /** Counts a scorecard attempt against the room cap, or emits an error when it can't. */
  private async claimScorecard(trigger: ScorecardTrigger): Promise<boolean> {
    const limit = this.deps.maxScorecards ?? DEFAULT_MAX_SCORECARDS;
    const reserved: Reservation | undefined = await this.updateRoom("reserve_scorecard", (room) =>
      reserveScorecard(room, limit),
    );
    if (reserved?.ok) {
      return true;
    }
    if (!reserved) {
      this.emitError("The scorecard could not be started. You can try End Interview again.");
      return false;
    }

    this.deps.logger.warn({
      event: "interviewer_scorecard_rejected",
      ...roomCodeLogFields(this.deps.roomCode),
      trigger,
      reason: "room_scorecard_limit_reached",
      scorecards_used: reserved.used,
      scorecard_limit: limit,
    });
    this.emitError(`Scorecard limit for this room reached (${limit}/${limit}).`);
    return false;
  }

  private emitError(message: string): void {
    this.deps.io.to(this.deps.roomCode).emit(SocketEvents.INTERVIEWER_ERROR, { message });
  }

  private async runLLM<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.deps.llmLimiter) {
      return operation();
    }
    return this.deps.llmLimiter.run(operation);
  }

  private appendMessage(input: {
    role: InterviewerMessage["role"];
    text: string;
    trigger?: InterviewerTrigger;
    lineRef?: number;
  }): InterviewerMessage {
    const message: InterviewerMessage = {
      id: crypto.randomUUID(),
      role: input.role,
      text: input.text,
      timestamp: new Date().toISOString(),
      ...(input.lineRef !== undefined ? { lineRef: input.lineRef } : {}),
      ...(input.trigger !== undefined ? { trigger: input.trigger } : {}),
    };
    this.transcript.push(message);
    if (this.transcript.length > INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES) {
      this.transcript.splice(
        0,
        this.transcript.length - INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES,
      );
    }
    this.deps.io.to(this.deps.roomCode).emit(SocketEvents.INTERVIEWER_MESSAGE, message);
    return message;
  }

  private sendInterviewerMessage(
    text: string,
    trigger: InterviewerTrigger,
    lineRef?: number,
  ): void {
    this.appendMessage({ role: "interviewer", text, trigger, lineRef });
    appMetrics.interviewerInterventions.inc();
    this.deps.logger.info({
      event: "interviewer_message_sent",
      ...roomCodeLogFields(this.deps.roomCode),
      trigger,
      line_ref: lineRef,
      interventions_used: this.view.interviewerInterventionsUsed,
    });
  }

  private emitState(): void {
    this.deps.io
      .to(this.deps.roomCode)
      .emit(SocketEvents.INTERVIEWER_STATE, this.getStatePayload());
  }
}
