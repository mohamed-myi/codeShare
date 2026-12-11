import type { StatusHistoryBucket } from "@codeshare/shared";

/** Merge buckets from several instances into one bucket per timestamp, oldest first. */
export function combineBuckets(buckets: readonly StatusHistoryBucket[]): StatusHistoryBucket[] {
  const byTimestamp = new Map<string, StatusHistoryBucket>();
  for (const bucket of buckets) {
    const existing = byTimestamp.get(bucket.bucketTs);
    byTimestamp.set(bucket.bucketTs, existing ? mergeBuckets(existing, bucket) : { ...bucket });
  }
  return [...byTimestamp.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs));
}

function mergeBuckets(a: StatusHistoryBucket, b: StatusHistoryBucket): StatusHistoryBucket {
  return {
    bucketTs: a.bucketTs,
    activeRooms: a.activeRooms + b.activeRooms,
    socketConnections: a.socketConnections + b.socketConnections,
    executionsCompleted: a.executionsCompleted + b.executionsCompleted,
    // Percentiles and lag can't be added, so keep the worst.
    executionLatencyP50: maxOrNull(a.executionLatencyP50, b.executionLatencyP50),
    executionLatencyP95: maxOrNull(a.executionLatencyP95, b.executionLatencyP95),
    // Round to the gauge's 2 decimals to drop float noise.
    heapUsedMB: Math.round((a.heapUsedMB + b.heapUsedMB) * 100) / 100,
    eventLoopLagMs: Math.max(a.eventLoopLagMs, b.eventLoopLagMs),
  };
}

function maxOrNull(a: number | null, b: number | null): number | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  return Math.max(a, b);
}
