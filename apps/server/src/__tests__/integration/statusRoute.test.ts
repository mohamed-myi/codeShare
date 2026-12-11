import type { StatusResponse } from "@codeshare/shared";
import { statusResponseSchema } from "@codeshare/shared";
import type { FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appMetrics, registerProcessGauges } from "../../lib/metrics/appMetrics.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { createMetricsSampler, type MetricsSampler } from "../../lib/metrics/sampler.js";
import { type StatusRouteDeps, statusRoutes } from "../../routes/status.js";

describe("status routes", () => {
  let app: FastifyInstance;
  let sampler: MetricsSampler;
  let disposeGauges: () => void;

  function buildApp(overrides?: Partial<StatusRouteDeps>): FastifyInstance {
    const instance = Fastify();
    const deps: StatusRouteDeps = {
      sampler,
      version: "test-sha",
      startedAt: new Date("2026-07-17T00:00:00.000Z"),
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
    expect(body.current.executionsToday).toBe(3);
    expect(body.current.executionLatency?.count).toBe(1);
    expect(body.dependencies).toHaveLength(2);
    expect(body.status).toBe("degraded");
    expect(body.uptimeSeconds).toBeGreaterThan(0);
  });

  it("reports ok when all dependencies are available", async () => {
    await app.close();
    app = buildApp({
      getDependencyStates: () => [{ name: "judge0", circuitState: "closed", available: true }],
    });

    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.json<StatusResponse>().status).toBe("ok");
  });

  it("includes sampler history buckets", async () => {
    sampler.seedHistory([
      {
        bucketTs: "2026-07-17T11:59:00.000Z",
        activeRooms: 2,
        socketConnections: 3,
        executionsCompleted: 1,
        executionLatencyP50: 700,
        executionLatencyP95: 900,
        heapUsedMB: 50,
        eventLoopLagMs: 1,
      },
    ]);

    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.json<StatusResponse>().history).toHaveLength(1);
  });

  it("sets a short public cache header", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.headers["cache-control"]).toContain("max-age");
  });

  it("GET /metrics returns Prometheus text exposition", async () => {
    const res = await app.inject({ method: "GET", url: "/metrics" });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.body).toContain("# TYPE executions_completed_total counter");
    expect(res.body).toContain("# TYPE active_rooms gauge");
    expect(res.body).toContain("execution_latency_ms_bucket");
  });
});
