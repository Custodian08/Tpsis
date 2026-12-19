BEGIN;

ALTER TABLE analysis_configs
  ADD COLUMN IF NOT EXISTS snapshot_status VARCHAR(16) NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS snapshot_captured_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'analysis_configs'::regclass
      AND conname = 'ck_analysis_snapshot_status'
  ) THEN
    ALTER TABLE analysis_configs ADD CONSTRAINT ck_analysis_snapshot_status CHECK (
      (snapshot_status = 'legacy' AND snapshot_captured_at IS NULL)
      OR (snapshot_status = 'complete' AND snapshot_captured_at IS NOT NULL)
    );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS analysis_client_snapshots (
  rfm_score_id INTEGER PRIMARY KEY REFERENCES rfm_scores(id) ON DELETE CASCADE,
  client_external_id VARCHAR(255) NOT NULL,
  full_name VARCHAR(255),
  email VARCHAR(255),
  phone VARCHAR(50),
  client_type VARCHAR(50),
  client_created_at TIMESTAMPTZ,
  client_updated_at TIMESTAMPTZ,
  segment_id INTEGER NOT NULL,
  segment_created_at TIMESTAMPTZ NOT NULL,
  segment_name TEXT NOT NULL,
  segment_description TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_analysis_client_snapshots_segment
  ON analysis_client_snapshots (segment_id, rfm_score_id);

CREATE TABLE IF NOT EXISTS analysis_transaction_snapshots (
  rfm_score_id INTEGER NOT NULL REFERENCES rfm_scores(id) ON DELETE CASCADE,
  source_transaction_id INTEGER NOT NULL,
  transaction_date DATE NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  items_count INTEGER NOT NULL CHECK (items_count >= 1),
  payment_method VARCHAR(50),
  PRIMARY KEY (rfm_score_id, source_transaction_id)
);

CREATE INDEX IF NOT EXISTS idx_analysis_transaction_snapshots_order
  ON analysis_transaction_snapshots (rfm_score_id, transaction_date DESC, source_transaction_id DESC);

COMMIT;
