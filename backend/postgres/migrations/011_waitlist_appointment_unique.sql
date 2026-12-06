-- A scheduled appointment may satisfy only one wait-list entry.
-- A partial unique index preserves multiple unbooked/cancelled entries per patient.
CREATE UNIQUE INDEX IF NOT EXISTS appointment_waitlist_appointment_id_uq
    ON appointment_waitlist(appointment_id)
    WHERE appointment_id IS NOT NULL;
