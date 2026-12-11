import type { StatusHistoryBucket } from "@codeshare/shared";
import { statusResponseSchema } from "@codeshare/shared";
import { pool } from "../pool.js";

// Reuse the shared history-bucket shape for row validation so malformed or
// legacy rows are skipped instead of poisoning the status page.
const bucketSchema = statusResponseSchema.shape.history.element;

interface MetricsSnapshotRow {
  data: unknown;
}

export const metricsRepository = {
  async insertBucket(bucket: StatusHistoryBucket): Promise<void> {
    await pool.query(
      `INSERT INTO metrics_snapshots (bucket_ts, data)
       VALUES ($1, $2)
       ON CONFLICT (bucket_ts) DO UPDATE SET data = EXCLUDED.data`,
      [bucket.bucketTs, JSON.stringify(bucket)],
    );
  },

  async loadSince(since: Date): Promise<StatusHistoryBucket[]> {
    const { rows } = await pool.query<MetricsSnapshotRow>(
      `SELECT data FROM metrics_snapshots
       WHERE bucket_ts >= $1
       ORDER BY bucket_ts ASC`,
      [since],
    );

    const buckets: StatusHistoryBucket[] = [];
    for (const row of rows) {
      const parsed = bucketSchema.safeParse(row.data);
      if (parsed.success) {
        buckets.push(parsed.data);
      }
    }
    return buckets;
  },

  async pruneOlderThan(cutoff: Date): Promise<void> {
    await pool.query(`DELETE FROM metrics_snapshots WHERE bucket_ts < $1`, [cutoff]);
  },
};
