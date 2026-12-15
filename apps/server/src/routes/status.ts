import type {
  StatusDependency,
  StatusHistoryBucket,
  StatusResponse,
  StatusSnapshot,
} from "@codeshare/shared";
import type { FastifyInstance, RouteShorthandOptions } from "fastify";
import { createBearerTokenVerifier } from "../lib/bearerToken.js";
import { createHistoryCache, HistoryLoadTimeoutError } from "../lib/metrics/historyCache.js";
import { renderPrometheus } from "../lib/metrics/prometheus.js";
import { metricsRegistry } from "../lib/metrics/registry.js";
import type { MetricsSampler } from "../lib/metrics/sampler.js";

const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
const HISTORY_LOAD_TIMEOUT_MS = 1_000;

export interface StatusRouteDeps {
  sampler: MetricsSampler;
  /** Stored history since a time, combined across server instances. */
  loadHistory: (since: Date) => Promise<StatusHistoryBucket[]>;
  /** Min time between history loads; use the sampler interval. */
  historyRefreshMs: number;
  version: string;
  startedAt: Date;
  getDependencyStates: () => StatusDependency[] | Promise<StatusDependency[]>;
  getRunsToday?: () => Promise<number>;
  /** Requests per minute per IP; omit to leave the routes unthrottled (tests). */
  rateLimitPerMinute?: number;
  /** Bearer token for GET /metrics; without one the route answers 404. */
  metricsAuthToken?: string;
}

function readGauge(name: string): number {
  return metricsRegistry.getGauge(name)?.value() ?? 0;
}

function readDailyCounter(name: string): number {
  return metricsRegistry.getDailyCounter(name)?.today() ?? 0;
}

function buildCurrentSnapshot(executionsToday: number): StatusSnapshot {
  const latency = metricsRegistry.getHistogram("execution_latency_ms")?.percentiles() ?? null;

  return {
    timestamp: new Date().toISOString(),
    activeRooms: readGauge("active_rooms"),
    socketConnections: readGauge("socket_connections"),
    yjsConnections: readGauge("yjs_connections"),
    executionsToday,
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
  // Fail open, so the status page still loads when the limiter store is down.
  const rateLimit = { max: deps.rateLimitPerMinute, timeWindow: "1 minute", skipOnError: true };
  const routeConfig = deps.rateLimitPerMinute ? { config: { rateLimit } } : {};
  const historyCache = createHistoryCache({
    load: () => deps.loadHistory(new Date(Date.now() - HISTORY_WINDOW_MS)),
    fallback: () => deps.sampler.getHistory(),
    refreshMs: deps.historyRefreshMs,
    timeoutMs: HISTORY_LOAD_TIMEOUT_MS,
    onLoadError: (error) => {
      app.log.warn(
        {
          event: "status_history_load_failed",
          timed_out: error instanceof HistoryLoadTimeoutError,
          err: error,
        },
        "Serving this instance's in-memory metrics history",
      );
    },
  });

  app.get("/api/status", routeConfig, async (_request, reply): Promise<StatusResponse> => {
    const [dependencies, executionsToday] = await Promise.all([
      deps.getDependencyStates(),
      deps.getRunsToday?.().catch((err) => {
        app.log.warn({ event: "status_runs_today_failed", err });
        return 0;
      }) ?? 0,
    ]);
    const degraded = dependencies.some(
      (dependency) => !dependency.available || dependency.circuitState === "half_open",
    );

    reply.header("cache-control", "public, max-age=10");

    return {
      status: degraded ? "degraded" : "ok",
      uptimeSeconds: Math.max(1, Math.round((Date.now() - deps.startedAt.getTime()) / 1000)),
      version: deps.version,
      startedAt: deps.startedAt.toISOString(),
      // Live values other than daily runs are per instance.
      current: buildCurrentSnapshot(executionsToday),
      dependencies,
      counters: {
        roomsCreatedToday: readDailyCounter("rooms_created_total"),
        hintsDeliveredToday: readDailyCounter("hints_delivered_total"),
        interviewerInterventionsToday: readDailyCounter("interviewer_interventions_total"),
        scorecardsGeneratedToday: readDailyCounter("scorecards_generated_total"),
        rateLimitRejectionsToday: readDailyCounter("rate_limit_rejections_total"),
      },
      history: await historyCache.get(),
    };
  });

  registerMetricsRoute(app, { authToken: deps.metricsAuthToken, routeConfig });
}

function registerMetricsRoute(
  app: FastifyInstance,
  options: { authToken: string | undefined; routeConfig: RouteShorthandOptions },
): void {
  const verifyToken = options.authToken ? createBearerTokenVerifier(options.authToken) : null;
  // No rate limit without a token, so a 429 can't reveal the route.
  const routeConfig = verifyToken ? options.routeConfig : {};

  app.get("/metrics", routeConfig, async (request, reply) => {
    if (!verifyToken) {
      return reply.callNotFound();
    }

    const check = verifyToken(request.headers.authorization);
    if (check !== "valid") {
      request.log.warn(
        { event: "metrics_request_rejected", reason: check },
        "Metrics request rejected",
      );
      return reply
        .status(401)
        .header("www-authenticate", "Bearer")
        .send({ error: "Unauthorized." });
    }

    reply.header("content-type", "text/plain; version=0.0.4; charset=utf-8");
    return renderPrometheus(metricsRegistry);
  });
}
