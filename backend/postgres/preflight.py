"""Read-only MongoDB to PostgreSQL migration preflight.

This command never writes to either database and never prints patient identifiers,
names, contact details or record content. It reports aggregate counts and issue
codes so a migration can be planned before any write-enabled ETL is approved.
"""
from __future__ import annotations

import json
import os
from collections import Counter
from datetime import date, datetime
from typing import Any, Iterable, Mapping

import psycopg
from pymongo import MongoClient

VALID_ROLES = {"admin", "doctor", "nurse", "front_desk", "lab_technician", "billing_officer"}
PATIENT_STATUSES = {"intake", "active", "discharged"}
APPOINTMENT_STATUSES = {"scheduled", "checked_in", "in_consultation", "completed", "cancelled", "no_show"}
LAB_STATUSES = {"ordered", "collected", "processing", "completed", "cancelled"}
WAITLIST_STATUSES = {"waiting", "contacted", "booked", "cancelled"}
ADMISSION_STATUSES = {"admitted", "discharged"}
INVOICE_STATUSES = {"draft", "issued", "part_paid", "paid", "void"}
CONSENT_SCOPES = {"treatment", "records", "interoperability", "analytics", "notifications"}


REQUIRED_COLUMNS = {
    "app_users": {"id", "external_subject", "display_name", "email", "active"},
    "patients": {"id", "mrn", "full_name", "date_of_birth", "sex", "phone", "email", "address", "blood_group", "allergies", "chronic_conditions", "primary_diagnosis", "urgent", "assigned_clinician", "assigned_clinician_name", "created_by", "created_by_name"},
    "appointments": {"id", "patient_id", "clinician_id", "starts_at", "ends_at", "status", "reason", "created_by_name"},
    "appointment_waitlist": {"id", "patient_id", "clinician_id", "requested_from", "requested_until", "priority", "status", "appointment_id", "created_by"},
    "doctor_availability": {"id", "clinician_id", "weekday", "start_time", "end_time", "slot_minutes", "active"},
    "patient_events": {"id", "patient_id", "event_type", "content", "author_id", "author_name", "meta", "created_at"},
    "user_notifications": {"id", "user_id", "kind", "title", "message", "link", "created_at", "read_at"},
    "prescriptions": {"id", "patient_id", "prescriber_id", "prescriber_name", "diagnosis", "status", "issued_at", "updated_at"},
    "prescription_items": {"id", "prescription_id", "medication_name", "strength", "dose", "route", "frequency", "duration_days", "quantity", "refills", "instructions"},
    "lab_orders": {"id", "patient_id", "ordered_by", "ordered_by_name", "test_name", "specimen", "priority", "status", "notes", "created_at", "completed_at"},
    "admissions": {"id", "patient_id", "bed_id", "diagnosis", "notes", "status", "admitted_by", "discharged_by", "ward_label", "bed_label"},
    "invoices": {"id", "patient_id", "currency", "total_minor", "paid_minor", "status", "due_date", "notes", "created_by", "created_by_name"},
    "payments": {"id", "invoice_id", "amount_minor", "method", "provider_reference", "received_by", "received_by_name", "received_at"},
    "patient_consents": {"id", "patient_id", "purpose", "granted", "source", "reference_code", "recorded_by", "recorded_by_name", "valid_from", "valid_until", "revoked_at"},
    "clinical_documents": {"id", "patient_id", "storage_key", "media_type", "category", "original_filename", "byte_size", "uploaded_by", "uploaded_by_name", "is_deleted"},
    "departments": {"id", "code", "name", "description", "active"},
    "wards": {"id", "department_id", "code", "name", "description", "active"},
    "beds": {"id", "ward_id", "code", "category", "active"},
    "audit_events": {"id", "actor_id", "actor_name", "actor_role", "action", "entity_type", "entity_id", "details", "occurred_at"},
}

REQUIRED_TABLES = {
    "app_users", "roles", "user_roles", "departments", "clinicians", "patients",
    "patient_consents", "appointments", "appointment_status_history",
    "appointment_waitlist", "encounters", "prescriptions", "prescription_items",
    "lab_orders", "lab_observations", "wards", "beds", "admissions", "invoices",
    "invoice_lines", "payments", "clinical_documents", "audit_events",
    "doctor_availability", "patient_events", "user_notifications",
}


def _valid_date(value: Any) -> bool:
    if isinstance(value, datetime):
        return True
    if isinstance(value, date):
        return True
    if not isinstance(value, str):
        return False
    try:
        date.fromisoformat(value[:10])
        return True
    except ValueError:
        return False


def _valid_datetime(value: Any) -> bool:
    if isinstance(value, datetime):
        return True
    if isinstance(value, str):
        try:
            datetime.fromisoformat(value.replace("Z", "+00:00"))
            return True
        except ValueError:
            return False
    return False


def _issue(issues: Counter[str], code: str) -> None:
    issues[code] += 1


def validate_snapshot(snapshot: Mapping[str, Iterable[Mapping[str, Any]]]) -> dict[str, Any]:
    """Validate projected collection cursors and return aggregate-only results."""
    issues: Counter[str] = Counter()
    row_counts: dict[str, int] = {}

    user_ids: set[str] = set()
    doctor_ids: set[str] = set()
    row_counts["users"] = 0
    for user in snapshot.get("users", ()):
        row_counts["users"] += 1
        uid = str(user.get("user_id") or "").strip()
        role = str(user.get("role") or "").strip()
        if not uid:
            _issue(issues, "user_missing_external_subject")
            continue
        user_ids.add(uid)
        if role not in VALID_ROLES:
            _issue(issues, "user_invalid_role")
        if role in {"doctor", "admin"}:
            doctor_ids.add(uid)

    department_ids: set[str] = set()
    department_codes: Counter[str] = Counter()
    row_counts["departments"] = 0
    for department in snapshot.get("departments", ()):
        row_counts["departments"] += 1
        department_id = str(department.get("id") or "").strip()
        code = str(department.get("code") or "").strip().upper()
        if not department_id:
            _issue(issues, "department_missing_id")
        else:
            department_ids.add(department_id)
        if not code:
            _issue(issues, "department_missing_code")
        else:
            department_codes[code] += 1
    for count in department_codes.values():
        if count > 1:
            _issue(issues, "department_duplicate_code")

    ward_ids: set[str] = set()
    row_counts["wards"] = 0
    for ward in snapshot.get("wards", ()):
        row_counts["wards"] += 1
        ward_id = str(ward.get("id") or "").strip()
        if not ward_id:
            _issue(issues, "ward_missing_id")
        else:
            ward_ids.add(ward_id)
        department_id = str(ward.get("department_id") or "").strip()
        if department_id and department_id not in department_ids:
            _issue(issues, "ward_unknown_department")

    bed_ids: set[str] = set()
    row_counts["beds"] = 0
    valid_bed_categories = {"general", "private", "icu", "isolation", "maternity", "pediatric", "other"}
    for bed in snapshot.get("beds", ()):
        row_counts["beds"] += 1
        bed_id = str(bed.get("id") or "").strip()
        if not bed_id:
            _issue(issues, "bed_missing_id")
        else:
            bed_ids.add(bed_id)
        if str(bed.get("ward_id") or "") not in ward_ids:
            _issue(issues, "bed_unknown_ward")
        if bed.get("category", "general") not in valid_bed_categories:
            _issue(issues, "bed_invalid_category")

    patient_ids: set[str] = set()
    mrns: Counter[str] = Counter()
    row_counts["patients"] = 0
    for patient in snapshot.get("patients", ()):
        row_counts["patients"] += 1
        pid = str(patient.get("id") or "").strip()
        mrn = str(patient.get("mrn") or "").strip()
        if not pid:
            _issue(issues, "patient_missing_id")
        elif pid in patient_ids:
            _issue(issues, "patient_duplicate_id")
        else:
            patient_ids.add(pid)
        if not mrn:
            _issue(issues, "patient_missing_mrn")
        else:
            mrns[mrn] += 1
        if not _valid_date(patient.get("dob")):
            _issue(issues, "patient_invalid_dob")
        if patient.get("sex") not in {"female", "male", "other"}:
            _issue(issues, "patient_invalid_sex")
        if patient.get("status", "intake") not in PATIENT_STATUSES:
            _issue(issues, "patient_invalid_status")
        assigned = str(patient.get("assigned_doctor_id") or "").strip()
        if assigned and assigned not in doctor_ids:
            _issue(issues, "patient_unknown_assigned_doctor")
    for count in mrns.values():
        if count > 1:
            _issue(issues, "patient_duplicate_mrn")

    appointment_ids: set[str] = set()
    row_counts["appointments"] = 0
    for appt in snapshot.get("appointments", ()):
        row_counts["appointments"] += 1
        aid = str(appt.get("id") or "").strip()
        if aid:
            appointment_ids.add(aid)
        if str(appt.get("patient_id") or "") not in patient_ids:
            _issue(issues, "appointment_unknown_patient")
        doctor_id = str(appt.get("doctor_id") or "").strip()
        if doctor_id and doctor_id not in doctor_ids:
            _issue(issues, "appointment_unknown_clinician")
        if appt.get("status") not in APPOINTMENT_STATUSES:
            _issue(issues, "appointment_invalid_status")
        if not _valid_datetime(appt.get("scheduled_at")):
            _issue(issues, "appointment_invalid_scheduled_at")

    for collection, status_values, entity_name in (
        ("lab_orders", LAB_STATUSES, "lab_order"),
        ("appointment_waitlist", WAITLIST_STATUSES, "waitlist"),
        ("admissions", ADMISSION_STATUSES, "admission"),
        ("invoices", INVOICE_STATUSES, "invoice"),
    ):
        row_counts[collection] = 0
        for record in snapshot.get(collection, ()):
            row_counts[collection] += 1
            if str(record.get("patient_id") or "") not in patient_ids:
                _issue(issues, f"{entity_name}_unknown_patient")
            if record.get("status") not in status_values:
                _issue(issues, f"{entity_name}_invalid_status")
            if collection == "waitlist" and record.get("status") == "booked":
                if str(record.get("appointment_id") or "") not in appointment_ids:
                    _issue(issues, "waitlist_booked_appointment_missing")
            if collection == "admissions":
                bed_id = str(record.get("bed_id") or "").strip()
                if not bed_id:
                    _issue(issues, "admission_missing_bed_mapping")
                elif bed_id not in bed_ids:
                    _issue(issues, "admission_unknown_bed")
                ward_id = str(record.get("ward_id") or "").strip()
                if ward_id and ward_id not in ward_ids:
                    _issue(issues, "admission_unknown_ward")
            if collection == "invoices":
                currency = record.get("currency")
                total = record.get("total_minor")
                paid = record.get("amount_paid_minor", 0)
                if currency not in {"INR", "USD", "EUR", "GBP"}:
                    _issue(issues, "invoice_invalid_currency")
                if not isinstance(total, int) or not isinstance(paid, int) or total < 0 or paid < 0 or paid > total:
                    _issue(issues, "invoice_invalid_minor_unit_amounts")

    row_counts["prescriptions"] = 0
    for prescription in snapshot.get("prescriptions", ()):
        row_counts["prescriptions"] += 1
        if str(prescription.get("patient_id") or "") not in patient_ids:
            _issue(issues, "prescription_unknown_patient")
        prescriber = str(prescription.get("prescriber_id") or "").strip()
        if prescriber and prescriber not in doctor_ids:
            _issue(issues, "prescription_unknown_prescriber")

    row_counts["consents"] = 0
    for consent in snapshot.get("consents", ()):
        row_counts["consents"] += 1
        if str(consent.get("patient_id") or "") not in patient_ids:
            _issue(issues, "consent_unknown_patient")
        if consent.get("scope") not in CONSENT_SCOPES:
            _issue(issues, "consent_invalid_scope")

    row_counts["files"] = 0
    for file_record in snapshot.get("files", ()):
        row_counts["files"] += 1
        if str(file_record.get("patient_id") or "") not in patient_ids:
            _issue(issues, "file_unknown_patient")

    row_counts["events"] = 0
    for event in snapshot.get("events", ()):
        row_counts["events"] += 1
        if str(event.get("patient_id") or "") not in patient_ids:
            _issue(issues, "event_unknown_patient")
        author_id = str(event.get("author_id") or "").strip()
        if author_id and author_id not in user_ids:
            _issue(issues, "event_unknown_author")

    row_counts["doctor_availability"] = 0
    for schedule in snapshot.get("doctor_availability", ()):
        row_counts["doctor_availability"] += 1
        if str(schedule.get("doctor_id") or "") not in doctor_ids:
            _issue(issues, "availability_unknown_clinician")
        weekday = schedule.get("weekday")
        if not isinstance(weekday, int) or weekday < 0 or weekday > 6:
            _issue(issues, "availability_invalid_weekday")
        start_time = str(schedule.get("start_time") or "")
        end_time = str(schedule.get("end_time") or "")
        if len(start_time) != 5 or len(end_time) != 5 or start_time >= end_time:
            _issue(issues, "availability_invalid_time_window")
        slot_minutes = schedule.get("slot_minutes", 30)
        if (
            not isinstance(slot_minutes, int)
            or slot_minutes < 10
            or slot_minutes > 240
            or (60 % slot_minutes != 0 and slot_minutes not in {90, 120, 180, 240})
        ):
            _issue(issues, "availability_invalid_slot_length")

    row_counts["notifications"] = 0
    for notification in snapshot.get("notifications", ()):
        row_counts["notifications"] += 1
        if str(notification.get("user_id") or "") not in user_ids:
            _issue(issues, "notification_unknown_user")

    row_counts["audit_logs"] = 0
    for audit in snapshot.get("audit_logs", ()):
        row_counts["audit_logs"] += 1
        actor_id = str(audit.get("actor_id") or "").strip()
        if actor_id and actor_id not in user_ids:
            _issue(issues, "audit_event_unknown_actor")

    return {
        "source_counts": row_counts,
        "violations": dict(sorted(issues.items())),
        "violation_total": sum(issues.values()),
        "ready_for_review": not issues,
    }


def _target_schema_report(database_url: str) -> dict[str, Any]:
    with psycopg.connect(database_url) as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        existing = {
            row[0] for row in conn.execute(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema='public' AND table_type='BASE TABLE'"
            ).fetchall()
        }
        column_map: dict[str, set[str]] = {}
        for table_name, column_name in conn.execute(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public'"
        ).fetchall():
            column_map.setdefault(table_name, set()).add(column_name)
        missing_columns = {
            table: sorted(columns - column_map.get(table, set()))
            for table, columns in REQUIRED_COLUMNS.items()
            if columns - column_map.get(table, set())
        }
        migration_table_exists = "schema_migrations" in existing
        migration_count = (
            conn.execute("SELECT count(*) FROM schema_migrations").fetchone()[0]
            if migration_table_exists else 0
        )
    missing = sorted(REQUIRED_TABLES - existing)
    return {
        "required_tables": len(REQUIRED_TABLES),
        "missing_tables": missing,
        "missing_columns": missing_columns,
        "applied_migrations": migration_count,
        "ready": not missing and not missing_columns and migration_count >= 7,
    }


def run_preflight(mongo_url: str, database_name: str, database_url: str) -> dict[str, Any]:
    projections = {
        "users": {"user_id": 1, "role": 1},
        "patients": {"id": 1, "mrn": 1, "dob": 1, "sex": 1, "status": 1, "assigned_doctor_id": 1},
        "departments": {"id": 1, "code": 1, "name": 1, "description": 1},
        "wards": {"id": 1, "department_id": 1, "name": 1, "description": 1},
        "beds": {"id": 1, "ward_id": 1, "code": 1, "category": 1},
        "appointments": {"id": 1, "patient_id": 1, "doctor_id": 1, "scheduled_at": 1, "status": 1},
        "lab_orders": {"patient_id": 1, "status": 1},
        "appointment_waitlist": {"patient_id": 1, "status": 1, "appointment_id": 1},
        "admissions": {"patient_id": 1, "status": 1, "ward_id": 1, "bed_id": 1, "ward": 1, "bed": 1},
        "invoices": {"patient_id": 1, "status": 1, "currency": 1, "total_minor": 1, "amount_paid_minor": 1},
        "prescriptions": {"patient_id": 1, "prescriber_id": 1},
        "consents": {"patient_id": 1, "scope": 1},
        "files": {"patient_id": 1},
        "events": {"patient_id": 1, "author_id": 1},
        "doctor_availability": {"doctor_id": 1, "weekday": 1, "start_time": 1, "end_time": 1, "slot_minutes": 1},
        "notifications": {"user_id": 1},
        "audit_logs": {"actor_id": 1},
    }
    with MongoClient(mongo_url, serverSelectionTimeoutMS=5000, connectTimeoutMS=5000) as client:
        mongo_db = client[database_name]
        mongo_db.command("ping")
        snapshot = {
            name: mongo_db[name].find({}, projection).batch_size(1000)
            for name, projection in projections.items()
        }
        source = validate_snapshot(snapshot)
    target = _target_schema_report(database_url)
    return {
        "mode": "read_only_preflight",
        "source_database": database_name,
        "source": source,
        "target": target,
        "ready_for_migration_review": source["ready_for_review"] and target["ready"],
        "data_copied": False,
    }


if __name__ == "__main__":
    mongo_url = os.getenv("MONGO_URL")
    database_name = os.getenv("DB_NAME", "medicore")
    database_url = os.getenv("DATABASE_URL")
    if not mongo_url or not database_url:
        raise SystemExit("Set MONGO_URL and DATABASE_URL; no database writes are performed")
    try:
        report = run_preflight(mongo_url, database_name, database_url)
    except Exception as exc:
        # Avoid including exception strings that could contain database URLs.
        raise SystemExit(f"Preflight could not complete ({type(exc).__name__}); verify connectivity and credentials") from None
    print(json.dumps(report, indent=2, sort_keys=True))
    raise SystemExit(0 if report["ready_for_migration_review"] else 2)
