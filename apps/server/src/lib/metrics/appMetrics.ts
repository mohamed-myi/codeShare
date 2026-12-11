import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Counter, DailyCounter, Histogram } from "./registry.js";
import { metricsRegistry } from "./registry.js";

// Central definitions for every metric the app records. Call sites import
// these handles instead of naming metrics ad hoc. Property getters resolve
// through the registry on each access so registry.reset() in tests cannot
// orphan cached metric instances.
export const appMetrics = {
  get executionsStarted(): DailyCounter {
    return metricsRegistry.dailyCounter("executions_started_total", "Code executions started");
  },
  get executionsCompleted(): DailyCounter {
    return metricsRegistry.dailyCounter(
      "executions_completed_total",
      "Code executions completed successfully",
    );
  },
  get executionsFailed(): DailyCounter {
    return metricsRegistry.dailyCounter("executions_failed_total", "Code executions that errored");
  },
  get executionLatencyMs(): Histogram {
    return metricsRegistry.histogram(
      "execution_latency_ms",
      "Judge0 round-trip latency in milliseconds",
    );
  },
  get llmLatencyMs(): Histogram {
    return metricsRegistry.histogram(
      "llm_latency_ms",
      "LLM (Groq/OpenAI) round-trip latency in milliseconds",
    );
  },
  get roomsCreated(): DailyCounter {
    return metricsRegistry.dailyCounter("rooms_created_total", "Rooms created");
  },
  get roomsDestroyed(): DailyCounter {
    return metricsRegistry.dailyCounter("rooms_destroyed_total", "Rooms destroyed");
  },
  get hintsDelivered(): DailyCounter {
    return metricsRegistry.dailyCounter("hints_delivered_total", "Hints delivered");
  },
  get interviewerInterventions(): DailyCounter {
    return metricsRegistry.dailyCounter(
      "interviewer_interventions_total",
      "AI interviewer messages sent",
    );
  },
  get scorecardsGenerated(): DailyCounter {
    return metricsRegistry.dailyCounter(
      "scorecards_generated_total",
      "Interview scorecards generated",
    );
  },
  get rateLimitRejections(): DailyCounter {
    return metricsRegistry.dailyCounter(
      "rate_limit_rejections_total",
      "Requests rejected by rate limiting",
    );
  },
  get circuitBreakerTrips(): Counter {
    return metricsRegistry.counter(
      "circuit_breaker_trips_total",
      "Times any circuit breaker opened",
    );
  },
} as const;

const CIRCUIT_STATE_VALUES = { closed: 0, half_open: 1, open: 2 } as const;

/** Records a circuit state as a gauge (0=closed, 1=half_open, 2=open). */
export function recordCircuitState(
  dependency: string,
  state: keyof typeof CIRCUIT_STATE_VALUES,
): void {
  metricsRegistry
    .gauge(`circuit_state_${dependency}`, undefined, `Circuit state for ${dependency}`)
    .set(CIRCUIT_STATE_VALUES[state]);
  if (state === "open") {
    appMetrics.circuitBreakerTrips.inc();
  }
}

export interface ProcessGaugeSources {
  getActiveRooms: () => number;
  getSocketConnections: () => number;
  getYjsConnections: () => number;
}

/**
 * Registers callback gauges for live process/app state. Called once at boot;
 * returns a disposer that stops the event-loop monitor.
 */
export function registerProcessGauges(sources: ProcessGaugeSources): () => void {
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();

  metricsRegistry.gauge("active_rooms", sources.getActiveRooms, "Active rooms");
  metricsRegistry.gauge(
    "socket_connections",
    sources.getSocketConnections,
    "Socket.io connections",
  );
  metricsRegistry.gauge("yjs_connections", sources.getYjsConnections, "Yjs WebSocket connections");
  metricsRegistry.gauge(
    "heap_used_mb",
    () => Math.round((process.memoryUsage().heapUsed / 1024 / 1024) * 100) / 100,
    "V8 heap used (MB)",
  );
  metricsRegistry.gauge(
    "rss_mb",
    () => Math.round((process.memoryUsage().rss / 1024 / 1024) * 100) / 100,
    "Process RSS (MB)",
  );
  metricsRegistry.gauge(
    "event_loop_lag_ms",
    () => {
      const meanMs = loopDelay.mean / 1e6;
      loopDelay.reset();
      return Number.isFinite(meanMs) ? Math.round(meanMs * 100) / 100 : 0;
    },
    "Mean event loop delay (ms)",
  );

  return () => {
    loopDelay.disable();
  };
}
