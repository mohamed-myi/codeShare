import type { StatusHistoryBucket, StatusResponse } from "@codeshare/shared";
import { statusResponseSchema } from "@codeshare/shared";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appMetrics, registerProcessGauges } from "../../lib/metrics/appMetrics.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { createMetricsSampler, type MetricsSampler } from "../../lib/metrics/sampler.js";
import { MemoryReliabilityStore } from "../../lib/reliabilityStore.js";
import { runnerDependency } from "../../lib/runnerAccess.js";
import { type StatusRouteDeps, statusRoutes } from "../../routes/status.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const samplerBucket: StatusHistoryBucket = {
  bucketTs: "2026-07-17T11:59:00.000Z",
  activeRooms: 2,
  socketConnections: 3,
  executionsCompleted: 1,
  executionLatencyP50: 700,
  executionLatencyP95: 900,
  heapUsedMB: 50,
  eventLoopLagMs: 1,
};

const storedBucket: StatusHistoryBucket = {
  ...samplerBucket,
  activeRooms: 6,
  socketConnections: 9,
};

describe("status routes", () => {
  let app: FastifyInstance;
  let sampler: MetricsSampler;
  let disposeGauges: () => void;

  function buildApp(overrides?: Partial<StatusRouteDeps>): FastifyInstance {
    const instance = Fastify();
    const deps: StatusRouteDeps = {
      sampler,
      loadHistory: async () => [],
      historyRefreshMs: 60_000,
      version: "test-sha",
      startedAt: new Date("2026-07-17T00:00:00.000Z"),
      getRunsToday: async () => 7,
      getDependencyStates: () => [
        { name: "judge0", circuitState: "closed", available: true },
        { name: "openai", circuitState: "open", available: false },
      ],
      ...overrides,
    };
    instance.register(statusRoutes, { deps });
    return instance;
  }

  beforeEach(() => {
    metricsRegistry.reset();
    disposeGauges = registerProcessGauges({
      getActiveRooms: () => 4,
      getSocketConnections: () => 6,
      getYjsConnections: () => 5,
    });
    appMetrics.executionsCompleted.inc(3);
    appMetrics.executionLatencyMs.record(800);
    sampler = createMetricsSampler({ registry: metricsRegistry, intervalMs: 60_000 });
    app = buildApp();
  });

  afterEach(async () => {
    sampler.stop();
    disposeGauges();
    metricsRegistry.reset();
    await app.close();
  });

  it("GET /api/status returns a schema-valid response with live gauges", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });

    expect(res.statusCode).toBe(200);
    const body = res.json<StatusResponse>();
    const parsed = statusResponseSchema.safeParse(body);
    expect(parsed.success).toBe(true);

    expect(body.version).toBe("test-sha");
    expect(body.current.activeRooms).toBe(4);
    expect(body.current.socketConnections).toBe(6);
    expect(body.current.executionsToday).toBe(7);
    expect(body.current.executionLatency?.count).toBe(1);
    expect(body.dependencies).toHaveLength(2);
    expect(body.status).toBe("degraded");
    expect(body.uptimeSeconds).toBeGreaterThan(0);
  });

  it("reports degradation while an available service is recovering", async () => {
    await app.close();
    app = buildApp({
      getDependencyStates: async () => [
        { name: "groq", circuitState: "half_open", available: true },
      ],
    });
    const res = await app.inject("/api/status");
    expect(res.json().status).toBe("degraded");
  });

  it("reports rejected access and recovery separately from the local breaker", async () => {
    const store = new MemoryReliabilityStore();
    await app.close();
    app = buildApp({
      getDependencyStates: async () => [await runnerDependency("closed", store, app.log)],
    });
    await store.recordRunnerAccess("rejected");
    const first = await app.inject("/api/status");
    expect(first.json()).toMatchObject({
      status: "degraded",
      dependencies: [{ name: "judge0", circuitState: "closed", available: false }],
    });
    await store.recordRunnerAccess("accepting");
    expect((await app.inject("/api/status")).json().status).toBe("ok");
  });

  it("falls back to the local breaker and zero runs when the state store is down", async () => {
    const store = new MemoryReliabilityStore();
    vi.spyOn(store, "getRunnerAccess").mockRejectedValue(new Error("offline"));
    await app.close();
    app = buildApp({
      getDependencyStates: async () => [await runnerDependency("closed", store, app.log)],
      getRunsToday: async () => {
        throw new Error("offline");
      },
    });
    const warn = vi.spyOn(app.log, "warn");
    const res = await app.inject("/api/status");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      current: { executionsToday: 0 },
      dependencies: [{ available: true, circuitState: "closed", name: "judge0" }],
    });
    for (const event of ["status_runner_access_failed", "status_runs_today_failed"]) {
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event }));
    }
    warn.mockRestore();
  });

  it("reports ok when all dependencies are available", async () => {
    await app.close();
    app = buildApp({
      getDependencyStates: () => [{ name: "judge0", circuitState: "closed", available: true }],
    });

    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.json<StatusResponse>().status).toBe("ok");
  });

  it("serves the last 24 hours of stored history combined across instances", async () => {
    const combinedBucket: StatusHistoryBucket = {
      ...samplerBucket,
      activeRooms: 5,
      socketConnections: 8,
      executionsCompleted: 3,
    };
    const loadHistory = vi.fn().mockResolvedValue([combinedBucket]);
    sampler.seedHistory([samplerBucket]);
    await app.close();
    app = buildApp({ loadHistory });

    const res = await app.inject({ method: "GET", url: "/api/status" });

    expect(res.json<StatusResponse>().history).toEqual([combinedBucket]);
    const since: Date = loadHistory.mock.calls[0]?.[0];
    expect(Math.abs(Date.now() - DAY_MS - since.getTime())).toBeLessThan(5_000);
  });

  it("falls back to sampler history buckets when stored history fails to load", async () => {
    sampler.seedHistory([samplerBucket]);
    await app.close();
    app = buildApp({ loadHistory: () => Promise.reject(new Error("database unavailable")) });

    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.statusCode).toBe(200);
    expect(res.json<StatusResponse>().history).toHaveLength(1);
  });

  it("responds with sampler history when the history load never settles", async () => {
    sampler.seedHistory([samplerBucket]);
    await app.close();
    app = buildApp({ loadHistory: () => new Promise(() => {}) });

    const startedAt = Date.now();
    const res = await app.inject({ method: "GET", url: "/api/status" });

    expect(res.statusCode).toBe(200);
    expect(res.json<StatusResponse>().history).toEqual([samplerBucket]);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it("shares one history load between 10 concurrent requests", async () => {
    const loadHistory = vi.fn(
      () =>
        new Promise<StatusHistoryBucket[]>((resolve) => {
          setTimeout(() => resolve([storedBucket]), 50);
        }),
    );
    sampler.seedHistory([samplerBucket]);
    await app.close();
    app = buildApp({ loadHistory });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => app.inject({ method: "GET", url: "/api/status" })),
    );

    expect(loadHistory).toHaveBeenCalledTimes(1);
    for (const res of responses) {
      expect(res.json<StatusResponse>().history).toEqual([storedBucket]);
    }
  });

  it("does not load history again for a second request inside the interval", async () => {
    const loadHistory = vi.fn().mockResolvedValue([storedBucket]);
    await app.close();
    app = buildApp({ loadHistory });

    await app.inject({ method: "GET", url: "/api/status" });
    const res = await app.inject({ method: "GET", url: "/api/status" });

    expect(loadHistory).toHaveBeenCalledTimes(1);
    expect(res.json<StatusResponse>().history).toEqual([storedBucket]);
  });

  it("sets a short public cache header", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.headers["cache-control"]).toContain("max-age");
  });
});
