import { describe, expect, it } from "vitest";
import { SocketEvents } from "../events.js";
import { interviewTargetSetSchema, interviewTimerStateSchema } from "../validation.js";

describe("interview target event name", () => {
  it("defines INTERVIEW_TARGET_SET as its own event name", () => {
    const names = Object.values(SocketEvents);
    expect(typeof SocketEvents.INTERVIEW_TARGET_SET).toBe("string");
    expect(names.filter((name) => name === SocketEvents.INTERVIEW_TARGET_SET)).toHaveLength(1);
  });
});

describe("interviewTargetSetSchema", () => {
  it.each([5, 30, 180])("accepts a target of %i minutes and keeps it", (minutes) => {
    expect(interviewTargetSetSchema.safeParse({ minutes }).data).toEqual({ minutes });
  });

  it.each([
    ["a target under 5 minutes", { minutes: 4 }],
    ["a target of 0 minutes", { minutes: 0 }],
    ["a negative target", { minutes: -30 }],
    ["a target over 180 minutes", { minutes: 181 }],
    ["a fractional target", { minutes: 30.5 }],
    ["a target sent as text", { minutes: "30" }],
    ["a null target", { minutes: null }],
    ["a missing target", {}],
    ["no payload", undefined],
    ["a bare number", 30],
  ])("rejects %s", (_label, payload) => {
    expect(interviewTargetSetSchema.safeParse(payload).success).toBe(false);
  });
});

describe("interviewTimerStateSchema", () => {
  it("accepts a timer that hasn't started", () => {
    const timer = {
      interviewStartedAt: null,
      interviewEndedAt: null,
      interviewTargetMinutes: null,
      interviewElapsedMs: 0,
    };
    expect(interviewTimerStateSchema.safeParse(timer).data).toEqual(timer);
  });

  it("accepts a running timer with a target and keeps every field", () => {
    const timer = {
      interviewStartedAt: "2026-12-12T10:00:00.000Z",
      interviewEndedAt: null,
      interviewTargetMinutes: 45,
      interviewElapsedMs: 252_000,
    };
    expect(interviewTimerStateSchema.safeParse(timer).data).toEqual(timer);
  });

  it("accepts an ended timer", () => {
    const timer = {
      interviewStartedAt: "2026-12-12T10:00:00.000Z",
      interviewEndedAt: "2026-12-12T10:30:00.000Z",
      interviewTargetMinutes: null,
      interviewElapsedMs: 1_800_000,
    };
    expect(interviewTimerStateSchema.safeParse(timer).success).toBe(true);
  });

  const running = {
    interviewStartedAt: "2026-12-12T10:00:00.000Z",
    interviewEndedAt: null,
    interviewTargetMinutes: 45,
    interviewElapsedMs: 1000,
  };

  it.each([
    ["a negative elapsed time", { ...running, interviewElapsedMs: -1 }],
    ["an elapsed time sent as text", { ...running, interviewElapsedMs: "1000" }],
    ["a target under 5 minutes", { ...running, interviewTargetMinutes: 4 }],
    ["a target over 180 minutes", { ...running, interviewTargetMinutes: 181 }],
    ["a fractional target", { ...running, interviewTargetMinutes: 12.5 }],
    ["a start that isn't a timestamp", { ...running, interviewStartedAt: "yesterday" }],
    ["an end that isn't a timestamp", { ...running, interviewEndedAt: 42 }],
  ])("rejects %s", (_label, timer) => {
    expect(interviewTimerStateSchema.safeParse(timer).success).toBe(false);
  });
});
