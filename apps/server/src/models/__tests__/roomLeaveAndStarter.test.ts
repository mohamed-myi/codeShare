import { describe, expect, it } from "vitest";
import { claimExecution } from "../executionClaims.js";
import { Room } from "../Room.js";
import { markDisconnected, removeExpiredUser, removeLeavingUser } from "../roomLifecycle.js";

const GRACE_MS = 10_000;

/** How an older release recorded Leave room: a flag on the user, who kept the seat. */
function markLeftByOlderRelease(room: Room, socketId: string): void {
  const user = room.users.find((candidate) => candidate.socketId === socketId);
  if (user) user.hasLeft = true;
}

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
  it("removes the leaver at once, rotates the Yjs token and restarts the idle time", () => {
    const room = roomWithAlex();
    room.addUser("Blair", "peer", "socket-2");
    const userId = room.users[0]?.id;
    const oldToken = room.yjsToken;
    room.lastActivityAt = new Date(0);

    const removal = removeLeavingUser(room, { socketId: "socket-1", nowMs: 5_000 });

    expect(removal).toEqual({
      departed: { userId, displayName: "Alex" },
      yjsToken: room.yjsToken,
      connectedSocketIds: ["socket-2"],
      remainingUsers: 1,
    });
    expect(room.yjsToken).not.toBe(oldToken);
    expect(room.users.map((user) => user.displayName)).toEqual(["Blair"]);
    expect(room.lastActivityAt.getTime()).toBe(5_000);
    expect(removeLeavingUser(room, { socketId: "socket-1", nowMs: 6_000 })).toBeNull();
  });

  it("leaves an empty room with no sockets to tell when the last person leaves", () => {
    const room = roomWithAlex();

    expect(removeLeavingUser(room, { socketId: "socket-1", nowMs: 0 })).toMatchObject({
      connectedSocketIds: [],
      remainingUsers: 0,
    });
    expect(room.users).toEqual([]);
  });

  it("ignores a leave from a socket with no seat, or from a disconnected user", () => {
    const room = roomWithAlex();
    const before = room.yjsToken;
    expect(removeLeavingUser(room, { socketId: "socket-unknown", nowMs: 0 })).toBeNull();
    markDisconnected(room, { socketId: "socket-1", nowMs: 0 });
    expect(removeLeavingUser(room, { socketId: "socket-1", nowMs: 0 })).toBeNull();
    expect(room.users).toHaveLength(1);
    expect(room.yjsToken).toBe(before);
  });

  it("reports no departure on grace expiry for a user an older release marked as left", () => {
    const left = roomWithAlex();
    const stayed = roomWithAlex();
    left.addUser("Blair", "peer", "socket-2");
    stayed.addUser("Blair", "peer", "socket-2");
    markLeftByOlderRelease(left, "socket-1");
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
    markLeftByOlderRelease(room, "socket-1");
    expect(room.toSyncPayload().users[0]).not.toHaveProperty("hasLeft");

    const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));
    expect(reloaded.users[0]?.hasLeft).toBe(true);

    const older = JSON.parse(JSON.stringify(roomWithAlex().toJSON()));
    delete older.users[0].hasLeft;
    expect(Room.fromJSON(older).users[0]?.hasLeft).toBe(false);
  });

  it("clears the leave when the user comes back", () => {
    const room = roomWithAlex();
    const userId = room.users[0]?.id ?? "";
    markLeftByOlderRelease(room, "socket-1");
    markDisconnected(room, { socketId: "socket-1", nowMs: 0 });

    room.reconnectUser(userId, "socket-3");

    expect(room.users[0]?.hasLeft).toBe(false);
  });
});
