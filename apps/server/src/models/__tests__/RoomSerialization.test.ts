import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room, type SerializedRoom } from "../Room.js";

// Not serialized: maxUsers is a constant.
const NOT_SERIALIZED = new Set(["maxUsers"]);
const PROBLEM_ID = "11111111-1111-4111-8111-111111111111";

function buildBusyRoom(): Room {
  const room = new Room("abc-xyz", "interview", {
    submissionLimit: 7,
    importLimit: 2,
    customTestCaseLimit: 4,
    gracePeriodMs: 60_000,
    executionStaleMs: 11_000,
    hintStreamStaleMs: 12_000,
  });
  const interviewer = room.addUser("Ivy", "interviewer", "socket-1");
  const candidate = room.addUser("Cal", "candidate", "socket-2");
  interviewer.connected = false;
  interviewer.socketId = null;
  interviewer.disconnectedAt = Date.now() - 2_000;
  candidate.previousReconnectToken = "c".repeat(32);
  candidate.previousTokenRotatedAt = Date.now() - 1_000;
  room.rotateYjsToken();
  room.version = 4;
  room.problemId = PROBLEM_ID;
  room.hintsUsed = 1;
  room.hintLimit = 3;
  room.pendingHintRequest = {
    requestedBy: interviewer.id,
    requestedAt: new Date().toISOString(),
    requestId: "request-1",
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
  };
  room.lastHintRequestAt = { [interviewer.id]: Date.now() - 1_000 };
  room.customTestCases = [{ input: { nums: [1, 2, 3], target: 5 }, expectedOutput: [1, 2] }];
  room.hintHistory = ["Try a hash map."];
  room.submissionsUsed = 3;
  room.startExecution();
  room.startHintStream({ problemId: PROBLEM_ID, hintIndex: 1, llmCallLimit: 15, claim: "claim-1" });
  room.interviewerEnabled = true;
  room.interviewerInterventionsUsed = 2;
  room.interviewerLastInterventionAt = Date.now() - 5_000;
  room.interviewerScorecardsUsed = 1;
  room.interviewerSessionId = "session-1";
  room.interviewerEndedProblemId = PROBLEM_ID;
  room.interviewerPendingScorecard = {
    id: "attempt-1",
    trigger: "solved",
    startedAt: Date.now() - 1_000,
  };
  room.llmCallsUsed = 6;
  room.importsUsed = 1;
  room.isEditorResetPending = true;
  room.lastActivityAt = new Date(Date.now() + 1_000);
  return room;
}

function fieldsOf(room: Room): Record<string, unknown> {
  return room as unknown as Record<string, unknown>;
}

function roundTrip(room: Room): Room {
  return Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));
}

describe("Room serialization", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-02T03:04:05.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serializes every field of room state", () => {
    const room = buildBusyRoom();
    const expected = Object.keys(room)
      .filter((key) => !NOT_SERIALIZED.has(key))
      .map((key) => (key === "_yjsToken" ? "yjsToken" : key))
      .sort();

    expect(Object.keys(room.toJSON()).sort()).toEqual(expected);
  });

  it("restores every field after a JSON round trip", () => {
    const room = buildBusyRoom();
    vi.setSystemTime(new Date("2030-06-07T08:09:10.000Z"));

    const restored = roundTrip(room);

    for (const key of Object.keys(room)) {
      if (NOT_SERIALIZED.has(key)) continue;
      expect(fieldsOf(restored)[key], key).toEqual(fieldsOf(room)[key]);
    }
    expect(restored.yjsToken).toBe(room.yjsToken);
    expect(restored.createdAt).toBeInstanceOf(Date);
    expect(restored.createdAt.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    expect(restored.executionStartedAt?.toISOString()).toBe("2026-01-02T03:04:05.000Z");
  });

  it("keeps the internal user fields so reconnect still works", () => {
    const room = buildBusyRoom();
    const [interviewer, candidate] = room.users;

    const restored = roundTrip(room);

    expect(restored.findByReconnectToken(interviewer.reconnectToken)?.id).toBe(interviewer.id);
    expect(restored.findBySocketId("socket-2")?.id).toBe(candidate.id);
  });

  it("keeps when a user disconnected and the reconnect token they replaced", () => {
    const room = buildBusyRoom();

    const [interviewer, candidate] = roundTrip(room).users;

    expect(interviewer.disconnectedAt).toBe(Date.now() - 2_000);
    expect(candidate.disconnectedAt).toBeNull();
    expect(candidate.previousReconnectToken).toBe("c".repeat(32));
    expect(candidate.previousTokenRotatedAt).toBe(Date.now() - 1_000);
    expect(interviewer.previousReconnectToken).toBeNull();
    expect(interviewer.previousTokenRotatedAt).toBeNull();
  });

  it("loads a room stored before users had disconnectedAt or previousReconnectToken", () => {
    const json = JSON.parse(JSON.stringify(buildBusyRoom().toJSON()));
    for (const user of json.users) {
      delete user.disconnectedAt;
      delete user.previousReconnectToken;
      delete user.previousTokenRotatedAt;
    }

    const users = Room.fromJSON(json).users;

    expect(users.map((user) => user.disconnectedAt)).toEqual([null, null]);
    expect(users.map((user) => user.previousReconnectToken)).toEqual([null, null]);
    expect(users.map((user) => user.previousTokenRotatedAt)).toEqual([null, null]);
  });

  it("loads a room stored before isEditorResetPending existed as not pending", () => {
    const json = JSON.parse(JSON.stringify(buildBusyRoom().toJSON()));
    delete json.isEditorResetPending;

    expect(Room.fromJSON(json).isEditorResetPending).toBe(false);
  });

  it("loads a room stored before the interviewer session fields existed with no session", () => {
    const json = JSON.parse(JSON.stringify(buildBusyRoom().toJSON()));
    delete json.interviewerSessionId;
    delete json.interviewerEndedProblemId;

    const room = Room.fromJSON(json);

    expect(room.interviewerSessionId).toBeNull();
    expect(room.interviewerEndedProblemId).toBeNull();
  });

  it("loads a room stored before the pending scorecard field existed with none pending", () => {
    const json = JSON.parse(JSON.stringify(buildBusyRoom().toJSON()));
    delete json.interviewerPendingScorecard;

    expect(Room.fromJSON(json).interviewerPendingScorecard).toBeNull();
  });

  it("writes dates as ISO strings", () => {
    const json = buildBusyRoom().toJSON();

    expect(json.createdAt).toBe("2026-01-02T03:04:05.000Z");
    expect(json.lastActivityAt).toBe("2026-01-02T03:04:06.000Z");
    expect(json.executionStartedAt).toBe("2026-01-02T03:04:05.000Z");
    expect(json.hintStreamStartedAt).toBe("2026-01-02T03:04:05.000Z");
  });

  it("restores a new room with no locks", () => {
    const restored = roundTrip(new Room("abc-xyz", "collaboration"));

    expect(restored.executionInProgress).toBe(false);
    expect(restored.executionStartedAt).toBeNull();
    expect(restored.hintStreamStartedAt).toBeNull();
  });

  it("returns data that does not share objects with the room", () => {
    const room = buildBusyRoom();
    const json = room.toJSON();

    json.users[0].displayName = "Mallory";
    (json.customTestCases[0].input.nums as number[]).push(99);
    json.hintHistory.push("extra");

    expect(room.users[0].displayName).toBe("Ivy");
    expect(room.customTestCases[0].input.nums).toEqual([1, 2, 3]);
    expect(room.hintHistory).toEqual(["Try a hash map."]);
  });
});

describe("Room.fromJSON validation", () => {
  function validJson(): Record<string, unknown> {
    return JSON.parse(JSON.stringify(buildBusyRoom().toJSON()));
  }

  it.each<[string, (json: Record<string, unknown>) => void]>([
    ["a missing field", (json) => delete json.users],
    ["a missing version", (json) => delete json.version],
    ["a number field sent as a string", (json) => (json.hintsUsed = "3")],
    ["a negative counter", (json) => (json.submissionsUsed = -1)],
    ["an unknown mode", (json) => (json.mode = "pair")],
    ["an unknown user role", (json) => ((json.users as Array<{ role: string }>)[0].role = "admin")],
    ["a date that is not ISO", (json) => (json.createdAt = "yesterday")],
    ["a lock time that is not ISO", (json) => (json.executionStartedAt = 12)],
    ["a claim that is not a string", (json) => (json.hintStreamClaim = 7)],
    ["a room code in the wrong format", (json) => (json.roomCode = "not a code")],
    ["a bad pending hint request", (json) => (json.pendingHintRequest = { requestedBy: 1 })],
    [
      "a pending hint request without an expiry",
      (json) => delete (json.pendingHintRequest as Record<string, unknown>).expiresAt,
    ],
    ["a cooldown time that is not a number", (json) => (json.lastHintRequestAt = { u1: "now" })],
    ["custom test input that is not an object", (json) => (json.customTestCases = [{ input: 1 }])],
    [
      "a disconnect time that is not a number",
      (json) => ((json.users as Array<{ disconnectedAt: unknown }>)[0].disconnectedAt = "now"),
    ],
    ["an empty host name", (json) => (json.hostDisplayName = "  ")],
    ["a host name that is not a string", (json) => (json.hostDisplayName = 7)],
    ["a host name over 30 characters", (json) => (json.hostDisplayName = "x".repeat(31))],
  ])("rejects %s", (_label, corrupt) => {
    const json = validJson();
    corrupt(json);

    expect(() => Room.fromJSON(json)).toThrow();
  });

  it.each([null, undefined, "room", 42, []])("rejects %j", (input) => {
    expect(() => Room.fromJSON(input)).toThrow();
  });

  it("keeps the host name through a round trip", () => {
    const room = buildBusyRoom();
    room.hostDisplayName = "Alex";

    expect(Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON()))).hostDisplayName).toBe("Alex");
  });

  it("accepts the output of toJSON", () => {
    const json: SerializedRoom = buildBusyRoom().toJSON();

    expect(Room.fromJSON(json).roomCode).toBe("abc-xyz");
  });
});
