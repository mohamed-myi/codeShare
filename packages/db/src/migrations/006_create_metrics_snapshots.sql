CREATE TABLE IF NOT EXISTS metrics_snapshots (
  bucket_ts  TIMESTAMPTZ PRIMARY KEY,
  data       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_metrics_snapshots_created_at
  ON metrics_snapshots (created_at);
