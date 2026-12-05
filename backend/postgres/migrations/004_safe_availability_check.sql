-- Make the availability slot check safe for invalid zero values.
-- The prior table-level check used modulo directly; NULLIF prevents division by zero
-- while the range constraint still rejects zero and negative slot lengths.
ALTER TABLE doctor_availability
    DROP CONSTRAINT IF EXISTS doctor_availability_slot_minutes_check;

ALTER TABLE doctor_availability
    ADD CONSTRAINT doctor_availability_slot_minutes_check
    CHECK (
        slot_minutes BETWEEN 10 AND 240
        AND (
            mod(60, NULLIF(slot_minutes, 0)) = 0
            OR slot_minutes IN (90, 120, 180, 240)
        )
    );
