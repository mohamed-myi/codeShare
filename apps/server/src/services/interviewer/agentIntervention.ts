import type { InterviewerTrigger, Problem } from "@codeshare/shared";
import { interventionResponseSchema } from "@codeshare/shared";
import { roomCodeLogFields } from "../../lib/logger.js";
import { appMetrics } from "../../lib/metrics/appMetrics.js";
import { startCoding } from "./agentSession.js";
import type { InterviewerAgent } from "./InterviewerAgent.js";
import { reserveInterventionOn } from "./interviewerRoom.js";
import { buildInterventionMessages, INTERVENTION_JSON_SCHEMA } from "./prompts.js";
import { summarizeExecutionHistory } from "./ScorecardService.js";
import { evaluateTriggers } from "./triggerEngine.js";

interface InterveneOptions {
  bypassCooldown?: boolean;
}

interface ModelRequest {
  problem: Problem;
  code: string;
  trigger: InterviewerTrigger;
  llmStart: number;
}

interface ModelReply {
  message: string;
  lineRef?: number;
}

/** Decides when the agent may speak and asks the model what to say. */
export class InterventionFlow {
  private llmBusy = false;

  constructor(private readonly agent: InterviewerAgent) {}

  async onTick(): Promise<void> {
    const { agent } = this;
    const { session, budget } = agent;
    const trigger = evaluateTriggers(
      {
        now: agent.now(),
        phase: session.phase,
        edits: session.edits,
        lastEditAt: session.lastEditAt,
        charsSinceLastAnalysis: session.charsSinceLastAnalysis,
        codingStartedAt: session.codingStartedAt,
        lastInterventionAt: budget.lastAt,
        interventionsUsed: budget.used,
      },
      agent.triggerConfig,
    );
    if (trigger) {
      await this.intervene(trigger);
    }
  }

  async intervene(trigger: InterviewerTrigger, options?: InterveneOptions): Promise<void> {
    const { agent } = this;
    const problem = agent.problem;
    if (this.llmBusy || !problem || !this.canIntervene(options)) {
      return;
    }

    this.llmBusy = true;
    const llmStart = Date.now();
    try {
      // Read first, so code that can't load spends no budget and starts no cooldown.
      const code = await agent.doc.currentCode();
      if (agent.problem !== problem || !(await agent.deps.durability.holdsLease())) {
        return;
      }
      if (!(await this.reserve(trigger, options))) {
        return;
      }
      if (!(await agent.deps.reserveLLMCall())) {
        agent.deps.logger.warn({
          event: "interviewer_llm_quota_exhausted",
          ...roomCodeLogFields(agent.roomCode),
          trigger,
        });
        return;
      }
      const reply = await this.askModel({ problem, code, trigger, llmStart });
      if (reply) {
        // A switch during the model call must not move the reply under the new problem.
        await this.deliver(reply, trigger, problem.id);
      }
    } catch (error) {
      agent.deps.logger.error(
        {
          event: "interviewer_intervention_failed",
          err: error,
          ...roomCodeLogFields(agent.roomCode),
          trigger,
          duration_ms: Date.now() - llmStart,
        },
        "Interviewer intervention failed; staying silent",
      );
    } finally {
      this.llmBusy = false;
    }
  }

  private canIntervene(options?: InterveneOptions): boolean {
    const { agent } = this;
    const { budget } = agent;
    if (!agent.problem || agent.session.phase === "wrapped") {
      return false;
    }
    if (budget.used >= agent.triggerConfig.maxInterventions) {
      return false;
    }
    return (
      options?.bypassCooldown === true ||
      budget.lastAt === null ||
      agent.now() - budget.lastAt >= agent.triggerConfig.cooldownMs
    );
  }

  /**
   * Spends 1 intervention on the room. Every LLM attempt consumes budget and starts the
   * cooldown, even if the model chooses silence: the spend happened either way.
   */
  private async reserve(trigger: InterviewerTrigger, options?: InterveneOptions): Promise<boolean> {
    const { agent } = this;
    const now = agent.now();
    const result = await agent.deps.rooms.update((room) =>
      reserveInterventionOn(room, {
        now,
        maxInterventions: agent.triggerConfig.maxInterventions,
        cooldownMs: agent.triggerConfig.cooldownMs,
        bypassCooldown: options?.bypassCooldown === true,
      }),
    );
    if (!result) {
      return false;
    }
    agent.budget = { used: result.used, lastAt: result.lastAt };
    if (!result.reserved) {
      return false;
    }
    if (trigger === "milestone") {
      agent.session.charsSinceLastAnalysis = 0;
    }
    // One premature-coding nudge maximum: after it, treat the candidate as
    // coding so the trigger cannot re-fire every cooldown and drain the budget.
    if (trigger === "premature_coding") {
      startCoding(agent.session, now);
    }
    agent.touch();
    return true;
  }

  private async askModel(request: ModelRequest): Promise<ModelReply | null> {
    const { agent } = this;
    const { problem, code, trigger } = request;
    const { session } = agent;
    const messages = buildInterventionMessages({
      problem,
      code,
      transcript: session.transcript,
      trigger,
      elapsedMs: agent.now() - (session.sessionStartedAt ?? agent.now()),
      lastExecutionSummary:
        session.history.runAttempts + session.history.submitAttempts > 0
          ? summarizeExecutionHistory(session.history)
          : undefined,
    });
    const raw = await agent.runLLM(() =>
      agent.deps.complete(messages, {
        jsonSchema: INTERVENTION_JSON_SCHEMA,
        temperature: 0.6,
        maxTokens: 300,
      }),
    );
    appMetrics.llmLatencyMs.record(Date.now() - request.llmStart);
    const parsed = interventionResponseSchema.parse(JSON.parse(raw));
    if (parsed.action === "none" || !parsed.message.trim()) {
      this.logSkipped(trigger, "model_chose_silence");
      return null;
    }
    return { message: parsed.message.trim(), lineRef: parsed.lineRef ?? undefined };
  }

  private async deliver(
    reply: ModelReply,
    trigger: InterviewerTrigger,
    problemId: string,
  ): Promise<void> {
    const { agent } = this;
    // The session may have wrapped (submit passed, scorecard sent) while the
    // completion was in flight; a late chat message after the scorecard
    // reads as broken, so drop it.
    if (agent.session.phase === "wrapped" || agent.destroyed) {
      this.logSkipped(trigger, "session_wrapped_mid_flight");
      return;
    }
    await agent.speak({ text: reply.message, trigger, lineRef: reply.lineRef, problemId });
  }

  private logSkipped(trigger: InterviewerTrigger, reason: string): void {
    this.agent.deps.logger.info({
      event: "interviewer_intervention_skipped",
      ...roomCodeLogFields(this.agent.roomCode),
      trigger,
      reason,
    });
  }
}
