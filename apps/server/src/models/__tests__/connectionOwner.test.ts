import { describe, expect, it } from "vitest";
import { type InstanceLiveness, isConnectedFlagStale } from "../connectionOwner.js";
import { Room } from "../Room.js";
import { applyJoin, markDisconnected, releaseDroppedJoin } from "../roomLifecycle.js";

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

  it("clears the instance when a user reconnects on a new socket", () => {
    const room = new Room("abc-xyz", "collaboration");
    const user = room.addUser("Alice", "peer", "socket-1");
    room.bindUserInstance(user.id, OTHER);

    const outcome = applyJoin(room, {
      socketId: "socket-2",
      displayName: "Alice",
      reconnectToken: user.reconnectToken,
      liveSocketIds: [],
      newUserId: "unused",
      newReconnectToken: "b".repeat(64),
      nowMs: 5_000,
    });

    expect(outcome.kind).toBe("reconnected");
    expect(room.users[0]).toMatchObject({ socketId: "socket-2", connectedInstanceId: null });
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
