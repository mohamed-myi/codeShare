import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  connectTestClients,
  deleteKeysUnder,
  indexKey,
  makeRedisRoomStore,
  roomKey,
  TEST_ROOM_TTL_MS,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import type { RedisRoomStore } from "../RedisRoomStore.js";
import type { Room } from "../Room.js";
import { RoomStateInvalidError } from "../roomStoreErrors.js";

const NEARLY_FULL_TTL_MS = TEST_ROOM_TTL_MS - 5_000;

describeWithRedis("RedisRoomStore stored values", (redis) => {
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

  /** A room with a user, so its JSON holds a reconnect token and a Yjs token. */
  async function createRoomWithSecrets(): Promise<Room> {
    const { roomCode } = await store.create("collaboration");
    await store.update(roomCode, (room) => {
      room.addUser("Alice", "peer", "socket-1");
    });
    const room = await store.get(roomCode);
    if (!room) throw new Error("room missing");
    return room;
  }

  function hashValue(room: Room, change: (json: Record<string, unknown>) => void): string[] {
    const json = room.toJSON() as unknown as Record<string, unknown>;
    change(json);
    return ["version", String(room.version), "data", JSON.stringify(json)];
  }

  const corruptions: Array<{ reason: string; write: (room: Room) => string[][] }> = [
    { reason: "invalid_json", write: () => [["HSET", "version", "1", "data", "{not json"]] },
    { reason: "missing_field", write: () => [["HDEL", "data"]] },
    { reason: "invalid_version", write: () => [["HSET", "version", "-1"]] },
    {
      reason: "invalid_room",
      write: (room) => [["HSET", ...hashValue(room, (json) => (json.mode = "bogus"))]],
    },
    {
      reason: "code_mismatch",
      write: (room) => [["HSET", ...hashValue(room, (json) => (json.roomCode = "zzz-zzz"))]],
    },
    { reason: "version_mismatch", write: () => [["HSET", "version", "7"]] },
    { reason: "wrong_type", write: () => [["DEL"], ["SET", "a string"]] },
  ];

  it.each(corruptions)("treats a $reason value as missing, logs it and deletes it", async ({
    reason,
    write,
  }) => {
    const room = await createRoomWithSecrets();
    const key = roomKey(keyPrefix, room.roomCode);
    for (const [command = "", ...args] of write(room)) {
      await clients.command.sendCommand([command, key, ...args]);
    }

    await expect(store.get(room.roomCode)).resolves.toBeUndefined();

    expect(logs.byEvent("room_store_value_invalid")).toEqual([
      expect.objectContaining({ reason, level: 40 }),
    ]);
    expect(await clients.command.exists(key)).toBe(0);
    expect(await store.count()).toBe(0);
    const [user] = room.users;
    expect(logs.text()).not.toContain(user?.reconnectToken);
    expect(logs.text()).not.toContain(room.yjsToken);
  });

  it("returns undefined from update on an invalid value without calling the mutator", async () => {
    const { roomCode } = await store.create("collaboration");
    await clients.command.hSet(roomKey(keyPrefix, roomCode), "data", "[]");
    let calls = 0;

    expect(await store.update(roomCode, () => (calls += 1))).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("refuses to write state it couldn't read back, and writes nothing", async () => {
    const { roomCode } = await store.create("collaboration");

    const update = store.update(roomCode, (room) => {
      for (const name of ["A", "B", "C"]) room.addUser(name, "peer", `socket-${name}`);
    });

    await expect(update).rejects.toBeInstanceOf(RoomStateInvalidError);
    expect((await store.get(roomCode))?.users).toEqual([]);
  });

  it("sets the room TTL on create and refreshes it on update and touch", async () => {
    const { roomCode } = await store.create("collaboration");
    const key = roomKey(keyPrefix, roomCode);
    expect(await clients.command.pTTL(key)).toBeGreaterThan(NEARLY_FULL_TTL_MS);
    expect(await clients.command.pTTL(indexKey(keyPrefix))).toBeGreaterThan(NEARLY_FULL_TTL_MS);

    await clients.command.pExpire(key, 1_000);
    await store.update(roomCode, (room) => {
      room.hintsUsed = 1;
    });
    expect(await clients.command.pTTL(key)).toBeGreaterThan(NEARLY_FULL_TTL_MS);

    await clients.command.pExpire(key, 1_000);
    expect(await store.touch(roomCode)).toBe(true);
    expect(await clients.command.pTTL(key)).toBeGreaterThan(NEARLY_FULL_TTL_MS);
    expect(await store.touch("zzz-zzz")).toBe(false);
  });

  it("moves the room's index expiry forward on touch", async () => {
    let clock = Date.now();
    const timed = makeRedisRoomStore(clients, { keyPrefix, now: () => clock });
    const { roomCode } = await timed.create("collaboration");
    const index = indexKey(keyPrefix);
    expect(await clients.command.zScore(index, roomCode)).toBe(clock + TEST_ROOM_TTL_MS);

    clock += 5_000;
    await timed.touch(roomCode);

    expect(await clients.command.zScore(index, roomCode)).toBe(clock + TEST_ROOM_TTL_MS);
  });

  it("keeps room secrets out of the logs when updates give up", async () => {
    const room = await createRoomWithSecrets();
    const limited = makeRedisRoomStore(clients, {
      keyPrefix,
      logger: logs.logger,
      maxUpdateAttempts: 1,
    });

    const update = limited.update(room.roomCode, (draft) => {
      void clients.command.hSet(roomKey(keyPrefix, room.roomCode), "version", "99");
      draft.hintsUsed = 1;
    });

    await expect(update).rejects.toThrow();
    expect(logs.byEvent("room_store_update_conflict")).toHaveLength(1);
    expect(logs.text()).not.toContain(room.users[0]?.reconnectToken);
    expect(logs.text()).not.toContain(room.yjsToken);
  });
});
