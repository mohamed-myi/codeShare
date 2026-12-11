import type { Problem, Scorecard } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { roomCodeLogFields } from "../../lib/logger.js";
import { appMetrics } from "../../lib/metrics/appMetrics.js";
import type { Emission } from "./agentDeps.js";
import type { InterviewerAgent } from "./InterviewerAgent.js";
import { reserveScorecardOn, returnScorecardOn } from "./interviewerRoom.js";
import { generateScorecard } from "./ScorecardService.js";

type ScorecardTrigger = "solved" | "session_end";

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
  private isWrapping = false;

  constructor(private readonly agent: InterviewerAgent) {}

  /**
   * Announces the state. After a takeover it first settles a scorecard the old runner left:
   * a delivered one ends the session, one in flight counts as failed and is never redone.
   */
  async resume(): Promise<void> {
    const { agent } = this;
    const problemId = agent.session.armedProblemId;
    if (agent.session.scorecard === "delivered" && problemId) {
      await agent.deps.durability.endSession(problemId);
      return;
    }
    if (agent.session.scorecard === "in_flight") {
      this.reopen();
      await agent.commit([errorEmission(SCORECARD_FAILED), agent.stateEmission()]);
      return;
    }
    await agent.announce();
  }

  async wrapUp(trigger: ScorecardTrigger): Promise<void> {
    const problem = this.agent.problem;
    if (!problem || this.isWrapping) {
      return;
    }
    this.isWrapping = true;
    try {
      if (await this.reserve(trigger)) {
        await this.deliver(problem, trigger);
      }
    } catch (error) {
      this.agent.deps.logger.error(
        { event: "interviewer_scorecard_failed", err: error, ...this.logFields() },
        "Scorecard generation failed",
      );
    } finally {
      this.isWrapping = false;
    }
  }

  /** Counts a scorecard attempt against the room cap, or emits an error at the cap. */
  private async reserve(trigger: ScorecardTrigger): Promise<boolean> {
    const { agent } = this;
    const limit = agent.deps.maxScorecards ?? DEFAULT_MAX_SCORECARDS;
    const result = await agent.deps.rooms.update((room) => reserveScorecardOn(room, limit));
    if (!result || result.reserved) {
      return result?.reserved === true;
    }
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

  private async deliver(problem: Problem, trigger: ScorecardTrigger): Promise<void> {
    const { agent } = this;
    agent.session.phase = "wrapped";
    agent.session.scorecard = "in_flight";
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
      return;
    }
    await this.generateAndSend(problem, trigger);
  }

  private async generateAndSend(problem: Problem, trigger: ScorecardTrigger): Promise<void> {
    const { agent } = this;
    const llmStart = Date.now();
    try {
      const scorecard = await this.generate(problem);
      appMetrics.llmLatencyMs.record(Date.now() - llmStart);
      appMetrics.scorecardsGenerated.inc();
      agent.session.scorecard = "delivered";
      agent.touch();
      if (!(await agent.commit([[SocketEvents.SCORECARD_READY, scorecard]]))) {
        return;
      }
      agent.deps.logger.info({
        event: "interviewer_scorecard_generated",
        ...this.logFields(),
        trigger,
        duration_ms: Date.now() - llmStart,
      });
      await agent.deps.durability.endSession(problem.id);
    } catch (error) {
      agent.deps.logger.error(
        {
          event: "interviewer_scorecard_failed",
          err: error,
          ...this.logFields(),
          duration_ms: Date.now() - llmStart,
        },
        "Scorecard generation failed",
      );
      // Re-open so the user can retry.
      this.reopen();
      await agent.commit([errorEmission(SCORECARD_FAILED), agent.stateEmission()]);
    }
  }

  private async generate(problem: Problem): Promise<Scorecard> {
    const { agent } = this;
    const code = await this.codeForScorecard();
    if (!(await agent.deps.reserveLLMCall())) {
      throw new Error("Daily LLM quota exhausted before scorecard generation.");
    }
    const { session } = agent;
    return agent.runLLM(() =>
      generateScorecard(
        { complete: agent.deps.complete },
        {
          problem,
          code,
          transcript: session.transcript,
          history: session.history,
          durationMs: agent.now() - (session.sessionStartedAt ?? agent.now()),
        },
      ),
    );
  }

  /** A failed read, or a lost lease, isn't a scorecard attempt, so it gives the slot back. */
  private async codeForScorecard(): Promise<string> {
    const { agent } = this;
    try {
      const code = await agent.doc.currentCode();
      if (!(await agent.deps.durability.holdsLease())) throw new LeaseLostError();
      return code;
    } catch (error) {
      await agent.deps.rooms.update(returnScorecardOn);
      throw error;
    }
  }

  private reopen(): void {
    this.agent.session.scorecard = "none";
    this.agent.session.phase = "coding";
    this.agent.touch();
  }

  private logFields(): Record<string, string> {
    return roomCodeLogFields(this.agent.roomCode);
  }
}
