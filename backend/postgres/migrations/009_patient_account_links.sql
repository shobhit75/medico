-- Add explicit patient-portal identity links without enabling portal access yet.
-- Links are provisioned only by a future, separately authorized account-linking flow.
INSERT INTO roles(code, description)
VALUES ('patient', 'Patient portal account')
ON CONFLICT (code) DO UPDATE
SET description = EXCLUDED.description;

CREATE TABLE IF NOT EXISTS patient_account_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
    linked_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ,
    CHECK (linked_by IS NULL OR linked_by <> user_id),
    CHECK (revoked_at IS NULL OR revoked_at >= linked_at)
);

-- Retain revoked links for audit/history while allowing a patient or portal
-- account to be re-linked after an authorized revocation.
CREATE UNIQUE INDEX IF NOT EXISTS patient_account_links_one_active_patient_uq
    ON patient_account_links(patient_id)
    WHERE revoked_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS patient_account_links_one_active_user_uq
    ON patient_account_links(user_id)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS patient_account_links_patient_history_idx
    ON patient_account_links(patient_id, linked_at DESC);

CREATE INDEX IF NOT EXISTS patient_account_links_user_history_idx
    ON patient_account_links(user_id, linked_at DESC);
