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

export interface TickPlanOptions {
  previousLabelMs: number | null;
  nowMs: number;
  intervalMs: number;
}

export interface TickPlan {
  labelMs: number;
  delayMs: number;
}

/**
 * Plan the next tick for the middle of an interval, labeled with the interval start.
 * The label never repeats, so drift or a clock step can't write one bucket twice.
 */
export function planNextTick(options: TickPlanOptions): TickPlan {
  const { previousLabelMs, nowMs, intervalMs } = options;
  const currentStartMs = Math.floor(nowMs / intervalMs) * intervalMs;
  const labelMs =
    previousLabelMs === null
      ? firstLabelMs({ nowMs, intervalMs, currentStartMs })
      : Math.max(previousLabelMs + intervalMs, currentStartMs);
  return { labelMs, delayMs: Math.max(0, labelMs + intervalMs / 2 - nowMs) };
}

// Use the current interval while its middle is ahead, so a restart doesn't skip it.
function firstLabelMs(options: {
  nowMs: number;
  intervalMs: number;
  currentStartMs: number;
}): number {
  const { nowMs, intervalMs, currentStartMs } = options;
  const isBeforeMiddle = nowMs < currentStartMs + intervalMs / 2;
  return isBeforeMiddle ? currentStartMs : currentStartMs + intervalMs;
}

export function createMetricsSampler(options: MetricsSamplerOptions): MetricsSampler {
  const { registry, intervalMs, persist, onPersistError } = options;
  const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;

  const history: StatusHistoryBucket[] = [];
  let timer: NodeJS.Timeout | null = null;
  let isRunning = false;
  let lastLabelMs: number | null = null;
  let lastExecutionsTotal = 0;
  let lastLatencySnapshot: HistogramSnapshot | null = null;

  function readGauge(name: string): number {
    return registry.getGauge(name)?.value() ?? 0;
  }

  function collectBucket(labelMs: number): StatusHistoryBucket {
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
      bucketTs: new Date(labelMs).toISOString(),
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

  function tick(labelMs: number): void {
    const bucket = collectBucket(labelMs);
    appendBucket(bucket);
    if (persist) {
      persist(bucket).catch((error) => {
        onPersistError?.(error);
      });
    }
  }

  function scheduleNextTick(): void {
    const plan = planNextTick({ previousLabelMs: lastLabelMs, nowMs: Date.now(), intervalMs });
    timer = setTimeout(() => {
      if (!isRunning) {
        return;
      }
      lastLabelMs = plan.labelMs;
      tick(plan.labelMs);
      scheduleNextTick();
    }, plan.delayMs);
    timer.unref();
  }

  return {
    start() {
      if (isRunning) {
        return;
      }
      isRunning = true;
      // Baseline the deltas so the first bucket only counts activity after start.
      lastExecutionsTotal = registry.getDailyCounter(EXECUTIONS_COUNTER)?.total() ?? 0;
      lastLatencySnapshot = registry.getHistogram(LATENCY_HISTOGRAM)?.snapshot() ?? null;
      scheduleNextTick();
    },
    stop() {
      // The partial interval since the last tick is dropped on purpose.
      isRunning = false;
      if (timer) {
        clearTimeout(timer);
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
