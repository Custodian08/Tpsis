-- Historical purchases have no external ID. Leave them eligible for normal reads.
BEGIN;

ALTER TABLE public.transactions
  ADD COLUMN import_owner_user_id INTEGER,
  ADD COLUMN external_transaction_id VARCHAR(255);

ALTER TABLE public.clients
  ADD CONSTRAINT uq_clients_import_owner_id UNIQUE (owner_user_id, id);

ALTER TABLE public.transactions
  ADD CONSTRAINT ck_transactions_import_identity CHECK (
    (import_owner_user_id IS NULL AND external_transaction_id IS NULL)
    OR (import_owner_user_id IS NOT NULL AND external_transaction_id IS NOT NULL
        AND external_transaction_id <> '')
  ),
  ADD CONSTRAINT fk_transactions_import_owner_client
    FOREIGN KEY (import_owner_user_id, client_id)
    REFERENCES public.clients (owner_user_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT uq_transactions_import_identity
    UNIQUE (import_owner_user_id, external_transaction_id);

COMMIT;
