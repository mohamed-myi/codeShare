import { describe, expect, it } from "vitest";
import type { StatusResponse } from "../types.js";
import { statusResponseSchema } from "../validation.js";

const validSnapshot = {
  timestamp: "2026-07-17T12:00:00.000Z",
  activeRooms: 3,
  socketConnections: 5,
  yjsConnections: 4,
  executionsToday: 42,
  executionLatency: { p50: 850, p95: 2100, p99: 4200, count: 42 },
  heapUsedMB: 61.2,
  rssMB: 130.4,
  eventLoopLagMs: 1.4,
};

const validResponse: StatusResponse = {
  status: "ok",
  uptimeSeconds: 86_400,
  version: "abc1234",
  startedAt: "2026-07-16T12:00:00.000Z",
  current: validSnapshot,
  dependencies: [
    { name: "judge0", circuitState: "closed", available: true },
    { name: "openai", circuitState: "closed", available: true },
  ],
  counters: {
    roomsCreatedToday: 12,
    hintsDeliveredToday: 4,
    interviewerInterventionsToday: 9,
    scorecardsGeneratedToday: 2,
    rateLimitRejectionsToday: 1,
  },
  history: [
    {
      bucketTs: "2026-07-17T11:59:00.000Z",
      activeRooms: 3,
      socketConnections: 5,
      executionsCompleted: 2,
      executionLatencyP50: 900,
      executionLatencyP95: 2000,
      heapUsedMB: 60.1,
      eventLoopLagMs: 1.2,
    },
  ],
};

describe("statusResponseSchema", () => {
  it("accepts a full status response", () => {
    expect(statusResponseSchema.safeParse(validResponse).success).toBe(true);
  });

  it("accepts empty history and missing optional latency percentiles", () => {
    const response = {
      ...validResponse,
      history: [],
      current: { ...validSnapshot, executionLatency: null },
    };
    expect(statusResponseSchema.safeParse(response).success).toBe(true);
  });

  it("rejects unknown dependency circuit states", () => {
    const response = {
      ...validResponse,
      dependencies: [{ name: "judge0", circuitState: "melted", available: false }],
    };
    expect(statusResponseSchema.safeParse(response).success).toBe(false);
  });

  it("rejects negative uptime", () => {
    expect(statusResponseSchema.safeParse({ ...validResponse, uptimeSeconds: -1 }).success).toBe(
      false,
    );
  });
});
