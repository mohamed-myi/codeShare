import type { MetricsRegistry } from "./registry.js";

function formatNumber(value: number): string {
  return String(value);
}

/**
 * Renders the registry in Prometheus text exposition format (version 0.0.4).
 * Daily counters are exposed as their monotonic totals; the "today" view is a
 * status-page concept, not a Prometheus one.
 */
export function renderPrometheus(registry: MetricsRegistry): string {
  const lines: string[] = [];

  for (const metric of registry.listMetrics()) {
    if (metric.help) {
      lines.push(`# HELP ${metric.name} ${metric.help}`);
    }

    switch (metric.kind) {
      case "counter": {
        const counter = registry.getCounter(metric.name);
        if (!counter) break;
        lines.push(`# TYPE ${metric.name} counter`);
        lines.push(`${metric.name} ${formatNumber(counter.value())}`);
        break;
      }
      case "daily_counter": {
        const counter = registry.getDailyCounter(metric.name);
        if (!counter) break;
        lines.push(`# TYPE ${metric.name} counter`);
        lines.push(`${metric.name} ${formatNumber(counter.total())}`);
        break;
      }
      case "gauge": {
        const gauge = registry.getGauge(metric.name);
        if (!gauge) break;
        lines.push(`# TYPE ${metric.name} gauge`);
        lines.push(`${metric.name} ${formatNumber(gauge.value())}`);
        break;
      }
      case "histogram": {
        const histogram = registry.getHistogram(metric.name);
        if (!histogram) break;
        lines.push(`# TYPE ${metric.name} histogram`);
        const snapshot = histogram.snapshot();
        const bounds = histogram.bounds();
        for (let i = 0; i < bounds.length; i++) {
          lines.push(
            `${metric.name}_bucket{le="${bounds[i]}"} ${formatNumber(snapshot.cumulative[i] ?? 0)}`,
          );
        }
        lines.push(`${metric.name}_bucket{le="+Inf"} ${formatNumber(snapshot.count)}`);
        lines.push(`${metric.name}_sum ${formatNumber(snapshot.sum)}`);
        lines.push(`${metric.name}_count ${formatNumber(snapshot.count)}`);
        break;
      }
    }
  }

  return `${lines.join("\n")}\n`;
}
