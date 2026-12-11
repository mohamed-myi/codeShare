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

  /** Announces the state. After a takeover it first finishes the scorecard the old runner left. */
  async resume(): Promise<void> {
    const { agent } = this;
    const { scorecard, armedProblemId } = agent.session;
    if (scorecard.step === "none" || !armedProblemId) {
      await agent.announce();
    } else if (scorecard.step === "pending") {
      // The old runner's attempt is lost; its slot stays spent.
      await this.fail();
    } else if (scorecard.step === "generated") {
      await this.send(scorecard.scorecard, armedProblemId);
    } else {
      await agent.deps.durability.endSession(armedProblemId);
    }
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
    agent.session.scorecard = { step: "pending" };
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
    const { logger } = this.agent.deps;
    const llmStart = Date.now();
    let scorecard: Scorecard;
    try {
      scorecard = await this.generate(problem);
    } catch (error) {
      logger.error(
        {
          event: "interviewer_scorecard_failed",
          err: error,
          ...this.logFields(),
          duration_ms: Date.now() - llmStart,
        },
        "Scorecard generation failed",
      );
      await this.fail();
      return;
    }
    appMetrics.llmLatencyMs.record(Date.now() - llmStart);
    appMetrics.scorecardsGenerated.inc();
    logger.info({
      event: "interviewer_scorecard_generated",
      ...this.logFields(),
      trigger,
      duration_ms: Date.now() - llmStart,
    });
    await this.send(scorecard, problem.id);
  }

  /** Saves each step only after the room saw the one before, so a takeover redoes the rest. */
  private async send(scorecard: Scorecard, problemId: string): Promise<void> {
    const { agent } = this;
    agent.session.scorecard = { step: "generated", scorecard };
    agent.touch();
    if (!(await agent.commit([[SocketEvents.SCORECARD_READY, scorecard]]))) {
      return;
    }
    agent.session.scorecard = { step: "announced" };
    agent.touch();
    if (await agent.flush()) {
      await agent.deps.durability.endSession(problemId);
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

  /** Re-opens the session for a retry; the step stays pending until the room was told. */
  private async fail(): Promise<void> {
    const { agent } = this;
    agent.session.phase = "coding";
    agent.touch();
    if (!(await agent.commit([errorEmission(SCORECARD_FAILED), agent.stateEmission()]))) {
      return;
    }
    agent.session.scorecard = { step: "none" };
    agent.touch();
    await agent.flush();
  }

  private logFields(): Record<string, string> {
    return roomCodeLogFields(this.agent.roomCode);
  }
}
