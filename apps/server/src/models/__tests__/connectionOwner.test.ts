import { describe, expect, it } from "vitest";
import {
  heldSeats,
  type InstanceLiveness,
  isConnectedFlagStale,
  releaseInstanceUsers,
} from "../connectionOwner.js";
import { Room } from "../Room.js";
import {
  applyJoin,
  type JoinRequest,
  markDisconnected,
  releaseDroppedJoin,
} from "../roomLifecycle.js";

const SELF = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("Room instance binding", () => {
  it("starts a new user with no instance", () => {
    const room = new Room("abc-xyz", "collaboration");

    expect(room.addUser("Alice", "peer", "socket-1").connectedInstanceId).toBeNull();
  });

  it("binds a user to the instance that holds its socket", () => {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");

    expect(room.bindUserInstance(user.id, SELF)).toBe(true);
    expect(room.users[0]?.connectedInstanceId).toBe(SELF);
  });

  it("clears the socket and instance and records the time when a user disconnects", () => {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");
    room.bindUserInstance(user.id, SELF);

    expect(markDisconnected(room, { socketId: "socket-1", nowMs: 5_000 })).toEqual({
      userId: user.id,
      graceEndsAtMs: 5_000 + room.gracePeriodMs,
    });
    expect(room.users[0]).toMatchObject({
      connected: false,
      socketId: null,
      connectedInstanceId: null,
      disconnectedAt: 5_000,
    });
  });

  it("clears the instance when a dropped reconnect is released", () => {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");
    room.bindUserInstance(user.id, SELF);

    const release = releaseDroppedJoin(room, {
      kind: "reconnected",
      userId: user.id,
      issuedToken: user.reconnectToken,
      presentedToken: "c".repeat(64),
      nowMs: 5_000,
    });

    expect(release).toEqual({ kind: "released", graceEndsAtMs: 5_000 + room.gracePeriodMs });
    expect(room.users[0]).toMatchObject({ connected: false, connectedInstanceId: null });
  });

  it("returns false for a user that isn't in the room", () => {
    const room = new Room("abc-xyz", "collaboration");

    expect(room.bindUserInstance("missing", SELF)).toBe(false);
  });

  it("keeps the instance out of the payload sent to clients", () => {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");
    room.bindUserInstance(user.id, SELF);

    expect(room.toSyncPayload().users[0]).not.toHaveProperty("connectedInstanceId");
  });

  it("keeps the instance through a JSON round trip", () => {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");
    room.bindUserInstance(user.id, SELF);

    const restored = Room.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));

    expect(restored.users[0]?.connectedInstanceId).toBe(SELF);
  });

  it("rejects stored state with an invalid instance id", () => {
    const room = new Room("abc-xyz", "collaboration");
    room.addUser("Alice", "peer", "socket-1");
    const json = room.toJSON();
    const user = json.users[0];
    if (!user) throw new Error("user missing");
    user.connectedInstanceId = "codeshare:instance:*";

    expect(() => Room.fromJSON(json)).toThrow();
  });
});

describe("join instance binding and takeover", () => {
  const NEW_TOKEN = "b".repeat(32);

  function join(overrides: Partial<JoinRequest>): JoinRequest {
    return {
      socketId: "socket-2",
      displayName: "Alice",
      reconnectToken: null,
      liveSocketIds: null,
      newUserId: "user-2",
      newReconnectToken: NEW_TOKEN,
      nowMs: 5_000,
      instanceId: SELF,
      isBeating: true,
      deadInstanceIds: [],
      hasPassedLimit: true,
      ...overrides,
    };
  }

  /** Alice is marked connected on socket-1, held by `owner`. */
  function roomWithConnectedAlice(owner: string | null) {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");
    if (owner) room.bindUserInstance(user.id, owner);
    return { room, token: user.reconnectToken };
  }

  it("binds a new user to this instance while its heartbeat beats", () => {
    const room = new Room("abc-xyz", "collaboration");

    applyJoin(room, join({}));

    expect(room.users[0]?.connectedInstanceId).toBe(SELF);
  });

  it("leaves a new user unbound until this instance's first beat lands", () => {
    const room = new Room("abc-xyz", "collaboration");

    applyJoin(room, join({ isBeating: false }));

    expect(room.users[0]?.connectedInstanceId).toBeNull();
  });

  it("takes the seat of a user whose instance is dead and binds it here", () => {
    const { room, token } = roomWithConnectedAlice(OTHER);

    const outcome = applyJoin(room, join({ reconnectToken: token, deadInstanceIds: [OTHER] }));

    expect(outcome.kind).toBe("reconnected");
    expect(room.users[0]).toMatchObject({ socketId: "socket-2", connectedInstanceId: SELF });
  });

  it("leaves a taken-over user unbound when this instance isn't beating", () => {
    const { room, token } = roomWithConnectedAlice(OTHER);

    applyJoin(room, join({ reconnectToken: token, deadInstanceIds: [OTHER], isBeating: false }));

    expect(room.users[0]).toMatchObject({ socketId: "socket-2", connectedInstanceId: null });
  });

  it("never takes the seat on another instance that isn't known dead, even with its socket gone", () => {
    const { room, token } = roomWithConnectedAlice(OTHER);

    const outcome = applyJoin(room, join({ reconnectToken: token, liveSocketIds: [] }));

    expect(outcome).toEqual({ kind: "session_active" });
    expect(room.users[0]).toMatchObject({ socketId: "socket-1", connectedInstanceId: OTHER });
  });

  it("keeps the live-socket check for a user on this instance", () => {
    const live = roomWithConnectedAlice(SELF);
    const ghost = roomWithConnectedAlice(SELF);

    const kept = applyJoin(
      live.room,
      join({ reconnectToken: live.token, liveSocketIds: ["socket-1"] }),
    );
    const taken = applyJoin(ghost.room, join({ reconnectToken: ghost.token, liveSocketIds: [] }));

    expect(kept).toEqual({ kind: "session_active" });
    expect(taken.kind).toBe("reconnected");
  });

  it("keeps the live-socket check for a user with no instance", () => {
    const { room, token } = roomWithConnectedAlice(null);

    const outcome = applyJoin(room, join({ reconnectToken: token, liveSocketIds: [] }));

    expect(outcome.kind).toBe("reconnected");
  });

  it("never lets a replaced token take a connected seat, even on a dead instance", () => {
    const { room, token } = roomWithConnectedAlice(OTHER);
    const user = room.users[0];
    if (!user) throw new Error("user missing");
    user.previousReconnectToken = token;
    user.previousTokenRotatedAt = 4_000;
    user.reconnectToken = "c".repeat(32);

    const outcome = applyJoin(room, join({ reconnectToken: token, deadInstanceIds: [OTHER] }));

    expect(outcome).toEqual({ kind: "session_active" });
  });
});

describe("releaseInstanceUsers", () => {
  function roomWithUsersOn(...owners: string[]): Room {
    const room = new Room("abc-xyz", "collaboration");
    owners.forEach((owner, index) => {
      const user = room.addUser(`User ${index}`, "peer", `socket-${index}`);
      room.bindUserInstance(user.id, owner);
    });
    room.lastActivityAt = new Date(1_000);
    return room;
  }

  it("marks the users held by the given instances disconnected and records the time", () => {
    const room = roomWithUsersOn(OTHER, SELF);

    const released = releaseInstanceUsers(room, { seats: heldSeats(room, [OTHER]), nowMs: 9_000 });

    expect(released).toEqual([
      {
        userId: room.users[0]?.id,
        graceEndsAtMs: 9_000 + room.gracePeriodMs,
        socketId: "socket-0",
      },
    ]);
    expect(room.users[0]).toMatchObject({
      connected: false,
      socketId: null,
      connectedInstanceId: null,
      disconnectedAt: 9_000,
    });
    expect(room.users[1]).toMatchObject({ connected: true, connectedInstanceId: SELF });
    // The released users get the idle time to come back.
    expect(room.lastActivityAt.getTime()).toBe(9_000);
  });

  it("changes nothing when no user is held by those instances, so a rerun is safe", () => {
    const room = roomWithUsersOn(OTHER);
    const seats = heldSeats(room, [OTHER]);
    releaseInstanceUsers(room, { seats, nowMs: 9_000 });

    const again = releaseInstanceUsers(room, { seats, nowMs: 12_000 });

    expect(again).toEqual([]);
    expect(room.users[0]?.disconnectedAt).toBe(9_000);
    expect(room.lastActivityAt.getTime()).toBe(9_000);
  });
});

describe("releaseInstanceUsers with a seat taken back since the snapshot", () => {
  function roomOnOther(): Room {
    const room = new Room("abc-xyz", "collaboration");
    room.bindUserInstance(room.addUser("Alice", "peer", "socket-old").id, OTHER);
    return room;
  }

  it("leaves a seat a new socket took back on the same instance", () => {
    const room = roomOnOther();
    const seats = heldSeats(room, [OTHER]);
    const alice = room.users[0];
    if (alice) alice.socketId = "socket-new";

    expect(releaseInstanceUsers(room, { seats, nowMs: 9_000 })).toEqual([]);
    expect(room.users[0]).toMatchObject({ connected: true, socketId: "socket-new" });
  });

  it("leaves a seat now bound to another instance", () => {
    const room = roomOnOther();
    const seats = heldSeats(room, [OTHER]);
    room.bindUserInstance(room.users[0]?.id ?? "", SELF);

    expect(releaseInstanceUsers(room, { seats, nowMs: 9_000 })).toEqual([]);
    expect(room.users[0]?.connected).toBe(true);
  });
});

describe("isConnectedFlagStale", () => {
  it.each<{
    connected: boolean;
    owner: string | null;
    liveness: InstanceLiveness;
    stale: boolean;
  }>([
    { connected: false, owner: null, liveness: "dead", stale: false },
    { connected: false, owner: OTHER, liveness: "dead", stale: false },
    { connected: true, owner: null, liveness: "dead", stale: false },
    { connected: true, owner: SELF, liveness: "dead", stale: false },
    { connected: true, owner: OTHER, liveness: "alive", stale: false },
    { connected: true, owner: OTHER, liveness: "unknown", stale: false },
    { connected: true, owner: OTHER, liveness: "dead", stale: true },
  ])("connected=$connected owner=$owner liveness=$liveness -> stale=$stale", ({
    connected,
    owner,
    liveness,
    stale,
  }) => {
    const user = { connected, connectedInstanceId: owner };

    expect(isConnectedFlagStale(user, { selfInstanceId: SELF, ownerLiveness: liveness })).toBe(
      stale,
    );
  });
});
