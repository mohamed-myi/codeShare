import { afterEach, beforeEach, expect, it } from "vitest";
import {
  describeWithRedis,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import { createLogger } from "../logger.js";
import { connectRedisClients, type RedisClients } from "../redis/clients.js";
import { RedisDeadlineError } from "../redis/deadline.js";
import { createReliabilityStore, type ReliabilityStore } from "../reliabilityStore.js";

const logger = createLogger("silent");
const FAIL_FAST_MS = 1_000;

function connect(url: string): Promise<RedisClients> {
  return connectRedisClients({ url, connectTimeoutMs: 500, commandTimeoutMs: 500, logger });
}

describeWithRedis("RedisReliabilityStore", (redis) => {
  let clients: RedisClients;
  let keyPrefix: string;
  let store: ReliabilityStore;

  beforeEach(async () => {
    clients = await connect(redis.url);
    keyPrefix = redis.uniqueKeyPrefix();
    store = createReliabilityStore({
      kind: "redis",
      client: clients.command,
      keyPrefix,
      commandTimeoutMs: clients.commandTimeoutMs,
    });
  });

  afterEach(async () => {
    await store.clear();
    await store.close();
    await clients.close();
  });

  async function keysUnder(prefix: string): Promise<string[]> {
    const keys = await clients.command.keys(`${prefix}*`);
    return keys.map(String).sort();
  }

  it("shares runner access across clients until another response or a clear", async () => {
    const peer = await connect(redis.url);
    const other = createReliabilityStore({
      kind: "redis",
      client: peer.command,
      keyPrefix,
      commandTimeoutMs: peer.commandTimeoutMs,
    });
    try {
      const key = `${keyPrefix}runner:access`;
      for (const value of ["{", "{}", '{"status":"rejected","changedAt":"today"}']) {
        await clients.command.set(key, value);
        expect(await other.getRunnerAccess()).toBeNull();
      }
      await store.recordRunnerAccess("rejected", 0);
      expect(await peer.command.ttl(key)).toBe(-1);
      expect(await other.getRunnerAccess()).toEqual({
        status: "rejected",
        changedAt: new Date(0).toISOString(),
      });
      await other.recordRunnerAccess("accepting");
      expect((await store.getRunnerAccess())?.status).toBe("accepting");
      await store.clear();
      expect(await other.getRunnerAccess()).toBeNull();
    } finally {
      await peer.close();
    }
  });

  it("enforces fixed-window limits under the key prefix", async () => {
    const options = { bucket: "ws-connect", key: "192.0.2.10", limit: 2, windowMs: 60_000 };

    await expect(store.consumeFixedWindow(options)).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    await store.consumeFixedWindow(options);
    const rejected = await store.consumeFixedWindow(options);

    expect(rejected.allowed).toBe(false);
    expect(rejected.retryAfterSeconds).toBeGreaterThan(0);
    const keys = await keysUnder(keyPrefix);
    expect(keys).toHaveLength(1);
    expect(keys[0]?.startsWith(`${keyPrefix}fixed:ws-connect:192.0.2.10:`)).toBe(true);
  });

  it("reserves daily quotas and reports usage", async () => {
    const now = Date.UTC(2026, 0, 15, 12);

    const first = await store.reserveDailyQuota({ resource: "judge0", limit: 1, now });
    const usage = await store.getUsageSnapshot(now);
    const second = await store.reserveDailyQuota({ resource: "judge0", limit: 1, now });

    expect(first).toMatchObject({ allowed: true, used: 1, limit: 1 });
    expect(usage).toEqual({ judge0: 1, imports: 0, llm: 0 });
    expect(second).toMatchObject({ allowed: false, used: 1, limit: 1 });
    expect(await keysUnder(keyPrefix)).toEqual([`${keyPrefix}daily:judge0:2026-01-15`]);
  });

  it("only clears its own counters", async () => {
    const otherKey = `${keyPrefix}room:abc-xyz`;
    await clients.command.set(otherKey, "kept");
    await store.consumeFixedWindow({ bucket: "join", key: "a", limit: 5, windowMs: 60_000 });
    await store.reserveDailyQuota({ resource: "llm", limit: 5 });

    await store.clear();

    expect(await keysUnder(keyPrefix)).toEqual([otherKey]);
    await clients.command.del(otherKey);
  });

  it("reports health and leaves the shared client open on close", async () => {
    await expect(store.health()).resolves.toEqual({ available: true, kind: "redis" });

    await store.close();

    expect(clients.command.isOpen).toBe(true);
  });
});

describeWithRedis("RedisReliabilityStore during an outage", (redis) => {
  let proxy: RedisProxy;
  let clients: RedisClients;
  let store: ReliabilityStore;
  let unhandled: ProcessFailureTracker;

  beforeEach(async () => {
    unhandled = trackProcessFailures();
    proxy = await startRedisProxy(redis.url);
    clients = await connect(proxy.url);
    store = createReliabilityStore({
      kind: "redis",
      client: clients.command,
      keyPrefix: redis.uniqueKeyPrefix(),
      commandTimeoutMs: clients.commandTimeoutMs,
    });
    const lostConnection = new Promise<void>((resolve) => {
      clients.command.once("error", () => resolve());
    });
    await proxy.stop();
    await lostConnection;
  });

  afterEach(async () => {
    await clients.close();
    unhandled.dispose();
  });

  it("rejects limit and quota calls quickly instead of hanging", async () => {
    const started = Date.now();

    await expect(
      store.consumeFixedWindow({ bucket: "join", key: "a", limit: 5, windowMs: 60_000 }),
    ).rejects.toThrow();
    await expect(store.reserveDailyQuota({ resource: "judge0", limit: 5 })).rejects.toThrow();
    await expect(store.getUsageSnapshot()).rejects.toThrow();

    expect(Date.now() - started).toBeLessThan(FAIL_FAST_MS);
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });

  it("reports itself unavailable", async () => {
    const health = await store.health();

    expect(health).toMatchObject({ available: false, kind: "redis" });
  });
});

describeWithRedis("RedisReliabilityStore when Redis stops answering", (redis) => {
  const DEADLINE_MS = 300;
  let proxy: RedisProxy;
  let clients: RedisClients;
  let store: ReliabilityStore;
  let unhandled: ProcessFailureTracker;

  beforeEach(async () => {
    unhandled = trackProcessFailures();
    proxy = await startRedisProxy(redis.url);
    clients = await connectRedisClients({
      url: proxy.url,
      connectTimeoutMs: 500,
      commandTimeoutMs: DEADLINE_MS,
      logger,
    });
    store = createReliabilityStore({
      kind: "redis",
      client: clients.command,
      keyPrefix: redis.uniqueKeyPrefix(),
      commandTimeoutMs: clients.commandTimeoutMs,
    });
    proxy.pause();
  });

  afterEach(async () => {
    proxy.resume();
    await store.clear();
    await clients.close();
    await proxy.stop();
    unhandled.dispose();
  });

  it("frees limit and quota callers at the deadline", async () => {
    const started = Date.now();

    const results = await Promise.allSettled([
      store.consumeFixedWindow({ bucket: "join", key: "a", limit: 5, windowMs: 60_000 }),
      store.reserveDailyQuota({ resource: "judge0", limit: 5 }),
      store.getRunnerAccess(),
      store.recordRunnerAccess("accepting"),
      store.getUsageSnapshot(),
    ]);

    expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 500);
    for (const result of results) {
      expect(result).toMatchObject({ status: "rejected", reason: expect.any(RedisDeadlineError) });
    }
    await unhandled.settle();
    expect(unhandled.failures).toEqual([]);
  });

  it("reports itself unavailable when PING gets no reply, and recovers", async () => {
    const started = Date.now();

    await expect(store.health()).resolves.toEqual({
      available: false,
      kind: "redis",
      error: `Redis PING got no reply within ${DEADLINE_MS}ms`,
    });
    expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 500);

    proxy.resume();
    await expect(store.health()).resolves.toEqual({ available: true, kind: "redis" });
  });
});
