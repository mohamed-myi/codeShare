import { metricsRegistry } from "../../lib/metrics/registry.js";
import { createMetricsSampler } from "../../lib/metrics/sampler.js";
import type { StatusRouteDeps } from "../../routes/status.js";

export function createStatusRouteDeps(overrides?: Partial<StatusRouteDeps>): StatusRouteDeps {
  return {
    sampler: createMetricsSampler({ registry: metricsRegistry, intervalMs: 60_000 }),
    loadHistory: async () => [],
    historyRefreshMs: 60_000,
    version: "test-sha",
    startedAt: new Date("2026-07-17T00:00:00.000Z"),
    getDependencyStates: () => [],
    ...overrides,
  };
}
