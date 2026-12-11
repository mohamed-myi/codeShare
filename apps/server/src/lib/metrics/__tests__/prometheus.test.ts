import { describe, expect, it } from "vitest";
import { renderPrometheus } from "../prometheus.js";
import { MetricsRegistry } from "../registry.js";

describe("renderPrometheus", () => {
  it("renders counters with TYPE headers", () => {
    const registry = new MetricsRegistry();
    registry.counter("rooms_created_total", "Rooms created since boot").inc(3);

    const output = renderPrometheus(registry);
    expect(output).toContain("# HELP rooms_created_total Rooms created since boot");
    expect(output).toContain("# TYPE rooms_created_total counter");
    expect(output).toContain("rooms_created_total 3");
  });

  it("renders daily counters as their monotonic totals", () => {
    const registry = new MetricsRegistry();
    registry.dailyCounter("executions_total").inc(4);

    const output = renderPrometheus(registry);
    expect(output).toContain("# TYPE executions_total counter");
    expect(output).toContain("executions_total 4");
  });

  it("renders gauges", () => {
    const registry = new MetricsRegistry();
    registry.gauge("active_rooms", () => 12);

    const output = renderPrometheus(registry);
    expect(output).toContain("# TYPE active_rooms gauge");
    expect(output).toContain("active_rooms 12");
  });

  it("renders histograms with cumulative le buckets, sum, and count", () => {
    const registry = new MetricsRegistry();
    const h = registry.histogram("latency_ms");
    h.record(80);
    h.record(80);
    h.record(900);

    const output = renderPrometheus(registry);
    expect(output).toContain("# TYPE latency_ms histogram");
    expect(output).toContain('latency_ms_bucket{le="100"} 2');
    expect(output).toContain('latency_ms_bucket{le="1000"} 3');
    expect(output).toContain('latency_ms_bucket{le="+Inf"} 3');
    expect(output).toContain("latency_ms_count 3");
    expect(output).toContain("latency_ms_sum 1060");
  });
});
