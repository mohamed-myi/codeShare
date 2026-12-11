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
    store = createReliabilityStore({ kind: "redis", client: clients.command, keyPrefix });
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

  it("clears only its own counters", async () => {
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
