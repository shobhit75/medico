-- Strengthen appointment scheduling and lifecycle invariants in PostgreSQL.
-- Requires btree_gist, included in the PostgreSQL 16 CI image.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Half-open ranges permit adjacent bookings but block all active overlaps.
ALTER TABLE appointments
  ADD CONSTRAINT appointments_no_overlapping_active_periods
  EXCLUDE USING gist (
    clinician_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  )
  WHERE (
    clinician_id IS NOT NULL
    AND status IN ('scheduled', 'checked_in', 'in_consultation')
  );

CREATE OR REPLACE FUNCTION medicore_validate_appointment_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (
       (OLD.status = 'scheduled' AND NEW.status IN ('checked_in', 'cancelled', 'no_show'))
       OR (OLD.status = 'checked_in' AND NEW.status IN ('in_consultation', 'cancelled'))
       OR (OLD.status = 'in_consultation' AND NEW.status = 'completed')
     )
  THEN
    RAISE EXCEPTION 'Invalid appointment transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION medicore_record_appointment_status()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO appointment_status_history(appointment_id, from_status, to_status)
      VALUES (NEW.id, NULL, NEW.status);
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO appointment_status_history(appointment_id, from_status, to_status)
      VALUES (NEW.id, OLD.status, NEW.status);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_validate_transition ON appointments;
CREATE TRIGGER appointments_validate_transition
  BEFORE UPDATE OF status ON appointments
  FOR EACH ROW EXECUTE FUNCTION medicore_validate_appointment_transition();

DROP TRIGGER IF EXISTS appointments_record_status_history ON appointments;
CREATE TRIGGER appointments_record_status_history
  AFTER INSERT OR UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION medicore_record_appointment_status();
