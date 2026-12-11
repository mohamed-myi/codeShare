import type { StatusHistoryBucket } from "@codeshare/shared";
import { statusResponseSchema } from "@codeshare/shared";
import type { QueryConfig } from "pg";
import { combineBuckets } from "../lib/combineBuckets.js";
import { pool } from "../pool.js";

export const METRICS_QUERY_TIMEOUT_MS = 5_000;

// Reuse the shared history-bucket shape for row validation so malformed or
// legacy rows are skipped instead of poisoning the status page.
const bucketSchema = statusResponseSchema.shape.history.element;

interface MetricsSnapshotRow {
  data: unknown;
}

// pg reads query_timeout per query, but @types/pg only lists it on the client config.
type TimedQueryConfig = QueryConfig<unknown[]> & { query_timeout: number };

function timedQuery(text: string, values: unknown[]): TimedQueryConfig {
  return { text, values, query_timeout: METRICS_QUERY_TIMEOUT_MS };
}

export const metricsRepository = {
  async insertBucket(bucket: StatusHistoryBucket, instanceId: string): Promise<void> {
    await pool.query(
      timedQuery(
        `INSERT INTO metrics_snapshots (bucket_ts, instance_id, data)
         VALUES ($1, $2, $3)
         ON CONFLICT (bucket_ts, instance_id) DO UPDATE SET data = EXCLUDED.data`,
        [bucket.bucketTs, instanceId, JSON.stringify(bucket)],
      ),
    );
  },

  /** Load buckets since a time, with all instances combined into one bucket per timestamp. */
  async loadSince(since: Date): Promise<StatusHistoryBucket[]> {
    const { rows } = await pool.query<MetricsSnapshotRow>(
      timedQuery(
        `SELECT data FROM metrics_snapshots
         WHERE bucket_ts >= $1
         ORDER BY bucket_ts ASC`,
        [since],
      ),
    );

    const buckets: StatusHistoryBucket[] = [];
    for (const row of rows) {
      const parsed = bucketSchema.safeParse(row.data);
      if (parsed.success) {
        buckets.push(parsed.data);
      }
    }
    return combineBuckets(buckets);
  },

  async pruneOlderThan(cutoff: Date): Promise<void> {
    await pool.query(timedQuery(`DELETE FROM metrics_snapshots WHERE bucket_ts < $1`, [cutoff]));
  },
};
