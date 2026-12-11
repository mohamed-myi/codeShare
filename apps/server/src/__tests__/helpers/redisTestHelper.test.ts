import { createClient } from "redis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertRedisReachable,
  describeWithRedis,
  nextEvent,
  type RedisProxy,
  resolveRedisTestMode,
  startRedisProxy,
  uniqueRedisKeyPrefix,
} from "./redisTestHelper.js";

describeWithRedis("startRedisProxy", (redis) => {
  let proxy: RedisProxy;
  let client: ReturnType<typeof createClient>;

  beforeEach(async () => {
    proxy = await startRedisProxy(redis.url);
    client = createClient({ url: proxy.url, socket: { reconnectStrategy: () => 50 } });
    client.on("error", () => undefined);
    await client.connect();
  });

  afterEach(async () => {
    proxy.resume();
    if (client.isOpen) client.destroy();
    await proxy.stop();
  });

  it("holds replies while paused and sends them on resume", async () => {
    const direct = createClient({ url: redis.url });
    await direct.connect();
    proxy.pause();
    let isAnswered = false;
    const reply = client.ping().then((value) => {
      isAnswered = true;
      return value;
    });

    await direct.ping();
    direct.destroy();
    expect(isAnswered).toBe(false);

    proxy.resume();
    await expect(reply).resolves.toBe("PONG");
  });

  it("accepts connections again after restore", async () => {
    const lost = nextEvent(client, "error");
    await proxy.stop();
    await lost;

    const ready = nextEvent(client, "ready");
    await proxy.restore();
    await ready;

    await expect(client.ping()).resolves.toBe("PONG");
  });
});

describe("resolveRedisTestMode", () => {
  it("skips Redis suites when TEST_REDIS_URL is unset", () => {
    expect(resolveRedisTestMode({})).toEqual({ kind: "skip" });
    expect(resolveRedisTestMode({ TEST_REDIS_URL: "  " })).toEqual({ kind: "skip" });
  });

  it("runs Redis suites when TEST_REDIS_URL is set", () => {
    expect(resolveRedisTestMode({ TEST_REDIS_URL: "redis://127.0.0.1:6379" })).toEqual({
      kind: "run",
      url: "redis://127.0.0.1:6379",
    });
  });

  it("fails instead of skipping when Redis tests are required but no URL is set", () => {
    expect(resolveRedisTestMode({ REQUIRE_REDIS_TESTS: "1" })).toEqual({
      kind: "fail",
      reason: "REQUIRE_REDIS_TESTS=1 but TEST_REDIS_URL is unset",
    });
  });

  it("rejects an unreachable Redis so required suites fail", async () => {
    await expect(assertRedisReachable("redis://127.0.0.1:1")).rejects.toThrow(
      "Test Redis from TEST_REDIS_URL is unreachable",
    );
  });

  it("creates a different key prefix for every call", () => {
    expect(uniqueRedisKeyPrefix()).not.toBe(uniqueRedisKeyPrefix());
    expect(uniqueRedisKeyPrefix()).toMatch(/^codeshare-test:[0-9a-f-]+:$/);
  });
});
