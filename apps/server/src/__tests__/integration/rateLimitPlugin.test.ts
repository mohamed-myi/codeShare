import { Writable } from "node:stream";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Config } from "../../config.js";
import { IpRateLimiter, type RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { MemoryReliabilityStore } from "../../lib/reliabilityStore.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { registerRequestLogging } from "../../plugins/requestLogging.js";
import { createTestConfig } from "../helpers/configHelper.js";

const PROXY_PEER = "169.254.8.1";

interface BuildOptions {
  config?: Partial<Config>;
  limiter?: RateLimitConsumer;
  logChunks?: string[];
}

async function buildApp(options: BuildOptions = {}): Promise<FastifyInstance> {
  const logger = createLogger(options.logChunks ? "info" : "silent", {
    environment: "test",
    stream: options.logChunks ? memoryStream(options.logChunks) : undefined,
    enablePretty: false,
    enableFileLogging: false,
  });
  const app = Fastify({ disableRequestLogging: true, loggerInstance: logger as FastifyBaseLogger });
  const config = createTestConfig(options.config);

  await registerRateLimit(app, { config, limiter: options.limiter });
  await registerRequestLogging(app, config);
  const limited = { config: { rateLimit: { max: 1, timeWindow: "1 minute" } } };
  app.get("/limited-a", limited, async () => ({ ok: true }));
  app.get("/limited-b", limited, async () => ({ ok: true }));
  await app.ready();
  apps.push(app);
  return app;
}

function memoryStream(chunks: string[]): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
}

function logEntries(chunks: string[]): Array<Record<string, unknown>> {
  return chunks
    .join("")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function getFrom(app: FastifyInstance, url: string, forwardedFor?: string) {
  return app.inject({
    method: "GET",
    url,
    remoteAddress: PROXY_PEER,
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
  });
}

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  apps.length = 0;
});

describe("HTTP rate limits behind a proxy", () => {
  it("gives each last-hop IP its own bucket and ignores a spoofed first entry", async () => {
    const app = await buildApp({ config: { TRUSTED_PROXY_HOPS: 1 } });

    const first = await getFrom(app, "/limited-a", "1.1.1.1, 203.0.113.10");
    const otherClient = await getFrom(app, "/limited-a", "1.1.1.1, 203.0.113.11");
    const spoofedRetry = await getFrom(app, "/limited-a", "9.9.9.9, 203.0.113.10");

    expect(first.statusCode).toBe(200);
    expect(otherClient.statusCode).toBe(200);
    expect(spoofedRetry.statusCode).toBe(429);
    expect(spoofedRetry.headers["retry-after"]).toBe("60");
  });

  it("limits IPv6 clients per /64 and logs the full address", async () => {
    const chunks: string[] = [];
    const app = await buildApp({ config: { TRUSTED_PROXY_HOPS: 1 }, logChunks: chunks });

    const first = await getFrom(app, "/limited-a", "2001:db8:1:2::a");
    const sameNetwork = await getFrom(app, "/limited-a", "2001:db8:1:2::b");
    const otherNetwork = await getFrom(app, "/limited-a", "2001:db8:1:3::a");

    expect(first.statusCode).toBe(200);
    expect(sameNetwork.statusCode).toBe(429);
    expect(otherNetwork.statusCode).toBe(200);
    const completed = logEntries(chunks).filter(
      (entry) => entry.event === "http_request_completed",
    );
    expect(completed.map((entry) => entry.client_ip)).toEqual([
      "2001:db8:1:2::a",
      "2001:db8:1:2::b",
      "2001:db8:1:3::a",
    ]);
  });

  it("reads from the right after a trusted proxy IP when hops is 0", async () => {
    const app = await buildApp({ config: { TRUSTED_PROXY_IPS: [PROXY_PEER] } });

    const first = await getFrom(app, "/limited-a", "9.9.9.9, 203.0.113.10");
    const spoofedRetry = await getFrom(app, "/limited-a", "8.8.8.8, 203.0.113.10");
    const otherClient = await getFrom(app, "/limited-a", "9.9.9.9, 203.0.113.11");

    expect(first.statusCode).toBe(200);
    expect(spoofedRetry.statusCode).toBe(429);
    expect(otherClient.statusCode).toBe(200);
  });

  it("uses the peer address when no proxy is configured", async () => {
    const app = await buildApp();

    const first = await getFrom(app, "/limited-a", "203.0.113.10");
    const second = await getFrom(app, "/limited-a", "203.0.113.11");

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
  });

  it("keeps a separate counter for each route", async () => {
    const app = await buildApp({ config: { TRUSTED_PROXY_HOPS: 1 } });

    const routeA = await getFrom(app, "/limited-a", "203.0.113.10");
    const routeARepeat = await getFrom(app, "/limited-a", "203.0.113.10");
    const routeB = await getFrom(app, "/limited-b", "203.0.113.10");

    expect(routeA.statusCode).toBe(200);
    expect(routeARepeat.statusCode).toBe(429);
    expect(routeB.statusCode).toBe(200);
  });

  it("shares counters between instances that use the same reliability store", async () => {
    const store = new MemoryReliabilityStore();
    const instanceOne = await buildApp({
      config: { TRUSTED_PROXY_HOPS: 1 },
      limiter: new IpRateLimiter(store),
    });
    const instanceTwo = await buildApp({
      config: { TRUSTED_PROXY_HOPS: 1 },
      limiter: new IpRateLimiter(store),
    });

    const first = await getFrom(instanceOne, "/limited-a", "203.0.113.10");
    const second = await getFrom(instanceTwo, "/limited-a", "203.0.113.10");

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(429);
  });

  it("logs the derived client IP on request and rate limit logs", async () => {
    const chunks: string[] = [];
    const app = await buildApp({ config: { TRUSTED_PROXY_HOPS: 1 }, logChunks: chunks });

    await getFrom(app, "/limited-a", "9.9.9.9, 203.0.113.10");
    await getFrom(app, "/limited-a", "9.9.9.9, 203.0.113.10");

    const entries = logEntries(chunks);
    const rateLimited = entries.find((entry) => entry.event === "rate_limit_exceeded");
    const completed = entries.filter((entry) => entry.event === "http_request_completed");
    expect(rateLimited?.client_ip).toBe("203.0.113.10");
    expect(completed.map((entry) => entry.client_ip)).toEqual(["203.0.113.10", "203.0.113.10"]);
  });
});
