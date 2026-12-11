import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQuery = vi.hoisted(() => vi.fn());

vi.mock("../pool.js", () => ({
  pool: {
    query: mockQuery,
  },
}));

import { METRICS_QUERY_TIMEOUT_MS, metricsRepository } from "../repositories/metricsRepository.js";

interface QueryConfigArg {
  text: string;
  values: unknown[];
  query_timeout?: number;
}

function queryConfig(callIndex: number): QueryConfigArg {
  return mockQuery.mock.calls[callIndex]?.[0] as QueryConfigArg;
}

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
      expect.objectContaining({
        text: expect.stringContaining("INSERT INTO metrics_snapshots"),
        values: [bucket.bucketTs, "instance-a", JSON.stringify(bucket)],
      }),
    );
    expect(queryConfig(0).text).toContain("ON CONFLICT (bucket_ts, instance_id)");
  });

  it("two instances can write the same bucket and loadSince combines them", async () => {
    const table = new Map<string, unknown>();
    mockQuery.mockImplementation(async ({ text, values }: QueryConfigArg) => {
      if (text.includes("INSERT INTO metrics_snapshots")) {
        const [bucketTs, instanceId, data] = values;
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

    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("WHERE bucket_ts >= $1"),
        values: [new Date("2026-07-16T12:00:00.000Z")],
      }),
    );
    expect(queryConfig(0).text).toContain("ORDER BY bucket_ts ASC");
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
      expect.objectContaining({
        text: expect.stringContaining("DELETE FROM metrics_snapshots"),
        values: [new Date("2026-07-10T00:00:00.000Z")],
      }),
    );
  });

  it("gives every metrics query a timeout so a blocked query frees its connection", async () => {
    await metricsRepository.insertBucket(bucket, "instance-a");
    await metricsRepository.pruneOlderThan(new Date("2026-07-10T00:00:00.000Z"));
    await metricsRepository.loadSince(new Date("2026-07-16T12:00:00.000Z"));

    expect(METRICS_QUERY_TIMEOUT_MS).toBeGreaterThan(0);
    expect(mockQuery).toHaveBeenCalledTimes(3);
    for (const call of mockQuery.mock.calls) {
      expect(call[0]).toMatchObject({ query_timeout: METRICS_QUERY_TIMEOUT_MS });
    }
  });
});
