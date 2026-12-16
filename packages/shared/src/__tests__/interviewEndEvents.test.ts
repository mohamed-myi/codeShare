import { describe, expect, it } from "vitest";
import { SocketEvents } from "../events.js";
import * as validation from "../validation.js";

// AC-M16c and AC-L50a: the end and target events have their names and schemas in shared (R-2).

interface SafeParser {
  safeParse(value: unknown): { success: boolean; data?: unknown };
}

const events = SocketEvents as Record<string, string>;
const schemas = validation as unknown as Record<string, SafeParser | undefined>;

function schema(name: string): SafeParser {
  const found = schemas[name];
  if (!found) throw new Error(`${name} is not exported from validation.ts`);
  return found;
}

describe("interview end and target event names", () => {
  it("names interview:ended and interview:target:changed once each", () => {
    expect(events.INTERVIEW_ENDED).toBe("interview:ended");
    expect(events.INTERVIEW_TARGET_CHANGED).toBe("interview:target:changed");
    const names: string[] = Object.values(SocketEvents);
    expect(names.filter((name) => name === "interview:ended")).toHaveLength(1);
    expect(names.filter((name) => name === "interview:target:changed")).toHaveLength(1);
  });
});

describe("interviewEndedPayloadSchema", () => {
  it("accepts the interviewer's name with the end commit's version", () => {
    const parsed = schema("interviewEndedPayloadSchema").safeParse({
      endedBy: "Ivy",
      stateVersion: 7,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ endedBy: "Ivy", stateVersion: 7 });
  });

  it("accepts a payload without a version", () => {
    expect(schema("interviewEndedPayloadSchema").safeParse({ endedBy: "Ivy" }).success).toBe(true);
  });

  it.each([
    ["a missing name", { stateVersion: 3 }],
    ["a blank name", { endedBy: "   ", stateVersion: 3 }],
    ["a name over 30 characters", { endedBy: "x".repeat(31), stateVersion: 3 }],
    ["a name that isn't text", { endedBy: 42, stateVersion: 3 }],
    ["a negative version", { endedBy: "Ivy", stateVersion: -1 }],
    ["a fractional version", { endedBy: "Ivy", stateVersion: 1.5 }],
    ["no payload", undefined],
    ["a bare string", "Ivy"],
  ])("rejects %s", (_label, payload) => {
    expect(schema("interviewEndedPayloadSchema").safeParse(payload).success).toBe(false);
  });
});

describe("interviewTargetChangedPayloadSchema", () => {
  it("accepts the minutes, the interviewer's name and the commit's version", () => {
    const parsed = schema("interviewTargetChangedPayloadSchema").safeParse({
      minutes: 8,
      setBy: "Ivy",
      stateVersion: 12,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ minutes: 8, setBy: "Ivy", stateVersion: 12 });
  });

  it.each([5, 180])("accepts the boundary target of %i minutes", (minutes) => {
    expect(
      schema("interviewTargetChangedPayloadSchema").safeParse({ minutes, setBy: "Ivy" }).success,
    ).toBe(true);
  });

  it.each([
    ["a target under 5 minutes", { minutes: 4, setBy: "Ivy" }],
    ["a target over 180 minutes", { minutes: 181, setBy: "Ivy" }],
    ["a fractional target", { minutes: 7.5, setBy: "Ivy" }],
    ["a target sent as text", { minutes: "8", setBy: "Ivy" }],
    ["a missing target", { setBy: "Ivy" }],
    ["a missing name", { minutes: 8 }],
    ["a blank name", { minutes: 8, setBy: " " }],
    ["a name over 30 characters", { minutes: 8, setBy: "x".repeat(31) }],
    ["a negative version", { minutes: 8, setBy: "Ivy", stateVersion: -2 }],
    ["no payload", undefined],
  ])("rejects %s", (_label, payload) => {
    expect(schema("interviewTargetChangedPayloadSchema").safeParse(payload).success).toBe(false);
  });
});
