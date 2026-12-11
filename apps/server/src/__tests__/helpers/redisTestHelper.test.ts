import { describe, expect, it } from "vitest";
import {
  assertRedisReachable,
  resolveRedisTestMode,
  uniqueRedisKeyPrefix,
} from "./redisTestHelper.js";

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
