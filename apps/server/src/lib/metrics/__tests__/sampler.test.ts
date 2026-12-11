import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsRegistry } from "../registry.js";
import { createMetricsSampler, planNextTick } from "../sampler.js";

const MINUTE_MS = 60_000;

function at(iso: string): number {
  return Date.parse(iso);
}

describe("planNextTick", () => {
  it("plans the first tick for the middle of the next interval", () => {
    expect(
      planNextTick({
        previousLabelMs: null,
        nowMs: at("2026-07-17T12:00:17.250Z"),
        intervalMs: MINUTE_MS,
      }),
    ).toEqual({ labelMs: at("2026-07-17T12:01:00.000Z"), delayMs: 72_750 });
  });

  it("plans the following interval after an on-time tick", () => {
    expect(
      planNextTick({
        previousLabelMs: at("2026-07-17T12:01:00.000Z"),
        nowMs: at("2026-07-17T12:01:30.000Z"),
        intervalMs: MINUTE_MS,
      }),
    ).toEqual({ labelMs: at("2026-07-17T12:02:00.000Z"), delayMs: 60_000 });
  });

  it("keeps the next label when a tick fires late", () => {
    expect(
      planNextTick({
        previousLabelMs: at("2026-07-17T12:01:00.000Z"),
        nowMs: at("2026-07-17T12:01:58.000Z"),
        intervalMs: MINUTE_MS,
      }),
    ).toEqual({ labelMs: at("2026-07-17T12:02:00.000Z"), delayMs: 32_000 });
  });

  it("never repeats a label after the clock steps back", () => {
    expect(
      planNextTick({
        previousLabelMs: at("2026-07-17T12:01:00.000Z"),
        nowMs: at("2026-07-17T12:00:50.000Z"),
        intervalMs: MINUTE_MS,
      }),
    ).toEqual({ labelMs: at("2026-07-17T12:02:00.000Z"), delayMs: 100_000 });
  });

  it("skips missed intervals without a burst after the clock jumps forward", () => {
    expect(
      planNextTick({
        previousLabelMs: at("2026-07-17T12:01:00.000Z"),
        nowMs: at("2026-07-17T12:04:40.000Z"),
        intervalMs: MINUTE_MS,
      }),
    ).toEqual({ labelMs: at("2026-07-17T12:04:00.000Z"), delayMs: 0 });
  });
});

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
    await vi.advanceTimersByTimeAsync(90_000);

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

  it("ticks in the middle of the interval and labels the bucket with its start", async () => {
    vi.setSystemTime(new Date("2026-07-17T12:00:17.250Z"));
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000 });
    sampler.start();

    await vi.advanceTimersByTimeAsync(72_749);
    expect(sampler.getHistory()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(sampler.getHistory().map((bucket) => bucket.bucketTs)).toEqual([
      "2026-07-17T12:01:00.000Z",
    ]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(sampler.getHistory().map((bucket) => bucket.bucketTs)).toEqual([
      "2026-07-17T12:01:00.000Z",
      "2026-07-17T12:02:00.000Z",
    ]);
    sampler.stop();
  });

  it("does not write the same bucket twice after the clock steps back", async () => {
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000 });
    sampler.start();
    await vi.advanceTimersByTimeAsync(90_000);

    vi.setSystemTime(new Date("2026-07-17T12:00:50.000Z"));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sampler.getHistory().map((bucket) => bucket.bucketTs)).toEqual([
      "2026-07-17T12:01:00.000Z",
      "2026-07-17T12:02:00.000Z",
    ]);
    sampler.stop();
  });

  it("stops ticking after stop", async () => {
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000 });
    sampler.start();
    await vi.advanceTimersByTimeAsync(90_000);

    sampler.stop();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(sampler.getHistory()).toHaveLength(1);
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

    await vi.advanceTimersByTimeAsync(90_000);

    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0][0]).toMatchObject({ activeRooms: 3 });
    sampler.stop();
  });

  it("keeps sampling when persistence fails", async () => {
    const persist = vi.fn().mockRejectedValue(new Error("db down"));
    const sampler = createMetricsSampler({ registry, intervalMs: 60_000, persist });
    sampler.start();

    await vi.advanceTimersByTimeAsync(150_000);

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
