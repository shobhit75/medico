-- Idempotency for externally retried payment-recording requests.
-- A request key can be used for one payment only; repeated use is resolved by
-- the Express API against the original invoice, amount, method and reference.
ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS idempotency_key UUID;

CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key_uq
    ON payments(idempotency_key)
    WHERE idempotency_key IS NOT NULL;
