import { describe, expect, it } from "vitest";
import { SocketEvents } from "../events.js";
import {
  executionStartedBySchema,
  executionStartedPayloadSchema,
  problemLoadedPickSchema,
  userDepartedPayloadSchema,
} from "../validation.js";

describe("room leave and departure event names", () => {
  it("defines ROOM_LEAVE and USER_DEPARTED as their own event names", () => {
    const names = Object.values(SocketEvents);
    expect(typeof SocketEvents.ROOM_LEAVE).toBe("string");
    expect(typeof SocketEvents.USER_DEPARTED).toBe("string");
    expect(names.filter((name) => name === SocketEvents.ROOM_LEAVE)).toHaveLength(1);
    expect(names.filter((name) => name === SocketEvents.USER_DEPARTED)).toHaveLength(1);
    expect(SocketEvents.USER_DEPARTED).not.toBe(SocketEvents.USER_LEFT);
  });
});

describe("userDepartedPayloadSchema", () => {
  it("accepts a departure with the display name and keeps it", () => {
    const payload = { userId: "user-1", displayName: "Blair", stateVersion: 3 };
    expect(userDepartedPayloadSchema.safeParse(payload).data).toEqual(payload);
  });

  it("accepts a departure without a state version", () => {
    const payload = { userId: "user-1", displayName: "Blair" };
    expect(userDepartedPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it.each([
    ["a missing display name", { userId: "user-1" }],
    ["an empty display name", { userId: "user-1", displayName: "" }],
    ["a blank display name", { userId: "user-1", displayName: "   " }],
    ["a display name over 30 characters", { userId: "user-1", displayName: "x".repeat(31) }],
    ["a non-string display name", { userId: "user-1", displayName: 42 }],
    ["a negative state version", { userId: "user-1", displayName: "Blair", stateVersion: -1 }],
  ])("rejects %s", (_label, payload) => {
    expect(userDepartedPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe("problemLoadedPickSchema", () => {
  it("accepts a real pick and keeps who picked, the switch and the reset flags", () => {
    const pick = { pickedBy: "Alex", isSwitch: true, isEditorReset: false };
    expect(problemLoadedPickSchema.safeParse(pick).data).toEqual(pick);
  });

  it("accepts a load with no pick fields, as a join, reload or reconnect sends", () => {
    const parsed = problemLoadedPickSchema.safeParse({});
    expect(parsed.success).toBe(true);
    expect(parsed.data?.pickedBy).toBeUndefined();
    expect(parsed.data?.isSwitch).toBeUndefined();
    expect(parsed.data?.isEditorReset).toBeUndefined();
  });

  it.each([
    ["an empty picker name", { pickedBy: "", isSwitch: false, isEditorReset: true }],
    [
      "a picker name over 30 characters",
      { pickedBy: "x".repeat(31), isSwitch: false, isEditorReset: true },
    ],
    ["a non-string picker name", { pickedBy: 7, isSwitch: false, isEditorReset: true }],
    ["a non-boolean switch flag", { pickedBy: "Alex", isSwitch: "yes", isEditorReset: true }],
    ["a non-boolean reset flag", { pickedBy: "Alex", isSwitch: false, isEditorReset: 1 }],
  ])("rejects %s", (_label, pick) => {
    expect(problemLoadedPickSchema.safeParse(pick).success).toBe(false);
  });
});

describe("executionStartedPayloadSchema with the starter's name", () => {
  it("keeps the display name of the person who started the run", () => {
    const payload = { executionType: "submit", startedBy: "Alex", stateVersion: 4 };
    expect(executionStartedPayloadSchema.safeParse(payload).data).toEqual(payload);
    // A start from an older server carries no name.
    expect(executionStartedPayloadSchema.safeParse({ executionType: "run" }).success).toBe(true);
  });

  it.each([
    ["an empty name", { executionType: "run", startedBy: "" }],
    ["a name over 30 characters", { executionType: "run", startedBy: "x".repeat(31) }],
    ["a non-string name", { executionType: "run", startedBy: 5 }],
  ])("rejects %s", (_label, payload) => {
    expect(executionStartedPayloadSchema.safeParse(payload).success).toBe(false);
  });
});

describe("executionStartedBySchema", () => {
  it("accepts null when no run is in progress", () => {
    const parsed = executionStartedBySchema.safeParse(null);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toBeNull();
  });

  it.each(["run", "submit"])("accepts who started a %s and keeps the action", (executionType) => {
    const startedBy = { displayName: "Alex", executionType };
    expect(executionStartedBySchema.safeParse(startedBy).data).toMatchObject(startedBy);
  });

  it.each([
    ["an unknown action", { displayName: "Alex", executionType: "deploy" }],
    ["a missing action", { displayName: "Alex" }],
    ["an empty name", { displayName: "", executionType: "run" }],
    ["a missing name", { executionType: "run" }],
    ["a name over 30 characters", { displayName: "x".repeat(31), executionType: "run" }],
  ])("rejects %s", (_label, startedBy) => {
    expect(executionStartedBySchema.safeParse(startedBy).success).toBe(false);
  });
});
