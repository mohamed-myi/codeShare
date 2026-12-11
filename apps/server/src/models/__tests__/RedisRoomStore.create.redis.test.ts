import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import {
  connectTestClients,
  deleteKeysUnder,
  indexKey,
  makeRedisRoomStore,
  TEST_ROOM_TTL_MS,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import { Room } from "../Room.js";
import { RoomCapacityError, RoomCodeCollisionError } from "../roomStoreErrors.js";

describeWithRedis("RedisRoomStore create and count", (redis) => {
  let clients: RedisClients;
  let keyPrefix: string;

  beforeAll(async () => {
    clients = await connectTestClients(redis.url);
  });

  afterAll(async () => {
    await clients.close();
  });

  beforeEach(() => {
    keyPrefix = redis.uniqueKeyPrefix();
  });

  afterEach(async () => {
    await deleteKeysUnder(clients, keyPrefix);
  });

  it("never passes the cap when 2 instances create at once", async () => {
    const otherClients = await connectTestClients(redis.url);
    try {
      const first = makeRedisRoomStore(clients, { keyPrefix, maxRooms: 5 });
      const second = makeRedisRoomStore(otherClients, { keyPrefix, maxRooms: 5 });

      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) =>
          (index % 2 === 0 ? first : second).create("collaboration"),
        ),
      );

      const created = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(created).toHaveLength(5);
      for (const result of rejected) expect(result.reason).toBeInstanceOf(RoomCapacityError);
      expect(await first.count()).toBe(5);
      expect(await second.count()).toBe(5);
    } finally {
      await otherClients.close();
    }
  });

  it("retries with a new code when the code is taken, and keeps the existing room", async () => {
    const store = makeRedisRoomStore(clients, { keyPrefix });
    const existing = await store.create("collaboration");
    await store.update(existing.roomCode, (room) => {
      room.problemId = "kept";
    });
    const codes = [existing.roomCode, "bcd-efg"];
    const triedSets: string[][] = [];
    const colliding = makeRedisRoomStore(clients, {
      keyPrefix,
      generateCode: (tried) => {
        triedSets.push([...tried]);
        return codes.shift() ?? "xyz-xyz";
      },
    });

    const created = await colliding.create("interview");

    expect(created.roomCode).toBe("bcd-efg");
    expect(triedSets).toEqual([[], [existing.roomCode]]);
    expect((await store.get(existing.roomCode))?.problemId).toBe("kept");
    expect((await store.get("bcd-efg"))?.mode).toBe("interview");
    expect(await store.count()).toBe(2);
  });

  it("rejects with a typed error when every code it tries is taken", async () => {
    const store = makeRedisRoomStore(clients, { keyPrefix });
    const existing = await store.create("collaboration");
    const colliding = makeRedisRoomStore(clients, {
      keyPrefix,
      generateCode: () => existing.roomCode,
    });

    await expect(colliding.create("collaboration")).rejects.toBeInstanceOf(RoomCodeCollisionError);
    expect(await store.count()).toBe(1);
  });

  it("counts rooms right through creates and repeated destroys", async () => {
    const store = makeRedisRoomStore(clients, { keyPrefix });
    const rooms = await Promise.all([
      store.create("collaboration"),
      store.create("interview"),
      store.create("collaboration"),
    ]);
    expect(await store.count()).toBe(3);

    await store.destroy(rooms[0].roomCode);
    await store.destroy(rooms[0].roomCode);
    await store.destroy("zzz-zzz");

    expect(await store.count()).toBe(2);
    expect(await clients.command.zCard(indexKey(keyPrefix))).toBe(2);
  });

  it("frees the slots of a crashed instance's rooms once their TTL passes", async () => {
    const crashed = makeRedisRoomStore(clients, { keyPrefix, maxRooms: 2 });
    await crashed.create("collaboration");
    await crashed.create("collaboration");
    await expect(crashed.create("collaboration")).rejects.toBeInstanceOf(RoomCapacityError);

    // The crashed instance never destroys its rooms; another one checks after the TTL.
    const afterTtl = Date.now() + TEST_ROOM_TTL_MS + 1;
    const survivor = makeRedisRoomStore(clients, { keyPrefix, maxRooms: 2, now: () => afterTtl });

    expect(await survivor.count()).toBe(0);
    await expect(survivor.create("collaboration")).resolves.toBeInstanceOf(Room);
    expect(await survivor.count()).toBe(1);
    expect(await clients.command.zCard(indexKey(keyPrefix))).toBe(1);
  });

  it("puts the room defaults it was given on new rooms", async () => {
    const store = makeRedisRoomStore(clients, {
      keyPrefix,
      roomOptions: { submissionLimit: 7, importLimit: 2, customTestCaseLimit: 4 },
    });

    const { roomCode } = await store.create("collaboration");

    expect(await store.get(roomCode)).toMatchObject({
      submissionLimit: 7,
      importLimit: 2,
      customTestCaseLimit: 4,
      version: 0,
    });
  });
});
