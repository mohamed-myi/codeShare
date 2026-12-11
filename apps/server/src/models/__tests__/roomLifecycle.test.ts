import { describe, expect, it } from "vitest";
import { Room } from "../Room.js";
import {
  applyJoin,
  isEmpty,
  isIdle,
  type JoinRequest,
  markDisconnected,
  REPLACED_TOKEN_WINDOW_MS,
  releaseDroppedJoin,
  removeExpiredUser,
} from "../roomLifecycle.js";

const GRACE_MS = 10_000;
const T0 = Date.UTC(2026, 0, 2);
const TOKEN_A = "a".repeat(32);
const TOKEN_B = "b".repeat(32);
const TOKEN_C = "c".repeat(32);

function newRoom(mode: "collaboration" | "interview" = "collaboration"): Room {
  return new Room("abc-xyz", mode, { gracePeriodMs: GRACE_MS });
}

function request(overrides: Partial<JoinRequest> = {}): JoinRequest {
  return {
    socketId: "socket-1",
    displayName: "Alice",
    reconnectToken: null,
    liveSocketIds: null,
    newUserId: "user-1",
    newReconnectToken: TOKEN_A,
    nowMs: T0,
    instanceId: "instance-1",
    isBeating: true,
    deadInstanceIds: [],
    hasPassedLimit: true,
    ...overrides,
  };
}

/** Seats Alice on socket-1 with TOKEN_A, then marks her disconnected at T0. */
function roomWithDisconnectedAlice(): Room {
  const room = newRoom();
  applyJoin(room, request());
  markDisconnected(room, { socketId: "socket-1", nowMs: T0 });
  return room;
}

/** Alice reconnects with TOKEN_A at T0 + 1s (rotated to TOKEN_B), then disconnects at T0 + 2s. */
function roomWithReplacedToken(): Room {
  const room = roomWithDisconnectedAlice();
  applyJoin(room, reconnect());
  markDisconnected(room, { socketId: "socket-2", nowMs: T0 + 2_000 });
  return room;
}

/** A later join that presents TOKEN_A, which Alice's last reconnect replaced. */
function replacedTokenJoin(overrides: Partial<JoinRequest> = {}): JoinRequest {
  return reconnect({
    socketId: "socket-3",
    newUserId: "user-2",
    newReconnectToken: TOKEN_C,
    nowMs: T0 + 3_000,
    ...overrides,
  });
}

function reconnect(overrides: Partial<JoinRequest> = {}): JoinRequest {
  return request({
    socketId: "socket-2",
    reconnectToken: TOKEN_A,
    newUserId: "unused-id",
    newReconnectToken: TOKEN_B,
    nowMs: T0 + 1_000,
    ...overrides,
  });
}

describe("applyJoin", () => {
  it("seats a new user with the id, token and time from the request", () => {
    const room = newRoom();

    const outcome = applyJoin(room, request());

    expect(outcome).toMatchObject({
      kind: "joined",
      user: { id: "user-1", displayName: "Alice", role: "peer", reconnectToken: TOKEN_A },
    });
    expect(room.users[0]).toMatchObject({
      socketId: "socket-1",
      connected: true,
      disconnectedAt: null,
      previousReconnectToken: null,
    });
    expect(room.lastActivityAt.getTime()).toBe(T0);
  });

  it("returns a sync payload that shares nothing with the room and has no secrets", () => {
    const room = newRoom();

    const outcome = applyJoin(room, request());
    if (outcome.kind !== "joined") throw new Error(outcome.kind);

    expect(outcome.sync.users).not.toBe(room.toSyncPayload().users);
    expect(Object.keys(outcome.sync.users[0]).sort()).toEqual([
      "connected",
      "displayName",
      "id",
      "role",
    ]);
  });

  it("gives the first Mock Interview user the interviewer role and the second the candidate role", () => {
    const room = newRoom("interview");

    applyJoin(room, request());
    applyJoin(
      room,
      request({ socketId: "socket-2", newUserId: "user-2", newReconnectToken: TOKEN_B }),
    );

    expect(room.users.map((user) => user.role)).toEqual(["interviewer", "candidate"]);
  });

  it.each([
    ["the interviewer's grace period ends", "expired"],
    ["the interviewer's join drops", "dropped"],
  ])("gives the interviewer role to the next joiner after %s", (_label, release) => {
    const room = newRoom("interview");
    applyJoin(room, request());
    applyJoin(
      room,
      request({ socketId: "socket-2", newUserId: "user-2", newReconnectToken: TOKEN_B }),
    );
    if (release === "expired") {
      markDisconnected(room, { socketId: "socket-1", nowMs: T0 });
      removeExpiredUser(room, { userId: "user-1", nowMs: T0 + GRACE_MS });
    } else {
      releaseDroppedJoin(room, { kind: "joined", userId: "user-1", issuedToken: TOKEN_A });
    }

    const outcome = applyJoin(
      room,
      request({ socketId: "socket-3", newUserId: "user-3", newReconnectToken: TOKEN_C }),
    );

    expect(outcome).toMatchObject({ kind: "joined", user: { role: "interviewer" } });
    expect(room.users.map((user) => user.role).sort()).toEqual(["candidate", "interviewer"]);
  });

  it("returns the same user again for a socket that already joined", () => {
    const room = newRoom();
    applyJoin(room, request());

    const outcome = applyJoin(room, request({ newUserId: "user-2", newReconnectToken: TOKEN_B }));

    expect(outcome).toMatchObject({ kind: "duplicate", user: { id: "user-1" } });
    expect(room.users).toHaveLength(1);
  });

  it("reconnects a disconnected user by token and rotates the token", () => {
    const room = roomWithDisconnectedAlice();

    const outcome = applyJoin(room, reconnect());

    expect(outcome).toMatchObject({
      kind: "reconnected",
      user: { id: "user-1", reconnectToken: TOKEN_B },
    });
    expect(room.users[0]).toMatchObject({
      connected: true,
      socketId: "socket-2",
      disconnectedAt: null,
      previousReconnectToken: TOKEN_A,
      previousTokenRotatedAt: T0 + 1_000,
    });
  });

  it("reports a full room when the token matches nobody", () => {
    const room = newRoom();
    applyJoin(room, request());
    applyJoin(
      room,
      request({ socketId: "socket-2", newUserId: "user-2", newReconnectToken: TOKEN_B }),
    );

    const outcome = applyJoin(room, request({ socketId: "socket-3", reconnectToken: TOKEN_C }));

    expect(outcome).toEqual({ kind: "full" });
  });

  it("gives a connected user's seat to their token when their socket is gone", () => {
    const room = newRoom();
    applyJoin(room, request());

    const outcome = applyJoin(room, reconnect({ liveSocketIds: ["socket-2"] }));

    expect(outcome).toMatchObject({ kind: "reconnected", user: { id: "user-1" } });
    expect(room.users).toHaveLength(1);
    expect(room.users[0].socketId).toBe("socket-2");
  });

  it.each([
    ["the socket is live", ["socket-1", "socket-2"]],
    ["the live sockets are unknown", null],
  ])("rejects a connected user's token and seats nobody when %s", (_label, liveSocketIds) => {
    const room = newRoom();
    applyJoin(room, request());

    const outcome = applyJoin(room, reconnect({ liveSocketIds }));

    expect(outcome).toEqual({ kind: "session_active" });
    expect(room.users).toHaveLength(1);
    expect(room.users[0].socketId).toBe("socket-1");
  });

  it("refuses a held seat to an attempt that hasn't passed the join limit", () => {
    const room = newRoom();
    applyJoin(room, request());

    const outcome = applyJoin(room, reconnect({ hasPassedLimit: false }));

    expect(outcome).toEqual({ kind: "session_active" });
  });

  it.each([
    ["a free seat", reconnect({ liveSocketIds: ["socket-2"], hasPassedLimit: false })],
    ["a new user", request({ socketId: "socket-2", newUserId: "user-2", hasPassedLimit: false })],
  ])("sends %s back for the join limit before it changes the room", (_label, join) => {
    const room = newRoom();
    applyJoin(room, request());
    const before = room.toJSON();

    const outcome = applyJoin(room, join);

    expect(outcome).toEqual({ kind: "limit_required" });
    expect(room.toJSON()).toEqual(before);
  });

  it("rejects the replaced token while its user is connected, even with a free seat", () => {
    const room = roomWithDisconnectedAlice();
    applyJoin(room, reconnect());

    const outcome = applyJoin(
      room,
      reconnect({ socketId: "socket-3", newReconnectToken: TOKEN_C, liveSocketIds: [] }),
    );

    expect(outcome).toEqual({ kind: "session_active" });
    expect(room.users).toHaveLength(1);
  });

  it("accepts the replaced token inside the window while its owner is disconnected, then retires it", () => {
    // The client never got TOKEN_B, so it still holds TOKEN_A.
    const room = roomWithReplacedToken();

    const outcome = applyJoin(room, replacedTokenJoin());

    expect(outcome).toMatchObject({ kind: "reconnected", user: { id: "user-1" } });
    expect(room.users).toHaveLength(1);
    expect(room.users[0]).toMatchObject({
      socketId: "socket-3",
      reconnectToken: TOKEN_C,
      previousReconnectToken: null,
      previousTokenRotatedAt: null,
    });
  });

  it("rejects the replaced token once the window after the rotation has passed, and drops it", () => {
    const room = roomWithReplacedToken();

    const outcome = applyJoin(
      room,
      replacedTokenJoin({ nowMs: T0 + 1_000 + REPLACED_TOKEN_WINDOW_MS }),
    );

    expect(outcome).toMatchObject({ kind: "joined", user: { id: "user-2" } });
    expect(room.users.find((user) => user.id === "user-1")).toMatchObject({
      connected: false,
      reconnectToken: TOKEN_B,
      previousReconnectToken: null,
      previousTokenRotatedAt: null,
    });
  });

  it("rejects the replaced token on a second use", () => {
    const room = roomWithReplacedToken();
    applyJoin(room, replacedTokenJoin());
    markDisconnected(room, { socketId: "socket-3", nowMs: T0 + 4_000 });

    const outcome = applyJoin(
      room,
      replacedTokenJoin({
        socketId: "socket-4",
        newReconnectToken: "d".repeat(32),
        nowMs: T0 + 5_000,
      }),
    );

    expect(outcome).toMatchObject({ kind: "joined", user: { id: "user-2" } });
    expect(room.users.find((user) => user.id === "user-1")).toMatchObject({
      connected: false,
      reconnectToken: TOKEN_C,
    });
  });

  it("gives the same result when the join mutator re-runs on a copy of the room", () => {
    const stored = roomWithReplacedToken().toJSON();
    const first = Room.fromJSON(stored);
    const second = Room.fromJSON(stored);

    const outcomes = [
      applyJoin(first, replacedTokenJoin()),
      applyJoin(second, replacedTokenJoin()),
    ];

    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(first.toJSON()).toEqual(second.toJSON());
    expect(outcomes[0].kind).toBe("reconnected");
  });

  it("replaces the previous token and its time on a reconnect with the current token", () => {
    const room = roomWithReplacedToken();

    applyJoin(
      room,
      replacedTokenJoin({ reconnectToken: TOKEN_B, newUserId: "unused-id", nowMs: T0 + 5_000 }),
    );
    markDisconnected(room, { socketId: "socket-3", nowMs: T0 + 6_000 });

    expect(room.users[0]).toMatchObject({
      reconnectToken: TOKEN_C,
      previousReconnectToken: TOKEN_B,
      previousTokenRotatedAt: T0 + 5_000,
    });
    expect(
      applyJoin(room, replacedTokenJoin({ socketId: "socket-4", nowMs: T0 + 7_000 })).kind,
    ).toBe("joined");
  });
});

describe("markDisconnected", () => {
  it("marks the user on the socket disconnected at the given time", () => {
    const room = newRoom();
    applyJoin(room, request());

    expect(markDisconnected(room, { socketId: "socket-1", nowMs: T0 + 5 })).toEqual({
      userId: "user-1",
      graceEndsAtMs: T0 + 5 + GRACE_MS,
    });
    expect(room.users[0]).toMatchObject({
      connected: false,
      socketId: null,
      disconnectedAt: T0 + 5,
    });
  });

  it("changes nothing when no connected user has the socket", () => {
    const room = roomWithDisconnectedAlice();

    expect(markDisconnected(room, { socketId: "socket-1", nowMs: T0 + 5 })).toBeNull();
    expect(room.users[0].disconnectedAt).toBe(T0);
  });
});

describe("removeExpiredUser", () => {
  it("keeps a user who is connected again", () => {
    const room = roomWithDisconnectedAlice();
    applyJoin(room, reconnect());

    expect(removeExpiredUser(room, { userId: "user-1", nowMs: T0 + GRACE_MS })).toEqual({
      kind: "kept",
    });
    expect(room.users).toHaveLength(1);
  });

  it("keeps a user whose grace period hasn't passed and says how long is left", () => {
    const room = roomWithDisconnectedAlice();
    const token = room.yjsToken;

    const outcome = removeExpiredUser(room, { userId: "user-1", nowMs: T0 + 4_000 });

    expect(outcome).toEqual({ kind: "pending", remainingMs: GRACE_MS - 4_000 });
    expect(room.users).toHaveLength(1);
    expect(room.yjsToken).toBe(token);
  });

  it("removes the user once the grace period passed and rotates the Yjs token", () => {
    const room = roomWithDisconnectedAlice();
    applyJoin(
      room,
      request({ socketId: "socket-9", newUserId: "user-2", newReconnectToken: TOKEN_C }),
    );
    const token = room.yjsToken;

    const outcome = removeExpiredUser(room, { userId: "user-1", nowMs: T0 + GRACE_MS });

    expect(outcome).toMatchObject({
      kind: "removed",
      remainingUsers: 1,
      connectedSocketIds: ["socket-9"],
    });
    expect(outcome.kind === "removed" && outcome.yjsToken).toBe(room.yjsToken);
    expect(room.yjsToken).not.toBe(token);
    expect(room.users.map((user) => user.id)).toEqual(["user-2"]);
  });

  it("gives a full grace period to a disconnected user with no disconnect time, as older rooms have", () => {
    const room = roomWithDisconnectedAlice();
    room.users[0].disconnectedAt = null;

    const outcome = removeExpiredUser(room, { userId: "user-1", nowMs: T0 + 50_000 });

    expect(outcome).toEqual({ kind: "pending", remainingMs: GRACE_MS });
    expect(room.users[0].disconnectedAt).toBe(T0 + 50_000);
    expect(
      removeExpiredUser(room, { userId: "user-1", nowMs: T0 + 50_000 + GRACE_MS }),
    ).toMatchObject({ kind: "removed", remainingUsers: 0, connectedSocketIds: [] });
    expect(isEmpty(room)).toBe(true);
  });
});

describe("releaseDroppedJoin", () => {
  it("removes a new user whose socket dropped during the join", () => {
    const room = newRoom("interview");
    applyJoin(room, request());

    const outcome = releaseDroppedJoin(room, {
      kind: "joined",
      userId: "user-1",
      issuedToken: TOKEN_A,
    });

    expect(outcome).toEqual({ kind: "removed" });
    expect(isEmpty(room)).toBe(true);
  });

  it("puts back the token a dropped reconnect presented, so it works again", () => {
    const room = roomWithDisconnectedAlice();
    applyJoin(room, reconnect());

    const outcome = releaseDroppedJoin(room, {
      kind: "reconnected",
      userId: "user-1",
      issuedToken: TOKEN_B,
      presentedToken: TOKEN_A,
      nowMs: T0 + 3_000,
    });

    expect(outcome).toEqual({ kind: "released", graceEndsAtMs: T0 + 3_000 + GRACE_MS });
    expect(room.users[0]).toMatchObject({
      connected: false,
      socketId: null,
      reconnectToken: TOKEN_A,
      previousReconnectToken: null,
      previousTokenRotatedAt: null,
      disconnectedAt: T0 + 3_000,
    });
    expect(applyJoin(room, reconnect({ socketId: "socket-3" })).kind).toBe("reconnected");
  });

  it("changes nothing when a later join already took the seat", () => {
    const room = roomWithDisconnectedAlice();
    applyJoin(room, reconnect());

    const outcome = releaseDroppedJoin(room, {
      kind: "reconnected",
      userId: "user-1",
      issuedToken: TOKEN_C,
      presentedToken: TOKEN_A,
      nowMs: T0 + 3_000,
    });

    expect(outcome).toEqual({ kind: "unchanged" });
    expect(room.users[0]).toMatchObject({ connected: true, reconnectToken: TOKEN_B });
  });
});

describe("isIdle", () => {
  it("is true only when nobody is connected and the room was quiet for the TTL", () => {
    const room = roomWithDisconnectedAlice();
    room.lastActivityAt = new Date(T0);

    expect(isIdle(room, { idleTtlMs: 1_000, nowMs: T0 + 999 })).toBe(false);
    expect(isIdle(room, { idleTtlMs: 1_000, nowMs: T0 + 1_000 })).toBe(true);
    applyJoin(room, reconnect());
    expect(isIdle(room, { idleTtlMs: 1_000, nowMs: T0 + 60_000 })).toBe(false);
  });
});
