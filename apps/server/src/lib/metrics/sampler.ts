import type { StatusHistoryBucket } from "@codeshare/shared";
import type { HistogramSnapshot, MetricsRegistry } from "./registry.js";

// Metric names the sampler reads each tick. Defined in appMetrics.ts; the
// sampler tolerates any of them being absent (reads as zero).
const GAUGES = {
  activeRooms: "active_rooms",
  socketConnections: "socket_connections",
  heapUsedMB: "heap_used_mb",
  eventLoopLagMs: "event_loop_lag_ms",
} as const;

const EXECUTIONS_COUNTER = "executions_completed_total";
const LATENCY_HISTOGRAM = "execution_latency_ms";

const DEFAULT_MAX_BUCKETS = 24 * 60;

export interface MetricsSamplerOptions {
  registry: MetricsRegistry;
  intervalMs: number;
  maxBuckets?: number;
  persist?: (bucket: StatusHistoryBucket) => Promise<void>;
  onPersistError?: (error: unknown) => void;
}

export interface MetricsSampler {
  start(): void;
  stop(): void;
  getHistory(): StatusHistoryBucket[];
  seedHistory(buckets: StatusHistoryBucket[]): void;
}

export function createMetricsSampler(options: MetricsSamplerOptions): MetricsSampler {
  const { registry, intervalMs, persist, onPersistError } = options;
  const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;

  const history: StatusHistoryBucket[] = [];
  let timer: NodeJS.Timeout | null = null;
  let lastExecutionsTotal = 0;
  let lastLatencySnapshot: HistogramSnapshot | null = null;

  function readGauge(name: string): number {
    return registry.getGauge(name)?.value() ?? 0;
  }

  function collectBucket(): StatusHistoryBucket {
    const executionsTotal = registry.getDailyCounter(EXECUTIONS_COUNTER)?.total() ?? 0;
    const executionsCompleted = Math.max(0, executionsTotal - lastExecutionsTotal);
    lastExecutionsTotal = executionsTotal;

    const histogram = registry.getHistogram(LATENCY_HISTOGRAM);
    let latencyP50: number | null = null;
    let latencyP95: number | null = null;
    if (histogram) {
      const current = histogram.snapshot();
      const windowed = lastLatencySnapshot
        ? histogram.percentilesBetween(lastLatencySnapshot, current)
        : histogram.percentiles();
      lastLatencySnapshot = current;
      if (windowed) {
        latencyP50 = Math.round(windowed.p50);
        latencyP95 = Math.round(windowed.p95);
      }
    }

    return {
      // Floor to the interval so every instance writes the same bucket timestamp.
      bucketTs: new Date(Math.floor(Date.now() / intervalMs) * intervalMs).toISOString(),
      activeRooms: readGauge(GAUGES.activeRooms),
      socketConnections: readGauge(GAUGES.socketConnections),
      executionsCompleted,
      executionLatencyP50: latencyP50,
      executionLatencyP95: latencyP95,
      heapUsedMB: readGauge(GAUGES.heapUsedMB),
      eventLoopLagMs: readGauge(GAUGES.eventLoopLagMs),
    };
  }

  function appendBucket(bucket: StatusHistoryBucket): void {
    history.push(bucket);
    if (history.length > maxBuckets) {
      history.splice(0, history.length - maxBuckets);
    }
  }

  function tick(): void {
    const bucket = collectBucket();
    appendBucket(bucket);
    if (persist) {
      persist(bucket).catch((error) => {
        onPersistError?.(error);
      });
    }
  }

  return {
    start() {
      if (timer) {
        return;
      }
      // Baseline the deltas so the first bucket only counts activity after start.
      lastExecutionsTotal = registry.getDailyCounter(EXECUTIONS_COUNTER)?.total() ?? 0;
      lastLatencySnapshot = registry.getHistogram(LATENCY_HISTOGRAM)?.snapshot() ?? null;
      timer = setInterval(tick, intervalMs);
      timer.unref();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    getHistory(): StatusHistoryBucket[] {
      return [...history];
    },
    seedHistory(buckets: StatusHistoryBucket[]): void {
      const sorted = [...buckets].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs));
      history.splice(0, history.length, ...sorted.slice(-maxBuckets));
    },
  };
}
