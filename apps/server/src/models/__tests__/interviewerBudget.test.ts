import { describe, expect, it } from "vitest";
import {
  reserveIntervention,
  reserveScorecard,
  setInterviewerEnabled,
} from "../interviewerBudget.js";
import { Room } from "../Room.js";

const LIMITS = { maxInterventions: 2, cooldownMs: 1_000, bypassCooldown: false };

describe("reserveIntervention", () => {
  it("counts an intervention and starts the cooldown", () => {
    const room = new Room("abc-def", "collaboration");

    expect(reserveIntervention(room, { ...LIMITS, nowMs: 5_000 })).toEqual({ ok: true, used: 1 });
    expect(room.interviewerLastInterventionAt).toBe(5_000);
  });

  it("refuses during the cooldown unless the request bypasses it", () => {
    const room = new Room("abc-def", "collaboration");
    reserveIntervention(room, { ...LIMITS, nowMs: 5_000 });

    expect(reserveIntervention(room, { ...LIMITS, nowMs: 5_999 })).toEqual({ ok: false, used: 1 });
    expect(reserveIntervention(room, { ...LIMITS, nowMs: 5_999, bypassCooldown: true })).toEqual({
      ok: true,
      used: 2,
    });
  });

  it("refuses at the budget, even when the request bypasses the cooldown", () => {
    const room = new Room("abc-def", "collaboration");
    room.interviewerInterventionsUsed = 2;

    const outcome = reserveIntervention(room, { ...LIMITS, nowMs: 9_000, bypassCooldown: true });

    expect(outcome).toEqual({ ok: false, used: 2 });
    expect(room.interviewerLastInterventionAt).toBeNull();
  });
});

describe("reserveScorecard", () => {
  it("counts scorecards up to the limit", () => {
    const room = new Room("abc-def", "interview");

    expect(reserveScorecard(room, 1)).toEqual({ ok: true, used: 1 });
    expect(reserveScorecard(room, 1)).toEqual({ ok: false, used: 1 });
  });
});

describe("setInterviewerEnabled", () => {
  it("returns the client view and a sync payload that shares nothing with the room", () => {
    const room = new Room("abc-def", "interview");
    room.customTestCases.push({ input: { n: 1 }, expectedOutput: 1 });

    const result = setInterviewerEnabled(room, true);
    result.sync.customTestCases.pop();

    expect(result.view).toEqual({ interviewerEnabled: true, interviewerInterventionsUsed: 0 });
    expect(result.sync.interviewerEnabled).toBe(true);
    expect(room.customTestCases).toHaveLength(1);
  });
});
