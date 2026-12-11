// Hand-rolled in-process metrics primitives. Deliberately dependency-free:
// the app needs counters, gauges, and bucketed latency histograms with
// percentile estimates -- a small, testable subset of what prom-client offers.

export interface Counter {
  inc(n?: number): void;
  value(): number;
}

export interface DailyCounter {
  inc(n?: number): void;
  /** Count accumulated during the current UTC day. */
  today(): number;
  /** Monotonic count since process start. */
  total(): number;
}

export interface Gauge {
  set(value: number): void;
  value(): number;
}

export interface LatencySummary {
  p50: number;
  p95: number;
  p99: number;
  count: number;
}

export interface HistogramSnapshot {
  /** Cumulative observation counts per bucket bound (parallel to bounds). */
  cumulative: number[];
  count: number;
  sum: number;
}

export interface Histogram {
  record(value: number): void;
  snapshot(): HistogramSnapshot;
  percentiles(): LatencySummary | null;
  percentilesBetween(before: HistogramSnapshot, after: HistogramSnapshot): LatencySummary | null;
  bounds(): readonly number[];
  sum(): number;
  count(): number;
}

export type MetricKind = "counter" | "daily_counter" | "gauge" | "histogram";

export interface RegisteredMetric {
  name: string;
  help?: string;
  kind: MetricKind;
}

// Millisecond latency bounds; the final bound doubles as the overflow cap.
const DEFAULT_LATENCY_BOUNDS = [
  5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000,
] as const;

function utcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function createCounter(): Counter {
  let count = 0;
  return {
    inc(n = 1) {
      count += n;
    },
    value() {
      return count;
    },
  };
}

function createDailyCounter(): DailyCounter {
  let total = 0;
  let todayCount = 0;
  let dateKey = utcDateKey();

  function rollDayIfNeeded(): void {
    const currentKey = utcDateKey();
    if (currentKey !== dateKey) {
      dateKey = currentKey;
      todayCount = 0;
    }
  }

  return {
    inc(n = 1) {
      rollDayIfNeeded();
      total += n;
      todayCount += n;
    },
    today() {
      rollDayIfNeeded();
      return todayCount;
    },
    total() {
      return total;
    },
  };
}

function createGauge(collect?: () => number): Gauge {
  let stored = 0;
  return {
    set(value: number) {
      stored = value;
    },
    value() {
      return collect ? collect() : stored;
    },
  };
}

function estimatePercentile(
  bounds: readonly number[],
  bucketCounts: number[],
  totalCount: number,
  percentile: number,
): number {
  const target = totalCount * percentile;
  let cumulative = 0;

  for (let i = 0; i < bounds.length; i++) {
    const bucketCount = bucketCounts[i] ?? 0;
    if (cumulative + bucketCount >= target && bucketCount > 0) {
      const lower = i === 0 ? 0 : (bounds[i - 1] as number);
      const upper = bounds[i] as number;
      const positionInBucket = (target - cumulative) / bucketCount;
      return lower + (upper - lower) * positionInBucket;
    }
    cumulative += bucketCount;
  }

  return bounds[bounds.length - 1] as number;
}

function summarize(
  bounds: readonly number[],
  bucketCounts: number[],
  count: number,
): LatencySummary | null {
  if (count <= 0) {
    return null;
  }

  return {
    p50: estimatePercentile(bounds, bucketCounts, count, 0.5),
    p95: estimatePercentile(bounds, bucketCounts, count, 0.95),
    p99: estimatePercentile(bounds, bucketCounts, count, 0.99),
    count,
  };
}

function createHistogram(bounds: readonly number[]): Histogram {
  const bucketCounts = new Array<number>(bounds.length).fill(0);
  let count = 0;
  let sum = 0;

  function toCumulative(): number[] {
    const cumulative: number[] = [];
    let running = 0;
    for (const bucketCount of bucketCounts) {
      running += bucketCount;
      cumulative.push(running);
    }
    return cumulative;
  }

  return {
    record(value: number) {
      let index = bounds.findIndex((bound) => value <= bound);
      if (index === -1) {
        index = bounds.length - 1;
      }
      bucketCounts[index] = (bucketCounts[index] ?? 0) + 1;
      count += 1;
      sum += value;
    },
    snapshot(): HistogramSnapshot {
      return { cumulative: toCumulative(), count, sum };
    },
    percentiles(): LatencySummary | null {
      return summarize(bounds, [...bucketCounts], count);
    },
    percentilesBetween(before, after): LatencySummary | null {
      const deltaCount = after.count - before.count;
      if (deltaCount <= 0) {
        return null;
      }
      const deltaBuckets = after.cumulative.map((value, i) => value - (before.cumulative[i] ?? 0));
      return summarize(bounds, deltaBuckets, deltaCount);
    },
    bounds() {
      return bounds;
    },
    sum() {
      return sum;
    },
    count() {
      return count;
    },
  };
}

export class MetricsRegistry {
  private counters = new Map<string, Counter>();
  private dailyCounters = new Map<string, DailyCounter>();
  private gauges = new Map<string, Gauge>();
  private histograms = new Map<string, Histogram>();
  private meta = new Map<string, RegisteredMetric>();

  counter(name: string, help?: string): Counter {
    const existing = this.counters.get(name);
    if (existing) {
      return existing;
    }
    const counter = createCounter();
    this.counters.set(name, counter);
    this.meta.set(name, { name, help, kind: "counter" });
    return counter;
  }

  dailyCounter(name: string, help?: string): DailyCounter {
    const existing = this.dailyCounters.get(name);
    if (existing) {
      return existing;
    }
    const counter = createDailyCounter();
    this.dailyCounters.set(name, counter);
    this.meta.set(name, { name, help, kind: "daily_counter" });
    return counter;
  }

  gauge(name: string, collect?: () => number, help?: string): Gauge {
    const existing = this.gauges.get(name);
    if (existing) {
      return existing;
    }
    const gauge = createGauge(collect);
    this.gauges.set(name, gauge);
    this.meta.set(name, { name, help, kind: "gauge" });
    return gauge;
  }

  histogram(name: string, help?: string, bounds?: readonly number[]): Histogram {
    const existing = this.histograms.get(name);
    if (existing) {
      return existing;
    }
    const histogram = createHistogram(bounds ?? DEFAULT_LATENCY_BOUNDS);
    this.histograms.set(name, histogram);
    this.meta.set(name, { name, help, kind: "histogram" });
    return histogram;
  }

  listMetrics(): RegisteredMetric[] {
    return Array.from(this.meta.values());
  }

  getCounter(name: string): Counter | undefined {
    return this.counters.get(name);
  }

  getDailyCounter(name: string): DailyCounter | undefined {
    return this.dailyCounters.get(name);
  }

  getGauge(name: string): Gauge | undefined {
    return this.gauges.get(name);
  }

  getHistogram(name: string): Histogram | undefined {
    return this.histograms.get(name);
  }

  reset(): void {
    this.counters.clear();
    this.dailyCounters.clear();
    this.gauges.clear();
    this.histograms.clear();
    this.meta.clear();
  }
}

export const metricsRegistry = new MetricsRegistry();
