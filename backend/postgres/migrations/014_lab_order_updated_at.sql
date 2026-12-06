-- Track the latest lab-order state change without overloading created_at.
ALTER TABLE lab_orders
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
