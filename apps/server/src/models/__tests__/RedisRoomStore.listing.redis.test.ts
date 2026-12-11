import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  connectTestClients,
  deleteKeysUnder,
  indexKey,
  makeRedisRoomStore,
  writeRivalVersion,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import type { RedisRoomStore } from "../RedisRoomStore.js";
import { RoomUpdateConflictError } from "../roomStoreErrors.js";

describeWithRedis("RedisRoomStore destroyIf and listCodes", (redis) => {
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
        writeRivalVersion({ clients, keyPrefix, room, change: () => undefined });
        return true;
      });

      await expect(destroyIf).rejects.toBeInstanceOf(RoomUpdateConflictError);
      expect(await limited.get(roomCode)).toBeDefined();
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
