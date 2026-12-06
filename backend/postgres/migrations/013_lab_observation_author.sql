-- Preserve the authenticated staff identity that entered each lab result.
ALTER TABLE lab_observations
    ADD COLUMN IF NOT EXISTS observed_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS observed_by_name VARCHAR(160) NOT NULL DEFAULT '';
