import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { IpRateLimiter, type RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { createTestConfig } from "../helpers/configHelper.js";

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  apps.length = 0;
});

/** A limiter that refuses every request with the given remaining time. */
function refusingLimiter(retryAfterSeconds: number): RateLimitConsumer {
  return { consume: () => ({ allowed: false, retryAfterSeconds }) };
}

async function buildApp(
  limiter: RateLimitConsumer,
  rateLimit: { max: number; timeWindow: string | number } = { max: 1, timeWindow: "1 minute" },
): Promise<FastifyInstance> {
  const logger = createLogger("silent");
  const app = Fastify({ disableRequestLogging: true, loggerInstance: logger as FastifyBaseLogger });
  await registerRateLimit(app, { config: createTestConfig(), limiter });
  app.get("/limited", { config: { rateLimit } }, async () => ({ ok: true }));
  await app.ready();
  apps.push(app);
  return app;
}

function bodyOf(response: { body: string }): Record<string, unknown> {
  return JSON.parse(response.body) as Record<string, unknown>;
}

describe("HTTP 429 body", () => {
  it.each([
    [948, "Too many attempts. Try again in 16 minutes."],
    [61, "Too many attempts. Try again in 2 minutes."],
    [60, "Too many attempts. Try again in 1 minute."],
    [1, "Too many attempts. Try again in 1 minute."],
    [3600, "Too many attempts. Try again in 60 minutes."],
  ])("reads the remaining %i s as whole minutes in error and message", async (seconds, text) => {
    const app = await buildApp(refusingLimiter(seconds));

    const response = await app.inject({ method: "GET", url: "/limited" });

    expect(response.statusCode).toBe(429);
    const body = bodyOf(response);
    expect(body.error).toBe(text);
    expect(body.message).toBe(text);
  });

  it("never says Too Many Requests, minutes seconds or a count of seconds", async () => {
    for (const seconds of [1, 17, 59, 61, 948, 3599, 3600]) {
      const app = await buildApp(refusingLimiter(seconds));

      const response = await app.inject({ method: "GET", url: "/limited" });

      expect(response.statusCode).toBe(429);
      expect(response.body).not.toContain("Too Many Requests");
      expect(response.body).not.toMatch(/minutes seconds/);
      expect(response.body).not.toMatch(/\d+\s*(s|sec|secs|seconds?)\b/);
    }
  });

  it("builds the text from the time left in a real 1-hour window", async () => {
    const app = await buildApp(new IpRateLimiter(), { max: 1, timeWindow: "1 hour" });

    const first = await app.inject({ method: "GET", url: "/limited" });
    const second = await app.inject({ method: "GET", url: "/limited" });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
    const body = bodyOf(second);
    expect(body.error).toBe("Too many attempts. Try again in 60 minutes.");
    expect(body.message).toBe("Too many attempts. Try again in 60 minutes.");
  });

  it("builds the text from the time left in a real 948-second window", async () => {
    const app = await buildApp(new IpRateLimiter(), { max: 1, timeWindow: 948_000 });

    await app.inject({ method: "GET", url: "/limited" });
    const second = await app.inject({ method: "GET", url: "/limited" });

    expect(second.statusCode).toBe(429);
    expect(bodyOf(second).error).toBe("Too many attempts. Try again in 16 minutes.");
  });
});
