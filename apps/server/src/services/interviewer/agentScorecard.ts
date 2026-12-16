import { randomUUID } from "node:crypto";
import type { Problem, Scorecard } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { roomCodeLogFields } from "../../lib/logger.js";
import { appMetrics } from "../../lib/metrics/appMetrics.js";
import type { PendingScorecard, Room } from "../../models/Room.js";
import type { Emission } from "./agentDeps.js";
import type { InterviewerAgent } from "./InterviewerAgent.js";
import { finishScorecardOn, reserveScorecardOn, returnScorecardOn } from "./interviewerRoom.js";
import type { AgentSnapshot } from "./interviewerState.js";
import { generateScorecard } from "./ScorecardService.js";

type ScorecardTrigger = PendingScorecard["trigger"];

/** The session a scorecard started with; every step writes onto it, never a newer one. */
interface Wrap {
  session: AgentSnapshot;
  problem: Problem;
  trigger: ScorecardTrigger;
  attemptId: string;
}

interface Delivery {
  session: AgentSnapshot;
  problemId: string;
  attemptId: string | null;
}

/** An attempt whose pending flag the room should drop; null when none is pending. */
interface Ending {
  attemptId: string | null;
  // finishScorecardOn unless the slot goes back.
  endOn?: (room: Room, attemptId: string) => boolean;
}

const DEFAULT_MAX_SCORECARDS = 3;
const SCORECARD_FAILED = "Scorecard generation failed. You can try End Interview again.";

class LeaseLostError extends Error {
  override readonly name = "LeaseLostError";
}

function errorEmission(message: string): Emission {
  return [SocketEvents.INTERVIEWER_ERROR, { message }];
}

/** Wraps a session up with a scorecard, at most once per reserved slot. */
export class ScorecardFlow {
  // Set before the first await, so End sent twice reserves 1 slot.
  private wrapping = false;

  constructor(private readonly agent: InterviewerAgent) {}

  /** True from the start of a wrap-up, before its phase is saved. */
  get isWrapping(): boolean {
    return this.wrapping;
  }

  /** Announces the state. After a takeover it first finishes the scorecard the old runner left. */
  async resume(): Promise<void> {
    const { agent } = this;
    const { session } = agent;
    const { scorecard, armedProblemId } = session;
    const attemptId = agent.room.interviewerPendingScorecard?.id ?? null;
    if (scorecard.step === "none" || !armedProblemId) {
      // A runner stopped during its reserve leaves the flag without a pending step.
      await this.report(await this.settle({ attemptId }), [agent.stateEmission()]);
    } else if (scorecard.step === "pending") {
      // The old runner's attempt is lost; its slot stays spent.
      await this.fail(session, { attemptId });
    } else if (scorecard.step === "generated") {
      await this.send({ session, problemId: armedProblemId, attemptId }, scorecard.scorecard);
    } else {
      await agent.deps.durability.endSession(armedProblemId);
    }
  }

  async wrapUp(trigger: ScorecardTrigger): Promise<void> {
    const { problem, session } = this.agent;
    if (!problem || this.wrapping) return;
    this.wrapping = true;
    const attemptId = randomUUID();
    try {
      if (await this.reserve(trigger, attemptId)) {
        await this.deliver({ session, problem, trigger, attemptId });
      }
    } catch (error) {
      this.logFailure(error);
      // The reserve may have landed; the id keeps this from ending another attempt.
      await this.abandon({ attemptId });
    } finally {
      this.wrapping = false;
    }
  }

  /** Counts a scorecard attempt against the room cap, or emits an error at the cap. */
  private async reserve(trigger: ScorecardTrigger, id: string): Promise<boolean> {
    const { agent } = this;
    const limit = agent.deps.maxScorecards ?? DEFAULT_MAX_SCORECARDS;
    const result = await agent.deps.rooms.update((room) =>
      reserveScorecardOn(room, { limit, trigger, now: Date.now(), id }),
    );
    if (!result || result.reserved) return result?.reserved === true;
    agent.deps.logger.warn({
      event: "interviewer_scorecard_rejected",
      ...this.logFields(),
      trigger,
      reason: "room_scorecard_limit_reached",
      scorecards_used: result.used,
      scorecard_limit: limit,
    });
    await agent.commit([
      errorEmission(`Scorecard limit for this room reached (${limit}/${limit}).`),
    ]);
    return false;
  }

  private async deliver(wrap: Wrap): Promise<void> {
    const { agent } = this;
    const { session, trigger, attemptId } = wrap;
    if (!this.owns(session)) {
      await this.abandon({ attemptId, endOn: returnScorecardOn });
      return;
    }
    session.phase = "wrapped";
    session.scorecard = { step: "pending" };
    agent.touch();
    const pending: Emission = [SocketEvents.SCORECARD_PENDING, { requestedBy: trigger }];
    const isAnnounced =
      trigger === "solved"
        ? await agent.speak(
            {
              text: "Nice work -- that's all test cases passing. Let me put together your scorecard.",
              trigger: "solved",
            },
            { before: [agent.stateEmission()], after: [pending] },
          )
        : await agent.commit([agent.stateEmission(), pending]);
    if (!isAnnounced) {
      // No pending step was saved, so no takeover reports this attempt.
      await this.abandon({ attemptId });
      return;
    }
    await this.generateAndSend(wrap);
  }

  private async generateAndSend(wrap: Wrap): Promise<void> {
    const { session, problem, trigger, attemptId } = wrap;
    const code = await this.codeForScorecard();
    if (code === null) {
      // A failed read isn't a scorecard attempt, so the slot goes back.
      await this.fail(session, { attemptId, endOn: returnScorecardOn });
      return;
    }
    const llmStart = Date.now();
    let scorecard: Scorecard;
    try {
      scorecard = await this.generate(wrap, code);
    } catch (error) {
      this.logFailure(error, { duration_ms: Date.now() - llmStart });
      await this.fail(session, { attemptId });
      return;
    }
    appMetrics.llmLatencyMs.record(Date.now() - llmStart);
    appMetrics.scorecardsGenerated.inc();
    this.agent.deps.logger.info({
      event: "interviewer_scorecard_generated",
      ...this.logFields(),
      trigger,
      duration_ms: Date.now() - llmStart,
    });
    await this.send({ session, problemId: problem.id, attemptId }, scorecard);
  }

  /** Saves each step only after the room saw the one before, so a takeover redoes the rest. */
  private async send(delivery: Delivery, scorecard: Scorecard): Promise<void> {
    const { agent } = this;
    const { session, problemId, attemptId } = delivery;
    if (!this.owns(session)) {
      await this.abandon({ attemptId });
      return;
    }
    session.scorecard = { step: "generated", scorecard };
    // Saved with the step, before the room sees it, so a join after the emit can offer it again.
    session.lastScorecard = scorecard;
    agent.touch();
    // A failed save leaves the stored step for the takeover to finish.
    if (!(await agent.commit([[SocketEvents.SCORECARD_READY, scorecard]]))) return;
    if (!this.owns(session)) {
      // The room has the scorecard; only its flag is left.
      await this.settle({ attemptId });
      return;
    }
    session.scorecard = { step: "announced" };
    agent.touch();
    if (await agent.flush()) await agent.deps.durability.endSession(problemId);
  }

  private async generate(wrap: Wrap, code: string): Promise<Scorecard> {
    const { agent } = this;
    const { session, problem } = wrap;
    const now = agent.now();
    const durationMs =
      agent.room.mode === "interview"
        ? agent.room.interviewElapsedMs(now)
        : Math.max(0, now - (session.sessionStartedAt ?? now));
    if (!(await agent.deps.reserveLLMCall())) {
      throw new Error("Daily LLM quota exhausted before scorecard generation.");
    }
    return agent.runLLM(() =>
      generateScorecard(
        { complete: agent.deps.complete },
        {
          problem,
          code,
          transcript: session.transcript,
          history: session.history,
          durationMs,
        },
      ),
    );
  }

  /** The room's code; null after a failed read or a lost lease. */
  private async codeForScorecard(): Promise<string | null> {
    const { agent } = this;
    try {
      // End stops the room timer before notifying the runner. Its old snapshot may still be running.
      if (agent.room.mode === "interview" && !(await agent.refreshRoom())) return null;
      const code = await agent.doc.currentCode();
      if (await agent.deps.durability.holdsLease()) return code;
      throw new LeaseLostError();
    } catch (error) {
      this.logFailure(error);
      return null;
    }
  }

  /** Re-opens the session for a retry; the step stays pending until the room was told. */
  private async fail(session: AgentSnapshot, ending: Ending): Promise<void> {
    const { agent } = this;
    // A runner without the lease stops; the one that takes over reports the attempt.
    if (!(await agent.deps.durability.holdsLease())) return;
    // Before the error, so a client that joins after it doesn't wait.
    const isEnded = await this.settle(ending);
    if (!this.owns(session)) {
      if (isEnded) this.tell(errorEmission(SCORECARD_FAILED));
      return;
    }
    session.phase = "coding";
    agent.touch();
    if (!(await this.report(isEnded, [agent.stateEmission()]))) return;
    if (!this.owns(session)) return;
    session.scorecard = { step: "none" };
    agent.touch();
    await agent.flush();
  }

  /** Ends an attempt that sends no outcome. */
  private async abandon(ending: Ending): Promise<void> {
    if (await this.settle(ending)) this.tell(errorEmission(SCORECARD_FAILED));
  }

  /** Drops the attempt's flag. True when this call dropped it: only that caller sends the error. */
  private async settle({ attemptId, endOn = finishScorecardOn }: Ending): Promise<boolean> {
    if (!attemptId) return false;
    try {
      return (await this.agent.deps.rooms.update((room) => endOn(room, attemptId))) === true;
    } catch (error) {
      // The stale limit clears it; the room still gets the error.
      this.agent.deps.logger.warn({
        event: "interviewer_scorecard_finish_failed",
        err: error,
        ...this.logFields(),
      });
      return true;
    }
  }

  /** Commits, with the error when this call ended the flag; sends it directly if the save fails. */
  private async report(isEnded: boolean, emissions: Emission[]): Promise<boolean> {
    const failed = errorEmission(SCORECARD_FAILED);
    if (await this.agent.commit(isEnded ? [failed, ...emissions] : emissions)) return true;
    // With the flag gone, no other runner sends it.
    if (isEnded) this.tell(failed);
    return false;
  }

  private tell([event, payload]: Emission): void {
    this.agent.deps.io.to(this.agent.roomCode).emit(event, payload);
  }

  /** False once another session replaced the one this scorecard started with. */
  private owns(session: AgentSnapshot): boolean {
    if (this.agent.session === session) return true;
    this.agent.deps.logger.warn({
      event: "interviewer_scorecard_abandoned",
      ...this.logFields(),
      reason: "session_replaced",
    });
    return false;
  }

  private logFailure(error: unknown, fields: Record<string, number> = {}): void {
    this.agent.deps.logger.error(
      { event: "interviewer_scorecard_failed", err: error, ...this.logFields(), ...fields },
      "Scorecard generation failed",
    );
  }

  private logFields(): Record<string, string> {
    return roomCodeLogFields(this.agent.roomCode);
  }
}
