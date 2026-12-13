import { describe, expect, it } from "vitest";
import { claimExecution } from "../executionClaims.js";
import { Room } from "../Room.js";
import { markDisconnected, markLeft, removeExpiredUser } from "../roomLifecycle.js";

const GRACE_MS = 10_000;

function roomWithAlex(): Room {
  const room = new Room("abc-xyz", "collaboration", {
    gracePeriodMs: GRACE_MS,
    executionStaleMs: 1_000,
  });
  room.addUser("Alex", "peer", "socket-1");
  room.problemId = "problem-1";
  return room;
}

describe("who started the run", () => {
  it("takes the starter's name from the room and clears it with the claim", () => {
    const room = roomWithAlex();

    const attempt = claimExecution(room, { socketId: "socket-1", executionType: "submit" });

    expect(attempt.ok && attempt.startedBy).toEqual({
      displayName: "Alex",
      executionType: "submit",
    });
    expect(room.toSyncPayload().executionStartedBy).toEqual({
      displayName: "Alex",
      executionType: "submit",
    });
    room.finishExecution(attempt.ok ? attempt.claim : "");
    expect(room.toSyncPayload().executionStartedBy).toBeNull();
  });

  it("has no starter when the requester's seat isn't found", () => {
    const room = roomWithAlex();

    const attempt = claimExecution(room, { socketId: "socket-unknown", executionType: "run" });

    expect(attempt.ok && attempt.startedBy).toBeNull();
    expect(room.toSyncPayload().executionStartedBy).toBeNull();
  });

  it("sends no starter once the run's claim went stale", () => {
    const room = roomWithAlex();
    claimExecution(room, { socketId: "socket-1", executionType: "run" });
    room.executionStartedAt = new Date(Date.now() - 5_000);

    expect(room.toSyncPayload().executionInProgress).toBe(false);
    expect(room.toSyncPayload().executionStartedBy).toBeNull();
  });

  it("clears the starter on a problem switch", () => {
    const room = roomWithAlex();
    claimExecution(room, { socketId: "socket-1", executionType: "run" });

    room.switchProblem("problem-2", 2);

    expect(room.executionStartedBy).toBeNull();
  });

  it("keeps the starter through the stored form", () => {
    const room = roomWithAlex();
    claimExecution(room, { socketId: "socket-1", executionType: "run" });

    const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));

    expect(reloaded.toSyncPayload().executionStartedBy).toEqual({
      displayName: "Alex",
      executionType: "run",
    });
  });

  it("rejects a stored starter with an unknown action", () => {
    const json = JSON.parse(JSON.stringify(roomWithAlex().toJSON()));
    json.executionStartedBy = { displayName: "Alex", executionType: "deploy" };

    expect(() => Room.fromJSON(json)).toThrow();
  });
});

describe("leaving the room", () => {
  it("marks a leave once and never shows the flag in room state", () => {
    const room = roomWithAlex();
    const userId = room.users[0]?.id;

    expect(markLeft(room, "socket-1")).toEqual({ userId, displayName: "Alex" });
    expect(markLeft(room, "socket-1")).toBeNull();
    expect(room.toSyncPayload().users[0]).not.toHaveProperty("hasLeft");
  });

  it("ignores a leave from a socket with no seat", () => {
    expect(markLeft(roomWithAlex(), "socket-unknown")).toBeNull();
  });

  it("reports a departure on grace expiry only when the user didn't press Leave room", () => {
    const left = roomWithAlex();
    const stayed = roomWithAlex();
    left.addUser("Blair", "peer", "socket-2");
    stayed.addUser("Blair", "peer", "socket-2");
    markLeft(left, "socket-1");
    for (const room of [left, stayed]) markDisconnected(room, { socketId: "socket-1", nowMs: 0 });

    const leftOutcome = removeExpiredUser(left, {
      userId: left.users[0]?.id ?? "",
      nowMs: GRACE_MS,
    });
    const stayedUserId = stayed.users[0]?.id ?? "";
    const stayedOutcome = removeExpiredUser(stayed, { userId: stayedUserId, nowMs: GRACE_MS });

    expect(leftOutcome).toMatchObject({ kind: "removed", departed: null });
    expect(stayedOutcome).toMatchObject({
      kind: "removed",
      departed: { userId: stayedUserId, displayName: "Alex" },
    });
  });

  it("keeps the leave through the stored form, and loads older rooms as not left", () => {
    const room = roomWithAlex();
    markLeft(room, "socket-1");

    const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));
    expect(reloaded.users[0]?.hasLeft).toBe(true);

    const older = JSON.parse(JSON.stringify(roomWithAlex().toJSON()));
    delete older.users[0].hasLeft;
    expect(Room.fromJSON(older).users[0]?.hasLeft).toBe(false);
  });

  it("clears the leave when the user comes back", () => {
    const room = roomWithAlex();
    const userId = room.users[0]?.id ?? "";
    markLeft(room, "socket-1");
    markDisconnected(room, { socketId: "socket-1", nowMs: 0 });

    room.reconnectUser(userId, "socket-3");

    expect(room.users[0]?.hasLeft).toBe(false);
  });
});
