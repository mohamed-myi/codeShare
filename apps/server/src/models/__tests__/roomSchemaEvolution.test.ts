import { describe, expect, it } from "vitest";
import { Room } from "../Room.js";
import { ROOM_SCHEMA_VERSION } from "../roomSerialization.js";

type Json = Record<string, unknown>;

/** A room JSON as a newer release would write it: known fields plus ones this one lacks. */
function newerReleaseJson(): Json {
  const room = new Room("abc-xyz", "collaboration");
  room.addUser("Alice", "peer", "socket-1");
  const json = room.toJSON() as unknown as Json;
  json.futureRoomField = { mode: "pair", limits: [1, 2] };
  const [user] = json.users as Json[];
  if (!user) throw new Error("user missing");
  user.futureUserField = "kept";
  return json;
}

describe("room schema evolution", () => {
  it("starts at schema version 1", () => {
    expect(ROOM_SCHEMA_VERSION).toBe(1);
  });

  it("keeps fields it doesn't know through a read and write-back", () => {
    const room = Room.fromJSON(newerReleaseJson());
    room.hintsUsed = 1;
    room.addUser("Bob", "peer", "socket-2");

    const written = room.toJSON() as unknown as Json;

    expect(written.futureRoomField).toEqual({ mode: "pair", limits: [1, 2] });
    const [alice, bob] = written.users as Json[];
    expect(alice?.futureUserField).toBe("kept");
    expect(bob).not.toHaveProperty("futureUserField");
    expect(written.hintsUsed).toBe(1);
  });

  it("drops a removed user's unknown fields with the user", () => {
    const room = Room.fromJSON(newerReleaseJson());
    const [alice] = room.users;
    if (!alice) throw new Error("user missing");

    room.removeUser(alice.id);

    expect((room.toJSON() as unknown as Json).users).toEqual([]);
  });

  it("keeps unknown fields off the room users and out of the client payload", () => {
    const room = Room.fromJSON(newerReleaseJson());

    expect(room.users[0]).not.toHaveProperty("futureUserField");
    expect(room.toSyncPayload()).not.toHaveProperty("futureRoomField");
    expect(room.toSyncPayload().users[0]).not.toHaveProperty("futureUserField");
  });

  it("shares no objects between unknown fields and the written JSON", () => {
    const room = Room.fromJSON(newerReleaseJson());
    const first = room.toJSON() as unknown as Json;
    (first.futureRoomField as { limits: number[] }).limits.push(99);

    expect((room.toJSON() as unknown as Json).futureRoomField).toEqual({
      mode: "pair",
      limits: [1, 2],
    });
  });

  it("fills recently added fields with their defaults when absent", () => {
    const json = newerReleaseJson();
    delete json.lastHintRequestAt;
    const [user] = json.users as Json[];
    for (const field of USER_FIELDS_WITH_DEFAULTS) delete user?.[field];

    const room = Room.fromJSON(json);

    expect(room.lastHintRequestAt).toEqual({});
    expect(room.users[0]).toMatchObject({
      disconnectedAt: null,
      previousReconnectToken: null,
      previousTokenRotatedAt: null,
      connectedInstanceId: null,
    });
  });

  it("keeps lifecycle, token and hint fields next to unknown ones through a round trip", () => {
    const room = Room.fromJSON(newerReleaseJson());
    const [alice] = room.users;
    if (!alice) throw new Error("user missing");
    Object.assign(alice, {
      connected: false,
      socketId: null,
      disconnectedAt: 5_000,
      previousReconnectToken: "d".repeat(64),
      previousTokenRotatedAt: 4_000,
    });
    room.pendingHintRequest = {
      requestedBy: alice.id,
      requestedAt: "2026-12-11T10:00:00.000Z",
      requestId: "request-1",
      expiresAt: "2026-12-11T10:01:00.000Z",
    };
    room.lastHintRequestAt = { [alice.id]: 3_000 };
    room.hintStreaming = true;
    room.hintStreamStartedAt = new Date("2026-12-11T10:00:30.000Z");
    room.hintStreamClaim = "claim-1";

    const copy = Room.fromJSON(room.toJSON());

    expect(copy.toJSON()).toEqual(room.toJSON());
    expect(copy.users[0]).toMatchObject({ disconnectedAt: 5_000, previousTokenRotatedAt: 4_000 });
    expect(copy.hintStreamClaim).toBe("claim-1");
    expect((copy.toJSON() as unknown as Json).futureRoomField).toBeDefined();
  });
});

const USER_FIELDS_WITH_DEFAULTS = [
  "disconnectedAt",
  "previousReconnectToken",
  "previousTokenRotatedAt",
  "connectedInstanceId",
] as const;
