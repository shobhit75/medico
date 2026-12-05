-- Relational mappings for timeline, staff notification and weekly schedule workflows.
-- User-supplied Clerk IDs are resolved to app_users.id UUIDs by a reviewed ETL.
CREATE TABLE IF NOT EXISTS doctor_availability (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    clinician_id UUID NOT NULL REFERENCES clinicians(user_id) ON DELETE RESTRICT,
    weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    start_time TIME NOT NULL,
    end_time TIME NOT NULL,
    slot_minutes SMALLINT NOT NULL DEFAULT 30
      CHECK (slot_minutes BETWEEN 10 AND 240 AND (60 % slot_minutes = 0 OR slot_minutes IN (90,120,180,240))),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (clinician_id, weekday),
    CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS doctor_availability_active_weekday_idx
    ON doctor_availability(weekday, active);

CREATE TABLE IF NOT EXISTS patient_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    event_type VARCHAR(32) NOT NULL,
    content TEXT NOT NULL,
    author_id UUID REFERENCES app_users(id) ON DELETE SET NULL,
    author_name VARCHAR(160) NOT NULL DEFAULT '',
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_events_patient_time_idx
    ON patient_events(patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    kind VARCHAR(80) NOT NULL,
    title VARCHAR(120) NOT NULL,
    message VARCHAR(300) NOT NULL,
    link VARCHAR(300) NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS user_notifications_unread_idx
    ON user_notifications(user_id, created_at DESC)
    WHERE read_at IS NULL;

ALTER TABLE audit_events
    ADD COLUMN IF NOT EXISTS actor_name VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE audit_events
    ADD COLUMN IF NOT EXISTS actor_role VARCHAR(32) NOT NULL DEFAULT '';
