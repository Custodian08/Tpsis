-- Widen aggregate monetary amounts to accommodate 100,000 transactions
-- of up to +/-99,999,999.99 each. Keep individual transaction limits unchanged.
-- Run after migration 004 only, with a verified backup, before deploying code.
BEGIN;

ALTER TABLE rfm_scores
  ALTER COLUMN monetary_value TYPE NUMERIC(15, 2);

ALTER TABLE segments
  ALTER COLUMN avg_monetary TYPE NUMERIC(15, 2);

COMMIT;
