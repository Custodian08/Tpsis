BEGIN;

CREATE TABLE public.import_batches (
  id SERIAL PRIMARY KEY,
  owner_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  format VARCHAR(4) NOT NULL CHECK (format IN ('csv', 'xls', 'xlsx')),
  status VARCHAR(8) NOT NULL CHECK (status IN ('success', 'rejected', 'failure')),
  rows_in_file INTEGER CHECK (rows_in_file >= 0),
  transactions_imported INTEGER NOT NULL DEFAULT 0 CHECK (transactions_imported >= 0),
  duplicate_rows INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_rows >= 0),
  conflict_rows INTEGER NOT NULL DEFAULT 0 CHECK (conflict_rows >= 0)
);

CREATE INDEX idx_import_batches_history ON public.import_batches(owner_user_id, created_at DESC, id DESC);

ALTER TABLE public.transactions
  ADD COLUMN transaction_status VARCHAR(9),
  ADD COLUMN import_batch_id INTEGER REFERENCES public.import_batches(id) ON DELETE SET NULL,
  ADD CONSTRAINT ck_transactions_status_amount CHECK (
    transaction_status IS NULL OR transaction_status = 'cancelled'
    OR (transaction_status = 'sale' AND amount >= 0)
    OR (transaction_status = 'refund' AND amount <= 0)
  );

CREATE INDEX idx_transactions_import_batch_id ON public.transactions(import_batch_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rfm_studio_runtime') THEN
    GRANT SELECT, INSERT ON public.import_batches TO rfm_studio_runtime;
    GRANT USAGE ON SEQUENCE public.import_batches_id_seq TO rfm_studio_runtime;
  END IF;
END
$$;

COMMIT;
