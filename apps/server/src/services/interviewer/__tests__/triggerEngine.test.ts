import { describe, expect, it } from "vitest";
import { DEFAULT_TRIGGER_CONFIG, evaluateTriggers, type TriggerSignals } from "../triggerEngine.js";

const T0 = 1_000_000;

function signals(overrides: Partial<TriggerSignals>): TriggerSignals {
  return {
    now: T0,
    phase: "coding",
    edits: [],
    lastEditAt: null,
    charsSinceLastAnalysis: 0,
    codingStartedAt: T0 - 10_000,
    lastInterventionAt: null,
    interventionsUsed: 0,
    ...overrides,
  };
}

function burstEdits(count: number, endAt: number, sizeDelta: number, line: number) {
  return Array.from({ length: count }, (_, i) => ({
    at: endAt - (count - 1 - i) * 1_000,
    sizeDelta,
    line,
  }));
}

describe("suppression", () => {
  it("returns null when phase is wrapped", () => {
    const result = evaluateTriggers(
      signals({ phase: "wrapped", lastEditAt: T0 - 200_000 }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });

  it("returns null when the intervention budget is exhausted", () => {
    const result = evaluateTriggers(
      signals({
        lastEditAt: T0 - 200_000,
        interventionsUsed: DEFAULT_TRIGGER_CONFIG.maxInterventions,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });

  it("returns null during the cooldown window", () => {
    const result = evaluateTriggers(
      signals({
        lastEditAt: T0 - 200_000,
        lastInterventionAt: T0 - DEFAULT_TRIGGER_CONFIG.cooldownMs + 1_000,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });

  it("fires again after the cooldown has fully elapsed", () => {
    const result = evaluateTriggers(
      signals({
        lastEditAt: T0 - 200_000,
        lastInterventionAt: T0 - DEFAULT_TRIGGER_CONFIG.cooldownMs - 120_000,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("idle_stall");
  });
});

describe("premature_coding", () => {
  it("fires when substantial code is written before the approach is discussed", () => {
    const result = evaluateTriggers(
      signals({
        phase: "awaiting_approach",
        edits: burstEdits(5, T0, 15, 3),
        lastEditAt: T0,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("premature_coding");
  });

  it("does not fire for a few keystrokes", () => {
    const result = evaluateTriggers(
      signals({
        phase: "awaiting_approach",
        edits: [{ at: T0, sizeDelta: 5, line: 3 }],
        lastEditAt: T0,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });
});

describe("idle_stall", () => {
  it("fires after a long pause mid-problem", () => {
    const result = evaluateTriggers(
      signals({ lastEditAt: T0 - DEFAULT_TRIGGER_CONFIG.idleStallMs - 1 }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("idle_stall");
  });

  it("fires when the user never started typing", () => {
    const result = evaluateTriggers(
      signals({
        lastEditAt: null,
        codingStartedAt: T0 - DEFAULT_TRIGGER_CONFIG.idleStallMs - 1,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("idle_stall");
  });

  it("does not fire while the user is actively typing", () => {
    const result = evaluateTriggers(signals({ lastEditAt: T0 - 2_000 }), DEFAULT_TRIGGER_CONFIG);
    expect(result).toBeNull();
  });

  it("measures idle from the last intervention, not the last edit", () => {
    const result = evaluateTriggers(
      signals({
        lastEditAt: T0 - DEFAULT_TRIGGER_CONFIG.idleStallMs - 60_000,
        lastInterventionAt: T0 - 10_000,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });
});

describe("churn", () => {
  it("fires on many small edits clustered in one region", () => {
    const result = evaluateTriggers(
      signals({
        edits: burstEdits(10, T0 - 1_000, -3, 14),
        lastEditAt: T0 - 1_000,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("churn");
  });

  it("does not fire when edits are spread across the file", () => {
    const edits = burstEdits(5, T0 - 1_000, -3, 2).concat(burstEdits(5, T0 - 500, -3, 40));
    const result = evaluateTriggers(
      signals({ edits, lastEditAt: T0 - 500 }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });

  it("does not fire for large (productive) edits", () => {
    const result = evaluateTriggers(
      signals({
        edits: burstEdits(10, T0 - 1_000, 60, 14),
        lastEditAt: T0 - 1_000,
        charsSinceLastAnalysis: 0,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });
});

describe("milestone", () => {
  it("fires after a meaningful diff followed by a pause", () => {
    const result = evaluateTriggers(
      signals({
        charsSinceLastAnalysis: DEFAULT_TRIGGER_CONFIG.milestoneMinChars,
        lastEditAt: T0 - DEFAULT_TRIGGER_CONFIG.milestonePauseMs - 1,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("milestone");
  });

  it("does not fire while still typing", () => {
    const result = evaluateTriggers(
      signals({
        charsSinceLastAnalysis: DEFAULT_TRIGGER_CONFIG.milestoneMinChars,
        lastEditAt: T0 - 1_000,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });

  it("does not fire for a trivial diff", () => {
    const result = evaluateTriggers(
      signals({
        charsSinceLastAnalysis: 10,
        lastEditAt: T0 - DEFAULT_TRIGGER_CONFIG.milestonePauseMs - 1,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBeNull();
  });

  it("prefers milestone over idle_stall when both would fire", () => {
    const result = evaluateTriggers(
      signals({
        charsSinceLastAnalysis: DEFAULT_TRIGGER_CONFIG.milestoneMinChars,
        lastEditAt: T0 - DEFAULT_TRIGGER_CONFIG.idleStallMs - 1,
      }),
      DEFAULT_TRIGGER_CONFIG,
    );
    expect(result).toBe("milestone");
  });
});
