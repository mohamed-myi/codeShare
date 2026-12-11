import { Writable } from "node:stream";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { createMetricsSampler } from "../../lib/metrics/sampler.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { accessRoutes } from "../../routes/access.js";
import { healthRoutes } from "../../routes/health.js";
import { roomRoutes } from "../../routes/rooms.js";
import { statusRoutes } from "../../routes/status.js";
import { createTestConfig } from "../helpers/configHelper.js";

const mockPool = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock("@codeshare/db", () => ({
  pool: mockPool,
}));

const METRICS_TOKEN = "metrics-token-0123456789abcdefghijklmnop";

const failingLimiter: RateLimitConsumer = {
  consume: () => Promise.reject(new Error("redis unavailable")),
};

let app: FastifyInstance;
let logChunks: string[];

async function buildApp(): Promise<FastifyInstance> {
  logChunks = [];
  const logger = createLogger("info", {
    environment: "test",
    stream: new Writable({
      write(chunk, _encoding, callback) {
        logChunks.push(String(chunk));
        callback();
      },
    }),
    enablePretty: false,
    enableFileLogging: false,
  });
  const instance = Fastify({
    disableRequestLogging: true,
    loggerInstance: logger as FastifyBaseLogger,
  });
  const config = createTestConfig();

  await registerRateLimit(instance, { config, limiter: failingLimiter });
  await instance.register(statusRoutes, {
    deps: {
      sampler: createMetricsSampler({ registry: metricsRegistry, intervalMs: 60_000 }),
      loadHistory: async () => [],
      historyRefreshMs: 60_000,
      version: "test",
      startedAt: new Date(),
      getDependencyStates: () => [],
      rateLimitPerMinute: config.RATE_LIMIT_STATUS,
      metricsAuthToken: METRICS_TOKEN,
    },
  });
  await instance.register(accessRoutes, { prefix: "/api", config });
  await instance.register(roomRoutes, { prefix: "/api", config, roomStore: new MemoryRoomStore() });
  await instance.register(healthRoutes, { deps: {} });
  await instance.ready();
  return instance;
}

function logEvents(): string[] {
  return logChunks
    .join("")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { event?: string }).event ?? "");
}

describe("HTTP rate limits when the limiter store fails", () => {
  beforeEach(async () => {
    mockPool.query.mockResolvedValue({ rows: [{ "?column?": 1 }] });
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
    mockPool.query.mockReset();
  });

  it.each([
    ["/api/status", {}],
    ["/metrics", { authorization: `Bearer ${METRICS_TOKEN}` }],
  ])("serves %s without a limit and logs a warning", async (url, headers) => {
    const response = await app.inject({ method: "GET", url, headers });

    expect(response.statusCode).toBe(200);
    expect(logEvents()).toContain("rate_limit_store_failed_open");
    expect(logEvents()).not.toContain("rate_limit_store_failed_closed");
  });

  it("still requires the /metrics token when the limit fails open", async () => {
    const missing = await app.inject({ method: "GET", url: "/metrics" });
    const wrong = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${METRICS_TOKEN.slice(0, -1)}X` },
    });

    expect(missing.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(wrong.body).not.toContain("# TYPE");
    expect(logEvents()).toContain("rate_limit_store_failed_open");
  });

  it.each([
    ["POST", "/api/rooms", { mode: "collaboration" }],
    ["GET", "/api/rooms/abc-def", undefined],
    ["POST", "/api/access/login", { code: "demo-code" }],
  ] as const)("fails closed for %s %s", async (method, url, payload) => {
    const response = await app.inject({ method, url, payload });

    expect(response.statusCode).toBe(500);
    expect(logEvents()).toContain("rate_limit_store_failed_closed");
    expect(logEvents()).not.toContain("rate_limit_store_failed_open");
  });

  it.each([
    "/api/live",
    "/api/ready",
    "/api/health",
  ])("leaves the %s probe unaffected", async (url) => {
    const response = await app.inject({ method: "GET", url });

    expect(response.statusCode).toBe(200);
  });
});
