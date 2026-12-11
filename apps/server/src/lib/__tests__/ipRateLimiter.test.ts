import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, IpRateLimiter, type RateLimitConsumer } from "../ipRateLimiter.js";

describe("IpRateLimiter", () => {
  let limiter: IpRateLimiter;

  beforeEach(() => {
    limiter = new IpRateLimiter();
  });

  describe("consume", () => {
    it("allows the first request in a window", async () => {
      const result = await limiter.consume("create", "192.168.1.1", 5, 60_000, 1000);
      expect(result.allowed).toBe(true);
      expect(result.retryAfterSeconds).toBe(0);
    });

    it("allows requests up to the limit", async () => {
      for (let i = 0; i < 5; i++) {
        await expect(
          limiter.consume("create", "192.168.1.1", 5, 60_000, 1000),
        ).resolves.toMatchObject({ allowed: true });
      }
    });

    it("rejects requests exceeding the limit", async () => {
      for (let i = 0; i < 5; i++) {
        await limiter.consume("create", "192.168.1.1", 5, 60_000, 1000);
      }
      const result = await limiter.consume("create", "192.168.1.1", 5, 60_000, 1000);
      expect(result.allowed).toBe(false);
      expect(result.retryAfterSeconds).toBeGreaterThan(0);
    });

    it("returns retryAfterSeconds with minimum of 1", async () => {
      for (let i = 0; i < 3; i++) {
        await limiter.consume("create", "192.168.1.1", 3, 60_000, 1000);
      }
      const result = await limiter.consume("create", "192.168.1.1", 3, 60_000, 60_500);
      expect(result.allowed).toBe(false);
      expect(result.retryAfterSeconds).toBe(1);
    });

    it("resets counter after window expires", async () => {
      for (let i = 0; i < 5; i++) {
        await limiter.consume("create", "192.168.1.1", 5, 60_000, 1000);
      }
      const result = await limiter.consume("create", "192.168.1.1", 5, 60_000, 61_001);
      expect(result.allowed).toBe(true);
    });

    it("treats different buckets independently", async () => {
      for (let i = 0; i < 3; i++) {
        await limiter.consume("create", "192.168.1.1", 3, 60_000, 1000);
      }
      await expect(limiter.consume("join", "192.168.1.1", 3, 60_000, 1000)).resolves.toMatchObject({
        allowed: true,
      });
    });

    it("treats different keys within same bucket independently", async () => {
      for (let i = 0; i < 3; i++) {
        await limiter.consume("create", "192.168.1.1", 3, 60_000, 1000);
      }
      await expect(limiter.consume("create", "10.0.0.1", 3, 60_000, 1000)).resolves.toMatchObject({
        allowed: true,
      });
    });

    it("calculates retryAfterSeconds based on remaining window time", async () => {
      for (let i = 0; i < 3; i++) {
        await limiter.consume("create", "192.168.1.1", 3, 60_000, 1000);
      }
      const result = await limiter.consume("create", "192.168.1.1", 3, 60_000, 31_000);
      expect(result.allowed).toBe(false);
      expect(result.retryAfterSeconds).toBe(30);
    });
  });

  describe("clear", () => {
    it("resets all buckets allowing new requests", async () => {
      for (let i = 0; i < 5; i++) {
        await limiter.consume("create", "192.168.1.1", 5, 60_000, 1000);
      }
      await limiter.clear();
      await expect(
        limiter.consume("create", "192.168.1.1", 5, 60_000, 1000),
      ).resolves.toMatchObject({
        allowed: true,
      });
    });
  });

  describe("IPv6 keys", () => {
    it("shares one bucket between 2 addresses in the same /64", async () => {
      await limiter.consume("ws-connect", "2001:db8:1:2::a", 1, 60_000, 1000);

      await expect(
        limiter.consume("ws-connect", "2001:db8:1:2::b", 1, 60_000, 1000),
      ).resolves.toMatchObject({ allowed: false });
    });

    it("keeps separate buckets for addresses in different /64s", async () => {
      await limiter.consume("ws-connect", "2001:db8:1:2::a", 1, 60_000, 1000);

      await expect(
        limiter.consume("ws-connect", "2001:db8:1:3::a", 1, 60_000, 1000),
      ).resolves.toMatchObject({ allowed: true });
    });

    it("keeps separate buckets for different IPv4 addresses", async () => {
      await limiter.consume("ws-connect", "203.0.113.1", 1, 60_000, 1000);

      await expect(
        limiter.consume("ws-connect", "203.0.113.2", 1, 60_000, 1000),
      ).resolves.toMatchObject({ allowed: true });
    });
  });
});

describe("checkRateLimit", () => {
  const request = { bucket: "join-attempt", key: "203.0.113.1", limit: 5, windowMs: 60_000 };

  it("returns the limiter result when the store works", async () => {
    const logger = { error: vi.fn() };

    const result = await checkRateLimit({ ...request, limiter: new IpRateLimiter(), logger });

    expect(result).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("redis unavailable"))],
    [
      "throws",
      () => {
        throw new Error("redis unavailable");
      },
    ],
  ])("returns null and logs when the limiter %s", async (_label, consume) => {
    const limiter: RateLimitConsumer = { consume };
    const logger = { error: vi.fn() };

    const result = await checkRateLimit({
      ...request,
      limiter,
      logger,
      logContext: { socket_id: "socket-1" },
    });

    expect(result).toBeNull();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "rate_limit_check_failed",
        bucket: "join-attempt",
        socket_id: "socket-1",
      }),
      expect.any(String),
    );
  });
});
