-- A lab order may be placed by a nurse or other authorized clinical
-- staff member; the author is not necessarily a clinician/prescriber.
ALTER TABLE lab_orders
    DROP CONSTRAINT IF EXISTS lab_orders_ordered_by_fkey;

ALTER TABLE lab_orders
    ADD CONSTRAINT lab_orders_ordered_by_fkey
    FOREIGN KEY (ordered_by)
    REFERENCES app_users(id)
    ON DELETE SET NULL;
