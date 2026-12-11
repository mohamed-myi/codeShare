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

  it("insertBucket upserts by bucket timestamp", async () => {
    await metricsRepository.insertBucket(bucket);

    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO metrics_snapshots"),
      [bucket.bucketTs, JSON.stringify(bucket)],
    );
    expect(mockQuery.mock.calls[0][0]).toContain("ON CONFLICT (bucket_ts)");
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
