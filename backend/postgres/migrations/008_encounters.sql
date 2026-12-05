-- Add the encounter domain entity to the relational target.
-- The current MongoDB application has no direct encounters collection; no rows are synthesized.
CREATE TABLE IF NOT EXISTS encounters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    appointment_id UUID UNIQUE REFERENCES appointments(id) ON DELETE RESTRICT,
    clinician_id UUID REFERENCES clinicians(user_id) ON DELETE RESTRICT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ,
    clinical_summary TEXT NOT NULL DEFAULT '',
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS encounters_patient_started_idx
    ON encounters(patient_id, started_at DESC);
