import type { StatusDependency, StatusResponse, StatusSnapshot } from "@codeshare/shared";
import type { FastifyInstance } from "fastify";
import { renderPrometheus } from "../lib/metrics/prometheus.js";
import { metricsRegistry } from "../lib/metrics/registry.js";
import type { MetricsSampler } from "../lib/metrics/sampler.js";

export interface StatusRouteDeps {
  sampler: MetricsSampler;
  version: string;
  startedAt: Date;
  getDependencyStates: () => StatusDependency[];
  /** Requests per minute per IP; omit to leave the routes unthrottled (tests). */
  rateLimitPerMinute?: number;
}

function readGauge(name: string): number {
  return metricsRegistry.getGauge(name)?.value() ?? 0;
}

function readDailyCounter(name: string): number {
  return metricsRegistry.getDailyCounter(name)?.today() ?? 0;
}

function buildCurrentSnapshot(): StatusSnapshot {
  const latency = metricsRegistry.getHistogram("execution_latency_ms")?.percentiles() ?? null;

  return {
    timestamp: new Date().toISOString(),
    activeRooms: readGauge("active_rooms"),
    socketConnections: readGauge("socket_connections"),
    yjsConnections: readGauge("yjs_connections"),
    executionsToday: readDailyCounter("executions_completed_total"),
    executionLatency: latency
      ? {
          p50: Math.round(latency.p50),
          p95: Math.round(latency.p95),
          p99: Math.round(latency.p99),
          count: latency.count,
        }
      : null,
    heapUsedMB: readGauge("heap_used_mb"),
    rssMB: readGauge("rss_mb"),
    eventLoopLagMs: readGauge("event_loop_lag_ms"),
  };
}

export async function statusRoutes(
  app: FastifyInstance,
  options: { deps: StatusRouteDeps },
): Promise<void> {
  const { deps } = options;
  const routeConfig = deps.rateLimitPerMinute
    ? { config: { rateLimit: { max: deps.rateLimitPerMinute, timeWindow: "1 minute" } } }
    : {};

  app.get("/api/status", routeConfig, async (_request, reply): Promise<StatusResponse> => {
    const dependencies = deps.getDependencyStates();
    const anyUnavailable = dependencies.some((dependency) => !dependency.available);

    reply.header("cache-control", "public, max-age=10");

    return {
      status: anyUnavailable ? "degraded" : "ok",
      uptimeSeconds: Math.max(1, Math.round((Date.now() - deps.startedAt.getTime()) / 1000)),
      version: deps.version,
      startedAt: deps.startedAt.toISOString(),
      current: buildCurrentSnapshot(),
      dependencies,
      counters: {
        roomsCreatedToday: readDailyCounter("rooms_created_total"),
        hintsDeliveredToday: readDailyCounter("hints_delivered_total"),
        interviewerInterventionsToday: readDailyCounter("interviewer_interventions_total"),
        scorecardsGeneratedToday: readDailyCounter("scorecards_generated_total"),
        rateLimitRejectionsToday: readDailyCounter("rate_limit_rejections_total"),
      },
      history: deps.sampler.getHistory(),
    };
  });

  app.get("/metrics", routeConfig, async (_request, reply) => {
    reply.header("content-type", "text/plain; version=0.0.4; charset=utf-8");
    return renderPrometheus(metricsRegistry);
  });
}
