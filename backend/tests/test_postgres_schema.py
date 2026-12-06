"""Integration checks against the PostgreSQL schema provisioned by CI."""
import os
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
from postgres.preflight import _target_schema_report
import pytest
from psycopg.errors import CheckViolation, ExclusionViolation, ForeignKeyViolation, UniqueViolation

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
        required_tables = {"doctor_availability", "patient_events", "user_notifications", "departments", "wards", "beds", "encounters", "patient_account_links", "lab_observations", "payments"}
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
        assert conn.execute("SELECT count(*) FROM schema_migrations").fetchone()[0] >= 15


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



def test_postgres_workflow_tables_and_availability_constraints():
    user_id, patient_id = uuid.uuid4(), uuid.uuid4()
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"
    availability_id, event_id, notification_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_id, f"workflow-ci-{user_id}", "CI Workflow User", "workflow-ci@example.invalid"),
                )
                conn.execute("INSERT INTO clinicians(user_id) VALUES(%s)", (user_id,))
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) "
                    "VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Workflow Patient", "1990-01-01", "unknown", user_id),
                )
                conn.execute(
                    "INSERT INTO doctor_availability(id,clinician_id,weekday,start_time,end_time,slot_minutes) "
                    "VALUES(%s,%s,1,'09:00','17:00',30)",
                    (availability_id, user_id),
                )
                with pytest.raises(CheckViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO doctor_availability(clinician_id,weekday,start_time,end_time,slot_minutes) "
                            "VALUES(%s,2,'09:00','17:00',0)",
                            (user_id,),
                        )
                with pytest.raises(CheckViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO doctor_availability(clinician_id,weekday,start_time,end_time,slot_minutes) "
                            "VALUES(%s,3,'17:00','09:00',30)",
                            (user_id,),
                        )
                conn.execute(
                    "INSERT INTO patient_events(id,patient_id,event_type,content,author_id,author_name) "
                    "VALUES(%s,%s,'note','Synthetic timeline event',%s,'CI Workflow User')",
                    (event_id, patient_id, user_id),
                )
                conn.execute(
                    "INSERT INTO user_notifications(id,user_id,kind,title,message) "
                    "VALUES(%s,%s,'test','Synthetic notice','CI workflow check')",
                    (notification_id, user_id),
                )
                assert conn.execute("SELECT count(*) FROM patient_events WHERE id=%s", (event_id,)).fetchone()[0] == 1
                assert conn.execute("SELECT count(*) FROM user_notifications WHERE id=%s", (notification_id,)).fetchone()[0] == 1
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM user_notifications WHERE id=%s", (notification_id,))
                conn.execute("DELETE FROM patient_events WHERE id=%s", (event_id,))
                conn.execute("DELETE FROM doctor_availability WHERE id=%s", (availability_id,))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))
                conn.execute("DELETE FROM clinicians WHERE user_id=%s", (user_id,))
                conn.execute("DELETE FROM app_users WHERE id=%s", (user_id,))



def test_postgres_preserves_department_ward_description_and_bed_category():
    department_id, ward_id, bed_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO departments(id,code,name,description) VALUES(%s,'CI-DEPT','CI Department','Synthetic department description')",
                    (department_id,),
                )
                conn.execute(
                    "INSERT INTO wards(id,department_id,code,name,description) VALUES(%s,%s,'CI-WARD','CI Ward','Synthetic ward description')",
                    (ward_id, department_id),
                )
                conn.execute(
                    "INSERT INTO beds(id,ward_id,code,category) VALUES(%s,%s,'CI-BED','icu')",
                    (bed_id, ward_id),
                )
                rows = conn.execute(
                    "SELECT d.description,w.description,b.category FROM departments d "
                    "JOIN wards w ON w.department_id=d.id JOIN beds b ON b.ward_id=w.id "
                    "WHERE b.id=%s",
                    (bed_id,),
                ).fetchone()
                assert rows == ("Synthetic department description", "Synthetic ward description", "icu")
                with pytest.raises(CheckViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO beds(ward_id,code,category) VALUES(%s,'CI-BAD','unsupported')",
                            (ward_id,),
                        )
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM beds WHERE id=%s", (bed_id,))
                conn.execute("DELETE FROM wards WHERE id=%s", (ward_id,))
                conn.execute("DELETE FROM departments WHERE id=%s", (department_id,))


def test_preflight_requires_relational_tables_and_source_parity_columns():
    report = _target_schema_report(DATABASE_URL)
    assert report["ready"] is True, f"PostgreSQL preflight metadata: {report}"
    assert report["missing_tables"] == []
    assert report["missing_columns"] == {}
    assert report["applied_migrations"] >= 15



def test_encounters_require_valid_patient_and_appointment_references():
    user_id, patient_id, appointment_id, encounter_id = (
        uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    )
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"
    now = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=3)
    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_id, f"encounter-ci-{user_id}", "CI Encounter Clinician", "encounter-ci@example.invalid"),
                )
                conn.execute("INSERT INTO clinicians(user_id) VALUES(%s)", (user_id,))
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) "
                    "VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Encounter Patient", "1990-01-01", "unknown", user_id),
                )
                conn.execute(
                    "INSERT INTO appointments(id,patient_id,clinician_id,starts_at,ends_at,created_by) "
                    "VALUES(%s,%s,%s,%s,%s,%s)",
                    (appointment_id, patient_id, user_id, now, now + timedelta(minutes=30), user_id),
                )
                conn.execute(
                    "INSERT INTO encounters(id,patient_id,appointment_id,clinician_id,started_at,clinical_summary) "
                    "VALUES(%s,%s,%s,%s,%s,'Synthetic encounter summary')",
                    (encounter_id, patient_id, appointment_id, user_id, now),
                )
                assert conn.execute(
                    "SELECT count(*) FROM encounters WHERE id=%s AND patient_id=%s AND appointment_id=%s",
                    (encounter_id, patient_id, appointment_id),
                ).fetchone()[0] == 1
                with pytest.raises(CheckViolation):
                    with conn.transaction():
                        conn.execute(
                            "UPDATE encounters SET ended_at=started_at-interval '1 minute' WHERE id=%s",
                            (encounter_id,),
                        )
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM encounters WHERE id=%s", (encounter_id,))
                conn.execute("DELETE FROM appointment_status_history WHERE appointment_id=%s", (appointment_id,))
                conn.execute("DELETE FROM appointments WHERE id=%s", (appointment_id,))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))
                conn.execute("DELETE FROM clinicians WHERE user_id=%s", (user_id,))
                conn.execute("DELETE FROM app_users WHERE id=%s", (user_id,))

def test_patient_portal_links_enforce_one_active_patient_and_user():
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    patient_a, patient_b = uuid.uuid4(), uuid.uuid4()
    link_id = uuid.uuid4()
    mrn_a, mrn_b = f"TEST-{uuid.uuid4().hex[:12]}", f"TEST-{uuid.uuid4().hex[:12]}"

    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_a, f"portal-ci-{user_a}", "CI Portal User A", "portal-a@example.invalid"),
                )
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_b, f"portal-ci-{user_b}", "CI Portal User B", "portal-b@example.invalid"),
                )
                assert conn.execute(
                    "SELECT count(*) FROM roles WHERE code='patient'"
                ).fetchone()[0] == 1
                conn.execute(
                    "INSERT INTO user_roles(user_id,role_code) VALUES(%s,'patient'),(%s,'patient')",
                    (user_a, user_b),
                )

                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_a, mrn_a, "CI Portal Patient A", "1990-01-01", "unknown", user_a),
                )
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_b, mrn_b, "CI Portal Patient B", "1991-01-01", "unknown", user_b),
                )
                conn.execute(
                    "INSERT INTO patient_account_links(id,patient_id,user_id) VALUES(%s,%s,%s)",
                    (link_id, patient_a, user_a),
                )

                with pytest.raises(UniqueViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO patient_account_links(patient_id,user_id) VALUES(%s,%s)",
                            (patient_a, user_b),
                        )
                with pytest.raises(UniqueViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO patient_account_links(patient_id,user_id) VALUES(%s,%s)",
                            (patient_b, user_a),
                        )

                conn.execute(
                    "UPDATE patient_account_links SET revoked_at=now() WHERE id=%s",
                    (link_id,),
                )
                conn.execute(
                    "INSERT INTO patient_account_links(patient_id,user_id) VALUES(%s,%s)",
                    (patient_a, user_b),
                )
                conn.execute(
                    "INSERT INTO patient_account_links(patient_id,user_id) VALUES(%s,%s)",
                    (patient_b, user_a),
                )
                active_links = conn.execute(
                    "SELECT count(*) FROM patient_account_links WHERE revoked_at IS NULL"
                ).fetchone()[0]
                assert active_links == 2
        finally:
            with conn.transaction():
                conn.execute(
                    "DELETE FROM patient_account_links WHERE patient_id IN (%s,%s)",
                    (patient_a, patient_b),
                )
                conn.execute("DELETE FROM patients WHERE id IN (%s,%s)", (patient_a, patient_b))
                conn.execute("DELETE FROM user_roles WHERE user_id IN (%s,%s)", (user_a, user_b))
                conn.execute("DELETE FROM app_users WHERE id IN (%s,%s)", (user_a, user_b))


def test_one_appointment_cannot_fulfil_multiple_waitlist_entries():
    patient_id = uuid.uuid4()
    appointment_id = uuid.uuid4()
    waitlist_a, waitlist_b = uuid.uuid4(), uuid.uuid4()
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"
    starts_at = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=3)

    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex) "
                    "VALUES(%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Waitlist Patient", "1990-01-01", "unknown"),
                )
                conn.execute(
                    "INSERT INTO appointments(id,patient_id,starts_at,ends_at,status) "
                    "VALUES(%s,%s,%s,%s,'scheduled')",
                    (appointment_id, patient_id, starts_at, starts_at + timedelta(minutes=30)),
                )
                conn.execute(
                    "INSERT INTO appointment_waitlist(id,patient_id,requested_from,requested_until,status,appointment_id) "
                    "VALUES(%s,%s,%s,%s,'booked',%s)",
                    (waitlist_a, patient_id, starts_at, starts_at + timedelta(hours=1), appointment_id),
                )
                with pytest.raises(UniqueViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO appointment_waitlist(id,patient_id,requested_from,requested_until,status,appointment_id) "
                            "VALUES(%s,%s,%s,%s,'booked',%s)",
                            (waitlist_b, patient_id, starts_at, starts_at + timedelta(hours=1), appointment_id),
                        )
        finally:
            with conn.transaction():
                conn.execute(
                    "DELETE FROM appointment_waitlist WHERE id IN (%s,%s)",
                    (waitlist_a, waitlist_b),
                )
                # The appointment insert trigger writes an initial status-history row.
                conn.execute(
                    "DELETE FROM appointment_status_history WHERE appointment_id=%s",
                    (appointment_id,),
                )
                conn.execute("DELETE FROM appointments WHERE id=%s", (appointment_id,))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))


def test_lab_orders_accept_staff_authors_and_observations_record_the_observer():
    staff_id, patient_id, order_id, observation_id = (
        uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    )
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"

    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (staff_id, f"lab-author-ci-{staff_id}", "CI Synthetic Nurse", "nurse-ci@example.invalid"),
                )
                conn.execute(
                    "INSERT INTO user_roles(user_id,role_code) VALUES(%s,'nurse')",
                    (staff_id,),
                )
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Synthetic Lab Patient", "1990-01-01", "unknown", staff_id),
                )
                conn.execute(
                    "INSERT INTO lab_orders(id,patient_id,ordered_by,test_name,status,ordered_by_name) "
                    "VALUES(%s,%s,%s,'Synthetic glucose test','processing','CI Synthetic Nurse')",
                    (order_id, patient_id, staff_id),
                )
                conn.execute(
                    "INSERT INTO lab_observations("
                    "id,lab_order_id,code,display,value_numeric,unit_code,reference_low,reference_high,observed_by,observed_by_name"
                    ") VALUES(%s,%s,'GLU','Synthetic glucose observation',5.5,'mmol/L',3.9,6.1,%s,'CI Synthetic Nurse')",
                    (observation_id, order_id, staff_id),
                )
                row = conn.execute(
                    "SELECT lo.ordered_by, ob.observed_by, ob.value_numeric, ob.unit_code "
                    "FROM lab_orders lo JOIN lab_observations ob ON ob.lab_order_id=lo.id "
                    "WHERE lo.id=%s",
                    (order_id,),
                ).fetchone()
                assert row == (staff_id, staff_id, 5.5, "mmol/L")
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM lab_observations WHERE id=%s", (observation_id,))
                conn.execute("DELETE FROM lab_orders WHERE id=%s", (order_id,))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))
                conn.execute("DELETE FROM user_roles WHERE user_id=%s", (staff_id,))
                conn.execute("DELETE FROM app_users WHERE id=%s", (staff_id,))


def test_payment_idempotency_key_is_unique():
    user_id, patient_id, invoice_a, invoice_b = (
        uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    )
    key = uuid.uuid4()
    mrn = f"TEST-{uuid.uuid4().hex[:12]}"

    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        try:
            with conn.transaction():
                conn.execute(
                    "INSERT INTO app_users(id,external_subject,display_name,email) VALUES(%s,%s,%s,%s)",
                    (user_id, f"payment-ci-{user_id}", "CI Billing User", "billing-ci@example.invalid"),
                )
                conn.execute(
                    "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) VALUES(%s,%s,%s,%s,%s,%s)",
                    (patient_id, mrn, "CI Synthetic Billing Patient", "1990-01-01", "unknown", user_id),
                )
                conn.execute(
                    "INSERT INTO invoices(id,patient_id,currency,total_minor,status,created_by) "
                    "VALUES(%s,%s,'INR',10000,'issued',%s),(%s,%s,'INR',10000,'issued',%s)",
                    (invoice_a, patient_id, user_id, invoice_b, patient_id, user_id),
                )
                conn.execute(
                    "INSERT INTO payments(invoice_id,amount_minor,method,idempotency_key,received_by) "
                    "VALUES(%s,1000,'cash',%s,%s)",
                    (invoice_a, key, user_id),
                )
                with pytest.raises(UniqueViolation):
                    with conn.transaction():
                        conn.execute(
                            "INSERT INTO payments(invoice_id,amount_minor,method,idempotency_key,received_by) "
                            "VALUES(%s,1000,'cash',%s,%s)",
                            (invoice_b, key, user_id),
                        )
        finally:
            with conn.transaction():
                conn.execute("DELETE FROM payments WHERE invoice_id IN (%s,%s)", (invoice_a, invoice_b))
                conn.execute("DELETE FROM invoices WHERE id IN (%s,%s)", (invoice_a, invoice_b))
                conn.execute("DELETE FROM patients WHERE id=%s", (patient_id,))
                conn.execute("DELETE FROM app_users WHERE id=%s", (user_id,))

