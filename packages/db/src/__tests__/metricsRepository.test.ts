import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.hoisted(() => vi.fn());

vi.mock("../pool.js", () => ({
  pool: {
    query: mockQuery,
  },
}));

import { metricsRepository } from "../repositories/metricsRepository.js";

const bucket = {
  bucketTs: "2026-07-17T12:01:00.000Z",
  activeRooms: 3,
  socketConnections: 5,
  executionsCompleted: 2,
  executionLatencyP50: 800,
  executionLatencyP95: 2100,
  heapUsedMB: 61.5,
  eventLoopLagMs: 1.2,
};

describe("metricsRepository", () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [] });
  });

  it("insertBucket upserts by bucket timestamp and instance id", async () => {
    await metricsRepository.insertBucket(bucket, "instance-a");

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO metrics_snapshots"),
      [bucket.bucketTs, "instance-a", JSON.stringify(bucket)],
    );
    expect(mockQuery.mock.calls[0][0]).toContain("ON CONFLICT (bucket_ts, instance_id)");
  });

  it("two instances can write the same bucket and loadSince combines them", async () => {
    const table = new Map<string, unknown>();
    mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes("INSERT INTO metrics_snapshots")) {
        const [bucketTs, instanceId, data] = params;
        table.set(`${bucketTs}|${instanceId}`, JSON.parse(String(data)));
        return { rows: [] };
      }
      return { rows: [...table.values()].map((data) => ({ data })) };
    });
    const otherInstanceBucket = {
      ...bucket,
      activeRooms: 1,
      socketConnections: 2,
      executionsCompleted: 4,
      executionLatencyP50: 900,
      executionLatencyP95: 1500,
      heapUsedMB: 40,
      eventLoopLagMs: 3.4,
    };

    await metricsRepository.insertBucket(bucket, "instance-a");
    await metricsRepository.insertBucket(otherInstanceBucket, "instance-b");
    const result = await metricsRepository.loadSince(new Date("2026-07-16T12:00:00.000Z"));

    expect(table.size).toBe(2);
    expect(result).toEqual([
      {
        bucketTs: bucket.bucketTs,
        activeRooms: 4,
        socketConnections: 7,
        executionsCompleted: 6,
        executionLatencyP50: 900,
        executionLatencyP95: 2100,
        heapUsedMB: 101.5,
        eventLoopLagMs: 3.4,
      },
    ]);
  });

  it("loadSince returns buckets ordered oldest first", async () => {
    mockQuery.mockResolvedValue({
      rows: [{ data: bucket }],
    });

    const result = await metricsRepository.loadSince(new Date("2026-07-16T12:00:00.000Z"));

    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining("WHERE bucket_ts >= $1"), [
      new Date("2026-07-16T12:00:00.000Z"),
    ]);
    expect(mockQuery.mock.calls[0][0]).toContain("ORDER BY bucket_ts ASC");
    expect(result).toEqual([bucket]);
  });

  it("loadSince skips malformed rows", async () => {
    mockQuery.mockResolvedValue({
      rows: [{ data: bucket }, { data: { junk: true } }],
    });

    const result = await metricsRepository.loadSince(new Date());

    expect(result).toEqual([bucket]);
  });

  it("pruneOlderThan deletes old rows", async () => {
    await metricsRepository.pruneOlderThan(new Date("2026-07-10T00:00:00.000Z"));

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM metrics_snapshots"),
      [new Date("2026-07-10T00:00:00.000Z")],
    );
  });
});
