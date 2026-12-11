import { afterEach, beforeEach, expect, it } from "vitest";
import {
  connectTestClients,
  deleteKeysUnder,
  makeRedisRoomStore,
} from "../../__tests__/helpers/redisRoomStoreFixtures.js";
import {
  describeWithRedis,
  nextEvent,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import type { RedisClients } from "../../lib/redis/clients.js";
import { RedisDeadlineError } from "../../lib/redis/deadline.js";
import type { RedisRoomStore } from "../RedisRoomStore.js";
import { RoomStoreUnavailableError } from "../roomStoreErrors.js";

const DEADLINE_MS = 300;
const FAIL_FAST_MS = 1_000;

describeWithRedis("RedisRoomStore when Redis fails", (redis) => {
  let proxy: RedisProxy;
  let clients: RedisClients;
  let inspector: RedisClients;
  let store: RedisRoomStore;
  let keyPrefix: string;
  let roomCode: string;
  let unhandled: ProcessFailureTracker;

  beforeEach(async () => {
    unhandled = trackProcessFailures();
    keyPrefix = redis.uniqueKeyPrefix();
    proxy = await startRedisProxy(redis.url);
    clients = await connectTestClients(proxy.url, { commandTimeoutMs: DEADLINE_MS });
    inspector = await connectTestClients(redis.url);
    store = makeRedisRoomStore(clients, { keyPrefix });
    ({ roomCode } = await store.create("collaboration"));
    // Caches every script this suite runs, so a held reply is never a NOSCRIPT error.
    await store.update(roomCode, () => undefined);
    await store.touch(roomCode);
    await store.destroy("zzz-zzz");
  });

  afterEach(async () => {
    proxy.resume();
    await clients.close();
    // A create that timed out can still land after resume.
    await deleteKeysUnder(inspector, keyPrefix);
    await inspector.close();
    await proxy.stop();
    unhandled.dispose();
  });

  function everyMethod(): Array<Promise<unknown>> {
    return [
      store.get(roomCode),
      store.update(roomCode, (room) => {
        room.hintsUsed += 1;
      }),
      store.create("collaboration"),
      store.destroy("zzz-zzz"),
      store.count(),
      store.touch(roomCode),
      // 5 calls in series would pass the deadline 5 times.
      store.touchMany(Array.from({ length: 5 }, () => roomCode)),
    ];
  }

  async function expectNoUnhandledFailures(): Promise<void> {
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  }

  it("rejects every method quickly while Redis is down, then works after it returns", async () => {
    const lost = nextEvent(clients.command, "error");
    await proxy.stop();
    await lost;
    const started = Date.now();

    const results = await Promise.allSettled(everyMethod());

    expect(Date.now() - started).toBeLessThan(FAIL_FAST_MS);
    for (const result of results) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: expect.any(RoomStoreUnavailableError),
      });
    }
    const ready = nextEvent(clients.command, "ready");
    await proxy.restore();
    await ready;
    expect((await store.get(roomCode))?.roomCode).toBe(roomCode);
    await expectNoUnhandledFailures();
  });

  it("rejects every method at the deadline when Redis stops answering, then recovers", async () => {
    proxy.pause();
    const started = Date.now();

    const results = await Promise.allSettled(everyMethod());

    expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 500);
    for (const result of results) {
      expect(result).toMatchObject({ status: "rejected" });
      const reason = (result as PromiseRejectedResult).reason as Error;
      expect(reason).toBeInstanceOf(RoomStoreUnavailableError);
      expect(reason.cause).toBeInstanceOf(RedisDeadlineError);
    }
    proxy.resume();
    await expect(store.update(roomCode, () => "ok")).resolves.toBe("ok");
    await expectNoUnhandledFailures();
  });

  it("applies a timed-out update at most once when its write lands late", async () => {
    let calls = 0;

    const update = store.update(roomCode, (room) => {
      calls += 1;
      room.hintsUsed += 1;
      // The read is done; hold the reply to the write that follows.
      proxy.pause();
    });

    await expect(update).rejects.toBeInstanceOf(RoomStoreUnavailableError);
    proxy.resume();
    const after = await store.get(roomCode);
    expect(calls).toBe(1);
    expect(after).toMatchObject({ hintsUsed: 1, version: 2 });

    // A caller that retries sees the landed write and applies its change on top of it.
    await store.update(roomCode, (room) => {
      room.hintsUsed += 1;
    });
    expect(await store.get(roomCode)).toMatchObject({ hintsUsed: 2, version: 3 });
    await expectNoUnhandledFailures();
  });

  it("counts a timed-out create once when it lands late", async () => {
    proxy.pause();

    await expect(store.create("interview")).rejects.toBeInstanceOf(RoomStoreUnavailableError);
    proxy.resume();

    expect(await store.count()).toBe(2);
    await expectNoUnhandledFailures();
  });
});
