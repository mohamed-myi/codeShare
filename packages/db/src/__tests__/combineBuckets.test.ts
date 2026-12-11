import type { StatusHistoryBucket } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { combineBuckets } from "../lib/combineBuckets.js";

function makeBucket(overrides: Partial<StatusHistoryBucket> = {}): StatusHistoryBucket {
  return {
    bucketTs: "2026-07-17T12:01:00.000Z",
    activeRooms: 3,
    socketConnections: 5,
    executionsCompleted: 2,
    executionLatencyP50: 800,
    executionLatencyP95: 2100,
    heapUsedMB: 61.1,
    eventLoopLagMs: 1.2,
    ...overrides,
  };
}

describe("combineBuckets", () => {
  it("returns an empty list for no buckets", () => {
    expect(combineBuckets([])).toEqual([]);
  });

  it("passes a single instance bucket through unchanged", () => {
    const bucket = makeBucket();

    expect(combineBuckets([bucket])).toEqual([bucket]);
  });

  it("sums additive values and keeps the max latency and lag per bucket", () => {
    const a = makeBucket();
    const b = makeBucket({
      activeRooms: 1,
      socketConnections: 2,
      executionsCompleted: 4,
      executionLatencyP50: 600,
      executionLatencyP95: 3000,
      heapUsedMB: 50.2,
      eventLoopLagMs: 4.5,
    });

    expect(combineBuckets([a, b])).toEqual([
      {
        bucketTs: "2026-07-17T12:01:00.000Z",
        activeRooms: 4,
        socketConnections: 7,
        executionsCompleted: 6,
        executionLatencyP50: 800,
        executionLatencyP95: 3000,
        heapUsedMB: 111.3,
        eventLoopLagMs: 4.5,
      },
    ]);
  });

  it("ignores a null latency when another instance has one", () => {
    const idle = makeBucket({ executionLatencyP50: null, executionLatencyP95: null });
    const busy = makeBucket({ executionLatencyP50: 700, executionLatencyP95: 900 });

    const [combined] = combineBuckets([idle, busy]);

    expect(combined?.executionLatencyP50).toBe(700);
    expect(combined?.executionLatencyP95).toBe(900);
  });

  it("keeps latency null when every instance has none", () => {
    const idle = makeBucket({ executionLatencyP50: null, executionLatencyP95: null });

    const [combined] = combineBuckets([idle, { ...idle }]);

    expect(combined?.executionLatencyP50).toBeNull();
    expect(combined?.executionLatencyP95).toBeNull();
  });

  it("keeps separate buckets apart and orders them oldest first", () => {
    const later = makeBucket({ bucketTs: "2026-07-17T12:02:00.000Z", activeRooms: 9 });
    const earlierA = makeBucket({ activeRooms: 1 });
    const earlierB = makeBucket({ activeRooms: 2 });

    const result = combineBuckets([later, earlierA, earlierB]);

    expect(result.map((bucket) => [bucket.bucketTs, bucket.activeRooms])).toEqual([
      ["2026-07-17T12:01:00.000Z", 3],
      ["2026-07-17T12:02:00.000Z", 9],
    ]);
  });

  it("does not change the input buckets", () => {
    const a = makeBucket();
    const b = makeBucket();

    combineBuckets([a, b]);

    expect(a).toEqual(makeBucket());
  });
});
