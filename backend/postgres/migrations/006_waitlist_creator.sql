-- Preserve the staff creator for each MongoDB appointment wait-list entry.
ALTER TABLE appointment_waitlist
    ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES app_users(id) ON DELETE SET NULL;
