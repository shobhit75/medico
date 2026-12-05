"""Integration checks against the PostgreSQL schema provisioned by CI."""
import os
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
import pytest
from psycopg.errors import CheckViolation, ExclusionViolation, ForeignKeyViolation

DATABASE_URL = os.getenv("DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="DATABASE_URL is not configured")


def test_migrations_install_constraints_and_triggers():
    with psycopg.connect(DATABASE_URL) as conn:
        constraints = {
            row[0] for row in conn.execute(
                "SELECT conname FROM pg_constraint "
                "WHERE conname='appointments_no_overlapping_active_periods'"
            ).fetchall()
        }
        assert "appointments_no_overlapping_active_periods" in constraints
        required_tables = {"doctor_availability", "patient_events", "user_notifications"}
        present_tables = {
            row[0] for row in conn.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema='public'"
            ).fetchall()
        }
        assert required_tables <= present_tables
        triggers = {
            row[0] for row in conn.execute(
                "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal "
                "AND tgname IN ('appointments_validate_transition','appointments_record_status_history')"
            ).fetchall()
        }
        assert triggers == {"appointments_validate_transition", "appointments_record_status_history"}
        assert conn.execute("SELECT count(*) FROM schema_migrations").fetchone()[0] >= 3


def test_postgres_rejects_overlapping_slots_and_invalid_transitions():
    user_id, patient_id = uuid.uuid4(), uuid.uuid4()
    appointment_id, overlap_id = uuid.uuid4(), uuid.uuid4()
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"
    now = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=3)

    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_id, f"ci-{user_id}", "CI synthetic user", "ci@example.invalid"),
                )
                conn.execute("INSERT INTO clinicians(user_id) VALUES(%s)", (user_id,))
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,assigned_clinician,created_by) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Synthetic Patient", "1990-01-01", "unknown", user_id, user_id),
                )
                conn.execute(
                    "INSERT INTO appointments(id,patient_id,clinician_id,starts_at,ends_at,created_by) "
                    "VALUES(%s,%s,%s,%s,%s,%s)",
                    (appointment_id, patient_id, user_id, now, now + timedelta(minutes=30), user_id),
                )
                with pytest.raises(ExclusionViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO appointments(id,patient_id,clinician_id,starts_at,ends_at,created_by) "
                            "VALUES(%s,%s,%s,%s,%s,%s)",
                            (overlap_id, patient_id, user_id, now + timedelta(minutes=15),
                             now + timedelta(minutes=45), user_id),
                        )
                with pytest.raises(CheckViolation):
                    with conn.transaction():
                        conn.execute(
                            "UPDATE appointments SET status='completed' WHERE id=%s", (appointment_id,)
                        )
                conn.execute("UPDATE appointments SET status='checked_in' WHERE id=%s", (appointment_id,))
                history = conn.execute(
                    "SELECT from_status,to_status FROM appointment_status_history "
                    "WHERE appointment_id=%s ORDER BY id", (appointment_id,)
                ).fetchall()
                assert history == [(None, "scheduled"), ("scheduled", "checked_in")]
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM appointment_status_history WHERE appointment_id IN (%s,%s)", (appointment_id, overlap_id))
                conn.execute("DELETE FROM appointments WHERE id IN (%s,%s)", (appointment_id, overlap_id))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))
                conn.execute("DELETE FROM clinicians WHERE user_id=%s", (user_id,))
                conn.execute("DELETE FROM app_users WHERE id=%s", (user_id,))



def test_postgres_enforces_foreign_keys_invoice_bounds_and_generated_line_totals():
    user_id, patient_id, bad_clinician_id, invoice_id = (
        uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    )
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"

    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_id, f"invoice-ci-{user_id}", "CI Billing User", "billing-ci@example.invalid"),
                )
                with pytest.raises(ForeignKeyViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,assigned_clinician,created_by) "
                            "VALUES(%s,%s,%s,%s,%s,%s,%s)",
                            (uuid.uuid4(), f"TEST-{uuid.uuid4().hex[:12]}", "Missing Clinician",
                             "1990-01-01", "unknown", bad_clinician_id, user_id),
                        )
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) "
                    "VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Invoice Patient", "1990-01-01", "unknown", user_id),
                )
                conn.execute(
                    "INSERT INTO invoices(id,patient_id,currency,total_minor,paid_minor,status) "
                    "VALUES(%s,%s,'INR',100,0,'issued')",
                    (invoice_id, patient_id),
                )
                line_id = uuid.uuid4()
                conn.execute(
                    "INSERT INTO invoice_lines(id,invoice_id,description,quantity,unit_price_minor) "
                    "VALUES(%s,%s,'Synthetic consultation',2,50)",
                    (line_id, invoice_id),
                )
                calculated = conn.execute(
                    "SELECT line_total_minor FROM invoice_lines WHERE id=%s", (line_id,)
                ).fetchone()[0]
                assert calculated == 100
                with pytest.raises(CheckViolation):
                    with conn.transaction():
                        conn.execute(
                            "UPDATE invoices SET paid_minor=101,status='part_paid' WHERE id=%s",
                            (invoice_id,),
                        )
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM invoice_lines WHERE invoice_id=%s", (invoice_id,))
                conn.execute("DELETE FROM invoices WHERE id=%s", (invoice_id,))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))
                conn.execute("DELETE FROM app_users WHERE id=%s", (user_id,))
