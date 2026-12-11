ALTER TABLE metrics_snapshots
  ADD COLUMN IF NOT EXISTS instance_id TEXT NOT NULL DEFAULT 'default';

-- The default only backfills existing rows; new writes must name an instance.
ALTER TABLE metrics_snapshots
  ALTER COLUMN instance_id DROP DEFAULT;

ALTER TABLE metrics_snapshots
  DROP CONSTRAINT IF EXISTS metrics_snapshots_pkey;

ALTER TABLE metrics_snapshots
  ADD CONSTRAINT metrics_snapshots_pkey PRIMARY KEY (bucket_ts, instance_id);
