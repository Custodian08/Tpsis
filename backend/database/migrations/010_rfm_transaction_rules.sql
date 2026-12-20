BEGIN;

ALTER TABLE public.analysis_configs
  ADD COLUMN transaction_rules_version VARCHAR(50) NOT NULL DEFAULT 'legacy-signed-v1',
  ADD CONSTRAINT ck_analysis_transaction_rules_version
    CHECK (transaction_rules_version IN ('legacy-signed-v1', 'transaction-status-v1'));

ALTER TABLE public.analysis_transaction_snapshots
  ADD COLUMN transaction_status VARCHAR(16),
  ADD COLUMN import_batch_id INTEGER,
  ADD CONSTRAINT ck_analysis_snapshot_transaction_status
    CHECK (transaction_status IS NULL OR transaction_status IN ('sale', 'refund'));

COMMIT;
