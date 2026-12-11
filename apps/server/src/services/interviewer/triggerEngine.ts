import { INTERVIEWER_LIMITS } from "@codeshare/shared";

// Deterministic trigger decisions for the interviewer agent. The agent owns
// the signal buffers and timers; this module is pure so every rule is
// unit-testable without an LLM, a socket, or a clock.

export type TimedTrigger = "premature_coding" | "churn" | "milestone" | "idle_stall";

export interface EditEvent {
  /** Epoch ms when the edit landed. */
  at: number;
  /** Signed character delta of the edit (negative for deletions). */
  sizeDelta: number;
  /** 1-indexed line where the edit occurred. */
  line: number;
}

export interface TriggerSignals {
  now: number;
  phase: "awaiting_approach" | "coding" | "wrapped";
  /** Recent edits, oldest first (bounded buffer kept by the agent). */
  edits: EditEvent[];
  lastEditAt: number | null;
  /** Characters changed since the agent last analyzed the code. */
  charsSinceLastAnalysis: number;
  /** When the problem was selected / session armed. */
  codingStartedAt: number | null;
  lastInterventionAt: number | null;
  interventionsUsed: number;
}

export interface TriggerConfig {
  cooldownMs: number;
  maxInterventions: number;
  idleStallMs: number;
  milestonePauseMs: number;
  milestoneMinChars: number;
  prematureCodingMinChars: number;
  churnWindowMs: number;
  churnMinEvents: number;
  churnMaxEditChars: number;
  churnRegionLines: number;
}

export const DEFAULT_TRIGGER_CONFIG: TriggerConfig = {
  cooldownMs: INTERVIEWER_LIMITS.COOLDOWN_MS,
  maxInterventions: INTERVIEWER_LIMITS.MAX_INTERVENTIONS_PER_SESSION,
  idleStallMs: 90_000,
  milestonePauseMs: 8_000,
  milestoneMinChars: 80,
  prematureCodingMinChars: 40,
  churnWindowMs: 60_000,
  churnMinEvents: 8,
  churnMaxEditChars: 20,
  churnRegionLines: 6,
};

function isSuppressed(signals: TriggerSignals, config: TriggerConfig): boolean {
  if (signals.phase === "wrapped") {
    return true;
  }
  if (signals.interventionsUsed >= config.maxInterventions) {
    return true;
  }
  if (
    signals.lastInterventionAt !== null &&
    signals.now - signals.lastInterventionAt < config.cooldownMs
  ) {
    return true;
  }
  return false;
}

function detectPrematureCoding(signals: TriggerSignals, config: TriggerConfig): boolean {
  if (signals.phase !== "awaiting_approach") {
    return false;
  }
  const addedChars = signals.edits.reduce((total, edit) => total + Math.max(0, edit.sizeDelta), 0);
  return addedChars >= config.prematureCodingMinChars;
}

function detectChurn(signals: TriggerSignals, config: TriggerConfig): boolean {
  const windowStart = signals.now - config.churnWindowMs;
  const recentSmallEdits = signals.edits.filter(
    (edit) => edit.at >= windowStart && Math.abs(edit.sizeDelta) <= config.churnMaxEditChars,
  );
  if (recentSmallEdits.length < config.churnMinEvents) {
    return false;
  }

  const lines = recentSmallEdits.map((edit) => edit.line);
  const spread = Math.max(...lines) - Math.min(...lines);
  return spread <= config.churnRegionLines;
}

function detectMilestone(signals: TriggerSignals, config: TriggerConfig): boolean {
  if (signals.charsSinceLastAnalysis < config.milestoneMinChars) {
    return false;
  }
  if (signals.lastEditAt === null) {
    return false;
  }
  return signals.now - signals.lastEditAt >= config.milestonePauseMs;
}

function detectIdleStall(signals: TriggerSignals, config: TriggerConfig): boolean {
  const activityReference = Math.max(
    signals.lastEditAt ?? signals.codingStartedAt ?? Number.NEGATIVE_INFINITY,
    signals.lastInterventionAt ?? Number.NEGATIVE_INFINITY,
  );
  if (!Number.isFinite(activityReference)) {
    return false;
  }
  return signals.now - activityReference >= config.idleStallMs;
}

/**
 * Evaluates timing/pattern triggers in priority order. Execution-driven
 * triggers (execution_failed, solved) are event-shaped, not time-shaped, and
 * are handled directly by the agent when results arrive.
 */
export function evaluateTriggers(
  signals: TriggerSignals,
  config: TriggerConfig,
): TimedTrigger | null {
  if (isSuppressed(signals, config)) {
    return null;
  }

  if (detectPrematureCoding(signals, config)) {
    return "premature_coding";
  }
  if (detectChurn(signals, config)) {
    return "churn";
  }
  if (detectMilestone(signals, config)) {
    return "milestone";
  }
  if (detectIdleStall(signals, config)) {
    return "idle_stall";
  }
  return null;
}
