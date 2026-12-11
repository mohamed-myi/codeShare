ALTER TABLE metrics_snapshots
  ADD COLUMN IF NOT EXISTS instance_id TEXT NOT NULL DEFAULT 'default';

ALTER TABLE metrics_snapshots
  DROP CONSTRAINT IF EXISTS metrics_snapshots_pkey;

ALTER TABLE metrics_snapshots
  ADD CONSTRAINT metrics_snapshots_pkey PRIMARY KEY (bucket_ts, instance_id);
