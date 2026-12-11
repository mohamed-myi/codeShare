import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsRegistry } from "../registry.js";

describe("MetricsRegistry counters", () => {
  it("increments and reads a counter", () => {
    const registry = new MetricsRegistry();
    const counter = registry.counter("rooms_created_total");
    counter.inc();
    counter.inc(3);
    expect(counter.value()).toBe(4);
  });

  it("returns the same counter for the same name", () => {
    const registry = new MetricsRegistry();
    registry.counter("a").inc();
    registry.counter("a").inc();
    expect(registry.counter("a").value()).toBe(2);
  });
});

describe("MetricsRegistry daily counters", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tracks today and total separately across a UTC day boundary", () => {
    vi.setSystemTime(new Date("2026-07-17T23:59:00.000Z"));
    const registry = new MetricsRegistry();
    const counter = registry.dailyCounter("executions_total");
    counter.inc(5);
    expect(counter.today()).toBe(5);
    expect(counter.total()).toBe(5);

    vi.setSystemTime(new Date("2026-07-18T00:01:00.000Z"));
    counter.inc(2);
    expect(counter.today()).toBe(2);
    expect(counter.total()).toBe(7);
  });
});

describe("MetricsRegistry gauges", () => {
  it("supports set-based gauges", () => {
    const registry = new MetricsRegistry();
    const gauge = registry.gauge("circuit_state");
    gauge.set(2);
    expect(gauge.value()).toBe(2);
  });

  it("supports callback-based gauges", () => {
    const registry = new MetricsRegistry();
    let rooms = 7;
    const gauge = registry.gauge("active_rooms", () => rooms);
    expect(gauge.value()).toBe(7);
    rooms = 9;
    expect(gauge.value()).toBe(9);
  });
});

describe("MetricsRegistry histograms", () => {
  it("records observations and estimates percentiles", () => {
    const registry = new MetricsRegistry();
    const histogram = registry.histogram("latency_ms");

    for (let i = 0; i < 90; i++) {
      histogram.record(80); // falls in (50, 100] bucket
    }
    for (let i = 0; i < 10; i++) {
      histogram.record(4000); // falls in (2500, 5000] bucket
    }

    const summary = histogram.percentiles();
    expect(summary).not.toBeNull();
    expect(summary?.count).toBe(100);
    expect(summary?.p50).toBeGreaterThan(50);
    expect(summary?.p50).toBeLessThanOrEqual(100);
    expect(summary?.p99).toBeGreaterThan(2500);
    expect(summary?.p99).toBeLessThanOrEqual(5000);
  });

  it("returns null percentiles when empty", () => {
    const registry = new MetricsRegistry();
    expect(registry.histogram("empty_ms").percentiles()).toBeNull();
  });

  it("computes windowed percentiles from a snapshot delta", () => {
    const registry = new MetricsRegistry();
    const histogram = registry.histogram("latency_ms");

    histogram.record(80);
    const before = histogram.snapshot();

    for (let i = 0; i < 20; i++) {
      histogram.record(900); // (500, 1000] bucket
    }
    const after = histogram.snapshot();

    const windowed = histogram.percentilesBetween(before, after);
    expect(windowed).not.toBeNull();
    expect(windowed?.count).toBe(20);
    expect(windowed?.p50).toBeGreaterThan(500);
    expect(windowed?.p50).toBeLessThanOrEqual(1000);
  });

  it("caps overflow observations at the top bucket bound", () => {
    const registry = new MetricsRegistry();
    const histogram = registry.histogram("latency_ms");
    histogram.record(999_999);
    const summary = histogram.percentiles();
    expect(summary?.p99).toBeLessThanOrEqual(30_000);
  });
});

describe("MetricsRegistry snapshotting", () => {
  it("lists all registered metrics for exposition", () => {
    const registry = new MetricsRegistry();
    registry.counter("c").inc();
    registry.gauge("g").set(5);
    registry.histogram("h").record(10);

    const names = registry.listMetrics().map((m) => m.name);
    expect(names).toContain("c");
    expect(names).toContain("g");
    expect(names).toContain("h");
  });

  it("reset clears all metrics (test isolation)", () => {
    const registry = new MetricsRegistry();
    registry.counter("c").inc();
    registry.reset();
    expect(registry.counter("c").value()).toBe(0);
  });
});
