import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectTestClients,
  deleteKeysUnder,
  indexKey,
  makeRedisRoomStore,
  roomKey,
  TEST_ROOM_TTL_MS,
  writeRivalVersion,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import { generateRoomCode } from "../../lib/roomCode.js";
import type { RedisRoomStore } from "../RedisRoomStore.js";
import { RoomUpdateConflictError } from "../roomStoreErrors.js";

describeWithRedis("RedisRoomStore destroyIf, touchMany and listCodes", (redis) => {
  let clients: RedisClients;
  let keyPrefix: string;
  let store: RedisRoomStore;

  beforeAll(async () => {
    clients = await connectTestClients(redis.url);
  });

  afterAll(async () => {
    await clients.close();
  });

  beforeEach(() => {
    keyPrefix = redis.uniqueKeyPrefix();
    store = makeRedisRoomStore(clients, { keyPrefix });
  });

  afterEach(async () => {
    await deleteKeysUnder(clients, keyPrefix);
  });

  async function collect(codes: AsyncIterable<string>): Promise<string[]> {
    const list: string[] = [];
    for await (const code of codes) list.push(code);
    return list.sort();
  }

  describe("destroyIf", () => {
    it("removes the room and its slot when the check passes", async () => {
      const { roomCode } = await store.create("collaboration");

      expect(await store.destroyIf(roomCode, (room) => room.users.length === 0)).toBe(true);
      expect(await store.get(roomCode)).toBeUndefined();
      expect(await store.count()).toBe(0);
    });

    it("keeps the room without writing when the check fails", async () => {
      const { roomCode } = await store.create("collaboration");

      expect(await store.destroyIf(roomCode, () => false)).toBe(false);
      expect((await store.get(roomCode))?.version).toBe(0);
      expect(await store.count()).toBe(1);
    });

    it("checks again on the new state when a write lands between check and delete", async () => {
      const { roomCode } = await store.create("collaboration");
      let checks = 0;

      const destroyed = await store.destroyIf(roomCode, (room) => {
        checks += 1;
        if (checks === 1) {
          writeRivalVersion({
            clients,
            keyPrefix,
            room,
            storedVersion: room.version,
            change: (rival) => rival.addUser("Alice", "peer", "socket-1"),
          });
        }
        return room.users.length === 0;
      });

      expect(destroyed).toBe(false);
      expect(checks).toBe(2);
      expect((await store.get(roomCode))?.users.map((user) => user.displayName)).toEqual(["Alice"]);
    });

    it("rejects with a typed error when attempts run out, and keeps the room", async () => {
      const limited = makeRedisRoomStore(clients, { keyPrefix, maxUpdateAttempts: 2 });
      const { roomCode } = await limited.create("collaboration");

      const destroyIf = limited.destroyIf(roomCode, (room) => {
        writeRivalVersion({
          clients,
          keyPrefix,
          room,
          storedVersion: room.version,
          change: () => undefined,
        });
        return true;
      });

      await expect(destroyIf).rejects.toBeInstanceOf(RoomUpdateConflictError);
      expect(await limited.get(roomCode)).toBeDefined();
    });
  });

  describe("touchMany", () => {
    it("refreshes every live room's TTL and index expiry, and reports the gone ones", async () => {
      let clock = Date.now();
      const timed = makeRedisRoomStore(clients, { keyPrefix, now: () => clock });
      const [first, second, destroyed] = await Promise.all(
        Array.from({ length: 3 }, () => timed.create("collaboration")),
      );
      await timed.destroy(destroyed.roomCode);
      const live = [first.roomCode, second.roomCode];
      for (const code of live) await clients.command.pExpire(roomKey(keyPrefix, code), 1_000);
      clock += 5_000;

      const touched = await timed.touchMany([
        first.roomCode,
        destroyed.roomCode,
        "not a code",
        second.roomCode.toUpperCase(),
      ]);

      expect(touched).toEqual([true, false, false, true]);
      for (const code of live) {
        expect(await clients.command.pTTL(roomKey(keyPrefix, code))).toBeGreaterThan(
          TEST_ROOM_TTL_MS - 5_000,
        );
        expect(await clients.command.zScore(indexKey(keyPrefix), code)).toBe(
          clock + TEST_ROOM_TTL_MS,
        );
      }
      expect(await timed.count()).toBe(2);
    });

    it("returns nothing for no codes", async () => {
      expect(await store.touchMany([])).toEqual([]);
    });
  });

  describe("listCodes", () => {
    it("lists every live room across pages", async () => {
      const rooms = await Promise.all(
        Array.from({ length: 5 }, () => store.create("collaboration")),
      );

      const codes = await collect(store.listCodes({ pageSize: 2 }));

      expect(codes).toEqual(rooms.map((room) => room.roomCode).sort());
    });

    it("follows the scan cursor through a large index", async () => {
      // Over 128 entries, so Redis stops answering ZSCAN in one page.
      const seeded = new Set<string>();
      while (seeded.size < 200) seeded.add(generateRoomCode(seeded));
      const expiresAt = Date.now() + TEST_ROOM_TTL_MS;
      await clients.command.zAdd(
        indexKey(keyPrefix),
        [...seeded].map((value) => ({ score: expiresAt, value })),
      );
      const sendCommand = vi.spyOn(clients.command, "sendCommand");

      try {
        expect(await collect(store.listCodes({ pageSize: 10 }))).toEqual([...seeded].sort());
        const scans = sendCommand.mock.calls.filter(([command]) => command[0] === "ZSCAN");
        expect(scans.length).toBeGreaterThan(1);
      } finally {
        sendCommand.mockRestore();
      }
    });

    it("skips destroyed rooms and index entries past their expiry", async () => {
      const [kept, destroyed] = await Promise.all([
        store.create("collaboration"),
        store.create("collaboration"),
      ]);
      await store.destroy(destroyed.roomCode);
      await clients.command.zAdd(indexKey(keyPrefix), { score: 1, value: "old-old" });

      expect(await collect(store.listCodes())).toEqual([kept.roomCode]);
    });

    it("lists nothing when there are no rooms", async () => {
      expect(await collect(store.listCodes())).toEqual([]);
    });
  });
});
