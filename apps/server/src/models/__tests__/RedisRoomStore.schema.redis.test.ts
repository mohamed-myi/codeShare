import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  connectTestClients,
  deleteKeysUnder,
  makeRedisRoomStore,
  roomKey,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import type { RedisRoomStore } from "../RedisRoomStore.js";
import type { Room } from "../Room.js";
import { ROOM_SCHEMA_VERSION } from "../roomSerialization.js";
import { RoomSchemaTooNewError, RoomStateInvalidError } from "../roomStoreErrors.js";

type Json = Record<string, unknown>;

// Rolling deploys run 2 releases on one Redis, so a value one can't read may be live.
describeWithRedis("RedisRoomStore schema changes", (redis) => {
  let clients: RedisClients;
  let keyPrefix: string;
  let logs: CapturedLogs;
  let store: RedisRoomStore;

  beforeAll(async () => {
    clients = await connectTestClients(redis.url);
  });

  afterAll(async () => {
    await clients.close();
  });

  beforeEach(() => {
    keyPrefix = redis.uniqueKeyPrefix();
    logs = createCapturingLogger();
    store = makeRedisRoomStore(clients, { keyPrefix, logger: logs.logger });
  });

  afterEach(async () => {
    await deleteKeysUnder(clients, keyPrefix);
  });

  async function createRoomWithUser(): Promise<Room> {
    const { roomCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      room.addUser("Alice", "peer", "socket-1");
    });
    const room = await store.get(roomCode);
    if (!room) throw new Error("room missing");
    return room;
  }

  /** Writes the room's JSON as another release would, at the stored version. */
  async function writeJson(room: Room, change: (json: Json) => void): Promise<string> {
    const json = room.toJSON() as unknown as Json;
    change(json);
    const data = JSON.stringify(json);
    await clients.command.hSet(roomKey(keyPrefix, room.roomCode), "data", data);
    return data;
  }

  function storedField(room: Room, field: string): Promise<string | null> {
    return clients.command.hGet(roomKey(keyPrefix, room.roomCode), field);
  }

  it("stores the schema version beside the room", async () => {
    const room = await createRoomWithUser();

    expect(await storedField(room, "schema")).toBe(String(ROOM_SCHEMA_VERSION));
  });

  it("keeps a room with an enum value from a newer release and rejects it", async () => {
    const room = await createRoomWithUser();
    const data = await writeJson(room, (json) => {
      json.mode = "pair-programming";
    });
    let calls = 0;

    await expect(store.get(room.roomCode)).rejects.toBeInstanceOf(RoomStateInvalidError);
    await expect(store.update(room.roomCode, () => (calls += 1))).rejects.toBeInstanceOf(
      RoomStateInvalidError,
    );

    expect(calls).toBe(0);
    expect(await storedField(room, "data")).toBe(data);
    expect(logs.byEvent("room_store_value_rejected")[0]).toEqual(
      expect.objectContaining({ reason: "invalid_room", issue_paths: ["mode"], level: 40 }),
    );
    expect(logs.text()).not.toContain("pair-programming");
    expect(logs.text()).not.toContain(room.yjsToken);
    expect(logs.byEvent("room_store_value_invalid")).toEqual([]);
  });

  it("logs the path of a bad token field but never the current or previous token", async () => {
    const room = await createRoomWithUser();
    const previousToken = "e".repeat(64);
    await writeJson(room, (json) => {
      const [user] = json.users as Json[];
      if (!user) throw new Error("user missing");
      user.previousReconnectToken = previousToken;
      user.previousTokenRotatedAt = -1;
    });

    await expect(store.get(room.roomCode)).rejects.toBeInstanceOf(RoomStateInvalidError);

    expect(logs.byEvent("room_store_value_rejected")[0]).toEqual(
      expect.objectContaining({ issue_paths: ["users.0.previousTokenRotatedAt"] }),
    );
    expect(logs.text()).not.toContain(previousToken);
    expect(logs.text()).not.toContain(room.users[0]?.reconnectToken);
  });

  it("keeps a field a newer release added when this release writes the room", async () => {
    const room = await createRoomWithUser();
    await writeJson(room, (json) => {
      json.whiteboard = { strokes: 3 };
      const [user] = json.users as Json[];
      if (user) user.cursorColor = "teal";
    });

    await store.update(room.roomCode, (draft) => {
      draft.hintsUsed = 1;
    });

    const written = JSON.parse((await storedField(room, "data")) ?? "{}") as Json;
    expect(written.whiteboard).toEqual({ strokes: 3 });
    expect((written.users as Json[])[0]?.cursorColor).toBe("teal");
    expect(written.hintsUsed).toBe(1);
  });

  it.each([
    { reason: "code_mismatch", change: (json: Json) => (json.roomCode = "zzz-zzz") },
    { reason: "version_mismatch", change: (json: Json) => (json.version = 7) },
  ])("keeps a room with a $reason and rejects it", async ({ reason, change }) => {
    const room = await createRoomWithUser();
    const key = roomKey(keyPrefix, room.roomCode);
    const data = await writeJson(room, change);
    const ttlBefore = await clients.command.pTTL(key);

    await expect(store.get(room.roomCode)).rejects.toBeInstanceOf(RoomStateInvalidError);

    expect(await storedField(room, "data")).toBe(data);
    expect(await clients.command.pTTL(key)).toBeLessThanOrEqual(ttlBefore);
    expect(logs.byEvent("room_store_value_rejected")).toEqual([
      expect.objectContaining({ reason }),
    ]);
  });

  it("rejects a room with a newer schema version without parsing it", async () => {
    const room = await createRoomWithUser();
    const key = roomKey(keyPrefix, room.roomCode);
    await clients.command.hSet(key, { schema: String(ROOM_SCHEMA_VERSION + 1), data: "<v2>" });

    await expect(store.get(room.roomCode)).rejects.toBeInstanceOf(RoomSchemaTooNewError);
    await expect(store.update(room.roomCode, () => undefined)).rejects.toBeInstanceOf(
      RoomSchemaTooNewError,
    );

    expect(await storedField(room, "data")).toBe("<v2>");
    expect(logs.byEvent("room_store_value_invalid")).toEqual([]);
  });

  it("won't overwrite a room a newer release wrote after this one read it", async () => {
    const room = await createRoomWithUser();
    const key = roomKey(keyPrefix, room.roomCode);
    const newer = { version: String(room.version + 1), schema: String(ROOM_SCHEMA_VERSION + 1) };

    const update = store.update(room.roomCode, (draft) => {
      void clients.command.hSet(key, { ...newer, data: "<v2>" });
      draft.hintsUsed = 1;
    });

    await expect(update).rejects.toBeInstanceOf(RoomSchemaTooNewError);
    expect(await clients.command.hGetAll(key)).toEqual({ ...newer, data: "<v2>" });
  });
});
