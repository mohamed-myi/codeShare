import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  connectTestClients,
  deleteKeysUnder,
  makeRedisRoomStore,
  roomKey,
  storedHintsUsed,
  writeRivalVersion,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import type { RedisRoomStore } from "../RedisRoomStore.js";
import type { Room } from "../Room.js";
import { RoomUpdateConflictError } from "../roomStoreErrors.js";
import { registerRoomStoreContract } from "./roomStoreContract.js";

describeWithRedis("RedisRoomStore", (redis) => {
  let clients: RedisClients;

  beforeAll(async () => {
    clients = await connectTestClients(redis.url);
  });

  afterAll(async () => {
    await clients.close();
  });

  let contractPrefix = "";
  registerRoomStoreContract("RedisRoomStore", {
    makeStore: () => {
      contractPrefix = redis.uniqueKeyPrefix();
      return makeRedisRoomStore(clients, { keyPrefix: contractPrefix });
    },
    isolatesSnapshots: true,
    writeRival: (room, change) =>
      writeRivalVersion({
        clients,
        keyPrefix: contractPrefix,
        room,
        storedVersion: room.version - 1,
        change,
      }),
  });

  describe("update with compare-and-set", () => {
    let keyPrefix: string;
    let store: RedisRoomStore;

    beforeEach(() => {
      keyPrefix = redis.uniqueKeyPrefix();
      store = makeRedisRoomStore(clients, { keyPrefix });
    });

    afterEach(async () => {
      await deleteKeysUnder(clients, keyPrefix);
    });

    // Called from a mutator, whose room already has the version its write would commit.
    function writeAsRival(room: Room, change: (rival: Room) => void): void {
      writeRivalVersion({ clients, keyPrefix, room, storedVersion: room.version - 1, change });
    }

    function increment(room: Room): void {
      room.hintsUsed += 1;
    }

    it("loses no update when 20 run at once", async () => {
      const { roomCode } = await store.create("collaboration");

      await Promise.all(Array.from({ length: 20 }, () => store.update(roomCode, increment)));

      expect(await storedHintsUsed(store, roomCode)).toBe(20);
      expect((await store.get(roomCode))?.version).toBe(20);
    });

    it("loses no update when 2 instances with their own clients write at once", async () => {
      const otherClients = await connectTestClients(redis.url);
      try {
        const other = makeRedisRoomStore(otherClients, { keyPrefix });
        const { roomCode } = await store.create("collaboration");

        await Promise.all(
          Array.from({ length: 20 }, (_, index) =>
            (index % 2 === 0 ? store : other).update(roomCode, increment),
          ),
        );

        expect(await storedHintsUsed(store, roomCode)).toBe(20);
      } finally {
        await otherClients.close();
      }
    });

    it("re-runs the mutator on a fresh room after a conflict and writes once", async () => {
      const { roomCode } = await store.create("collaboration");
      const seen: Room[] = [];

      const result = await store.update(roomCode, (room) => {
        seen.push(room);
        if (seen.length === 1) writeAsRival(room, (rival) => (rival.problemId = "rival-change"));
        increment(room);
        return seen.length;
      });

      expect(result).toBe(2);
      expect(seen[1]).not.toBe(seen[0]);
      expect(seen[1]?.problemId).toBe("rival-change");
      const stored = await store.get(roomCode);
      expect(stored).toMatchObject({ hintsUsed: 1, problemId: "rival-change", version: 2 });
    });

    it("rejects with a typed error when attempts run out, and writes nothing", async () => {
      const limited = makeRedisRoomStore(clients, { keyPrefix, maxUpdateAttempts: 3 });
      const { roomCode } = await limited.create("collaboration");
      let calls = 0;

      const update = limited.update(roomCode, (room) => {
        calls += 1;
        writeAsRival(room, (rival) => (rival.problemId = `rival-${calls}`));
        increment(room);
      });

      await expect(update).rejects.toBeInstanceOf(RoomUpdateConflictError);
      expect(calls).toBe(3);
      expect(await limited.get(roomCode)).toMatchObject({
        hintsUsed: 0,
        problemId: "rival-3",
        version: 3,
      });
    });

    it("stops retrying when its time budget runs out, before the attempts do", async () => {
      const budgeted = makeRedisRoomStore(clients, {
        keyPrefix,
        maxUpdateAttempts: 10_000,
        updateBudgetMs: 150,
      });
      const { roomCode } = await budgeted.create("collaboration");
      let calls = 0;
      const startedAt = performance.now();

      const update = budgeted.update(roomCode, (room) => {
        calls += 1;
        writeAsRival(room, (rival) => (rival.problemId = `rival-${calls}`));
      });

      await expect(update).rejects.toBeInstanceOf(RoomUpdateConflictError);
      expect(performance.now() - startedAt).toBeLessThan(150 + 2 * clients.commandTimeoutMs);
      expect(calls).toBeGreaterThan(1);
      expect(calls).toBeLessThan(10_000);
    });

    it("writes nothing when the mutator throws", async () => {
      const { roomCode } = await store.create("collaboration");
      const key = roomKey(keyPrefix, roomCode);
      const before = await clients.command.hGetAll(key);

      const update = store.update(roomCode, (room) => {
        increment(room);
        throw new Error("mutator failed");
      });

      await expect(update).rejects.toThrow("mutator failed");
      expect(await clients.command.hGetAll(key)).toEqual(before);
    });

    it("doesn't recreate a room destroyed while the update ran", async () => {
      const before = await store.count();
      const { roomCode } = await store.create("collaboration");
      const otherInstance = makeRedisRoomStore(clients, { keyPrefix });
      // Caches the destroy script, so its call below is sent before the update's write.
      await otherInstance.destroy("zzz-zzz");

      const result = await store.update(roomCode, (room) => {
        void otherInstance.destroy(roomCode);
        increment(room);
        return "written";
      });

      expect(result).toBeUndefined();
      expect(await clients.command.exists(roomKey(keyPrefix, roomCode))).toBe(0);
      expect(await store.count()).toBe(before);
    });

    it("returns undefined for a malformed code without calling Redis", async () => {
      let calls = 0;

      expect(await store.update("not a code", () => (calls += 1))).toBeUndefined();
      expect(await store.get("../room")).toBeUndefined();
      expect(calls).toBe(0);
    });

    it("finds a room by a code in another case or with spaces", async () => {
      const { roomCode } = await store.create("collaboration");

      expect((await store.get(` ${roomCode.toUpperCase()} `))?.roomCode).toBe(roomCode);
    });
  });
});
