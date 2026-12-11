import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsRegistry } from "../registry.js";
import { createMetricsSampler } from "../sampler.js";

describe("createMetricsSampler", () => {
  let registry: MetricsRegistry;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-17T12:00:00.000Z"));
    registry = new MetricsRegistry();
    registry.gauge("active_rooms", () => 3);
    registry.gauge("socket_connections", () => 5);
    registry.gauge("heap_used_mb", () => 60.5);
    registry.gauge("event_loop_lag_ms", () => 1.5);
    registry.dailyCounter("executions_completed_total");
    registry.histogram("execution_latency_ms");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("produces one history bucket per interval with counter deltas", async () => {
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000 });
    sampler.start();

    registry.dailyCounter("executions_completed_total").inc(2);
    registry.histogram("execution_latency_ms").record(800);
    registry.histogram("execution_latency_ms").record(800);
    await vi.advanceTimersByTimeAsync(60_000);

    registry.dailyCounter("executions_completed_total").inc(1);
    await vi.advanceTimersByTimeAsync(60_000);

    const history = sampler.getHistory();
    expect(history).toHaveLength(2);
    expect(history[0]?.executionsCompleted).toBe(2);
    expect(history[1]?.executionsCompleted).toBe(1);
    expect(history[0]?.activeRooms).toBe(3);
    expect(history[0]?.socketConnections).toBe(5);
    expect(history[0]?.executionLatencyP50).toBeGreaterThan(500);
    expect(history[1]?.executionLatencyP50).toBeNull();
    expect(history[0]?.bucketTs).toBe("2026-07-17T12:01:00.000Z");

    sampler.stop();
  });

  it("aligns bucket timestamps to the interval so instances share buckets", async () => {
    vi.setSystemTime(new Date("2026-07-17T12:00:17.250Z"));
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000 });
    sampler.start();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(sampler.getHistory()[0]?.bucketTs).toBe("2026-07-17T12:01:00.000Z");
    sampler.stop();
  });

  it("caps history at the retention limit", async () => {
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000, maxBuckets: 3 });
    sampler.start();

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(sampler.getHistory()).toHaveLength(3);
    sampler.stop();
  });

  it("persists each bucket when a persist function is provided", async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000, persist });
    sampler.start();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0][0]).toMatchObject({ activeRooms: 3 });
    sampler.stop();
  });

  it("keeps sampling when persistence fails", async () => {
    const persist = vi.fn().mockRejectedValue(new Error("db down"));
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000, persist });
    sampler.start();

    await vi.advanceTimersByTimeAsync(2 * 60_000);

    expect(sampler.getHistory()).toHaveLength(2);
    sampler.stop();
  });

  it("seeds history from loaded buckets, oldest first", () => {
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000 });
    sampler.seedHistory([
      {
        bucketTs: "2026-07-17T11:58:00.000Z",
        activeRooms: 1,
        socketConnections: 2,
        executionsCompleted: 0,
        executionLatencyP50: null,
        executionLatencyP95: null,
        heapUsedMB: 50,
        eventLoopLagMs: 1,
      },
      {
        bucketTs: "2026-07-17T11:59:00.000Z",
        activeRooms: 2,
        socketConnections: 2,
        executionsCompleted: 1,
        executionLatencyP50: 700,
        executionLatencyP95: 900,
        heapUsedMB: 51,
        eventLoopLagMs: 1,
      },
    ]);

    const history = sampler.getHistory();
    expect(history).toHaveLength(2);
    expect(history[0]?.bucketTs).toBe("2026-07-17T11:58:00.000Z");
  });
});
