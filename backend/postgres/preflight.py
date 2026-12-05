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

VALID_ROLES = {"admin", "doctor", "nurse", "front_desk", "lab_technician", "billing_officer", "patient"}
PATIENT_STATUSES = {"intake", "active", "discharged"}
APPOINTMENT_STATUSES = {"scheduled", "checked_in", "in_consultation", "completed", "cancelled", "no_show"}
LAB_STATUSES = {"ordered", "collected", "processing", "completed", "cancelled"}
WAITLIST_STATUSES = {"waiting", "contacted", "booked", "cancelled"}
ADMISSION_STATUSES = {"admitted", "discharged"}
INVOICE_STATUSES = {"draft", "issued", "part_paid", "paid", "void"}
CONSENT_SCOPES = {"treatment", "records", "interoperability", "analytics", "notifications"}


REQUIRED_COLUMNS = {
    "app_users": {"id", "external_subject", "display_name", "email", "active"},
    "patient_account_links": {"id", "patient_id", "user_id", "role_code", "linked_by", "linked_at", "revoked_at"},
    "patients": {"id", "mrn", "full_name", "date_of_birth", "sex", "phone", "email", "address", "blood_group", "allergies", "chronic_conditions", "primary_diagnosis", "urgent", "assigned_clinician", "assigned_clinician_name", "created_by", "created_by_name"},
    "appointments": {"id", "patient_id", "clinician_id", "starts_at", "ends_at", "status", "reason", "created_by_name"},
    "encounters": {"id", "patient_id", "appointment_id", "clinician_id", "started_at", "ended_at", "clinical_summary"},
    "appointment_waitlist": {"id", "patient_id", "clinician_id", "requested_from", "requested_until", "priority", "status", "appointment_id", "created_by"},
    "doctor_availability": {"id", "clinician_id", "weekday", "start_time", "end_time", "slot_minutes", "active"},
    "patient_events": {"id", "patient_id", "event_type", "content", "author_id", "author_name", "meta", "created_at"},
    "user_notifications": {"id", "user_id", "kind", "title", "message", "link", "created_at", "read_at"},
    "prescriptions": {"id", "patient_id", "prescriber_id", "prescriber_name", "diagnosis", "status", "issued_at", "updated_at"},
    "prescription_items": {"id", "prescription_id", "medication_name", "strength", "dose", "route", "frequency", "duration_days", "quantity", "refills", "instructions"},
    "lab_orders": {"id", "patient_id", "ordered_by", "ordered_by_name", "test_name", "specimen", "priority", "status", "notes", "created_at", "completed_at"},
    "lab_observations": {"id", "lab_order_id", "code", "display", "value_numeric", "value_text", "unit_code", "reference_low", "reference_high", "observed_at", "observed_by", "observed_by_name"},
    "admissions": {"id", "patient_id", "bed_id", "diagnosis", "notes", "status", "admitted_by", "discharged_by", "ward_label", "bed_label"},
    "invoices": {"id", "patient_id", "currency", "total_minor", "paid_minor", "status", "due_date", "notes", "created_by", "created_by_name"},
    "payments": {"id", "invoice_id", "amount_minor", "method", "provider_reference", "received_by", "received_by_name", "received_at", "idempotency_key"},
    "patient_consents": {"id", "patient_id", "purpose", "granted", "source", "reference_code", "recorded_by", "recorded_by_name", "valid_from", "valid_until", "revoked_at"},
    "clinical_documents": {"id", "patient_id", "storage_key", "media_type", "category", "original_filename", "byte_size", "uploaded_by", "uploaded_by_name", "is_deleted"},
    "departments": {"id", "code", "name", "description", "active"},
    "wards": {"id", "department_id", "code", "name", "description", "active"},
    "beds": {"id", "ward_id", "code", "category", "active"},
    "audit_events": {"id", "actor_id", "actor_name", "actor_role", "action", "entity_type", "entity_id", "details", "occurred_at"},
}

REQUIRED_TABLES = {
    "app_users", "roles", "user_roles", "departments", "clinicians", "patients",
    "patient_consents", "patient_account_links", "appointments", "appointment_status_history",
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


def _valid_time(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        datetime.strptime(value, "%H:%M")
        return True
    except ValueError:
        return False


def _as_aware_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed


def validate_snapshot(snapshot: Mapping[str, Iterable[Mapping[str, Any]]]) -> dict[str, Any]:
    """Validate projected source collections and return only aggregate issues."""
    issues: Counter[str] = Counter()
    transformations: Counter[str] = Counter()
    row_counts: dict[str, int] = {}

    user_ids: set[str] = set()
    doctor_ids: set[str] = set()
    clinician_ids: set[str] = set()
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
        if role == "doctor":
            doctor_ids.add(uid)
            clinician_ids.add(uid)
        elif role == "admin":
            clinician_ids.add(uid)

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
        if not str(department.get("name") or "").strip():
            _issue(issues, "department_missing_name")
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
        if not str(ward.get("name") or "").strip():
            _issue(issues, "ward_missing_name")
        department_id = str(ward.get("department_id") or "").strip()
        if department_id and department_id not in department_ids:
            _issue(issues, "ward_unknown_department")
        # The current Mongo Ward model has no code; ETL must generate a stable unique one.
        if not str(ward.get("code") or "").strip():
            transformations["ward_code_generated"] += 1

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
        if not str(bed.get("code") or "").strip():
            _issue(issues, "bed_missing_code")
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
        if assigned and assigned not in clinician_ids:
            _issue(issues, "patient_unknown_assigned_doctor")
        created_by = str(patient.get("created_by") or "").strip()
        if created_by and created_by not in user_ids:
            _issue(issues, "patient_unknown_creator")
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
        if doctor_id and doctor_id not in clinician_ids:
            _issue(issues, "appointment_unknown_clinician")
        if appt.get("status") not in APPOINTMENT_STATUSES:
            _issue(issues, "appointment_invalid_status")
        starts_at = _as_aware_datetime(appt.get("scheduled_at"))
        if starts_at is None:
            _issue(issues, "appointment_invalid_scheduled_at")
        ends_at = _as_aware_datetime(appt.get("ends_at"))
        if ends_at is None:
            transformations["appointment_end_time_requires_approved_rule"] += 1
        elif starts_at is None or ends_at <= starts_at:
            _issue(issues, "appointment_invalid_end_time")
        created_by = str(appt.get("created_by") or "").strip()
        if created_by and created_by not in user_ids:
            _issue(issues, "appointment_unknown_creator")

    row_counts["lab_orders"] = 0
    for order in snapshot.get("lab_orders", ()):
        row_counts["lab_orders"] += 1
        if str(order.get("patient_id") or "") not in patient_ids:
            _issue(issues, "lab_order_unknown_patient")
        if order.get("status") not in LAB_STATUSES:
            _issue(issues, "lab_order_invalid_status")
        ordered_by = str(order.get("ordered_by") or "").strip()
        if ordered_by and ordered_by not in user_ids:
            _issue(issues, "lab_order_unknown_author")
        if not str(order.get("test_name") or "").strip():
            _issue(issues, "lab_order_missing_test_name")
        if order.get("result_summary"):
            transformations["free_text_lab_summary_to_text_observation"] += 1

    row_counts["appointment_waitlist"] = 0
    for entry in snapshot.get("appointment_waitlist", ()):
        row_counts["appointment_waitlist"] += 1
        if str(entry.get("patient_id") or "") not in patient_ids:
            _issue(issues, "waitlist_unknown_patient")
        if entry.get("status") not in WAITLIST_STATUSES:
            _issue(issues, "waitlist_invalid_status")
        doctor_id = str(entry.get("doctor_id") or "").strip()
        if doctor_id and doctor_id not in clinician_ids:
            _issue(issues, "waitlist_unknown_clinician")
        requested_from = _as_aware_datetime(entry.get("requested_from"))
        requested_until = _as_aware_datetime(entry.get("requested_until"))
        if requested_from is None or requested_until is None or requested_until < requested_from:
            _issue(issues, "waitlist_invalid_time_window")
        if entry.get("priority", "routine") not in {"routine", "urgent"}:
            _issue(issues, "waitlist_invalid_priority")
        if entry.get("status") == "booked" and str(entry.get("appointment_id") or "") not in appointment_ids:
            _issue(issues, "waitlist_booked_appointment_missing")
        created_by = str(entry.get("created_by") or "").strip()
        if created_by and created_by not in user_ids:
            _issue(issues, "waitlist_unknown_creator")

    row_counts["admissions"] = 0
    for admission in snapshot.get("admissions", ()):
        row_counts["admissions"] += 1
        if str(admission.get("patient_id") or "") not in patient_ids:
            _issue(issues, "admission_unknown_patient")
        if admission.get("status") not in ADMISSION_STATUSES:
            _issue(issues, "admission_invalid_status")
        bed_id = str(admission.get("bed_id") or "").strip()
        if not bed_id:
            _issue(issues, "admission_missing_bed_mapping")
        elif bed_id not in bed_ids:
            _issue(issues, "admission_unknown_bed")
        ward_id = str(admission.get("ward_id") or "").strip()
        if ward_id and ward_id not in ward_ids:
            _issue(issues, "admission_unknown_ward")
        for actor_field in ("admitted_by", "discharged_by"):
            actor = str(admission.get(actor_field) or "").strip()
            if actor and actor not in user_ids:
                _issue(issues, f"admission_unknown_{actor_field}")

    row_counts["invoices"] = 0
    for invoice in snapshot.get("invoices", ()):
        row_counts["invoices"] += 1
        if str(invoice.get("patient_id") or "") not in patient_ids:
            _issue(issues, "invoice_unknown_patient")
        if invoice.get("status") not in INVOICE_STATUSES:
            _issue(issues, "invoice_invalid_status")
        if invoice.get("currency") not in {"INR", "USD", "EUR", "GBP"}:
            _issue(issues, "invoice_invalid_currency")
        total = invoice.get("total_minor")
        paid = invoice.get("amount_paid_minor", 0)
        if not isinstance(total, int) or not isinstance(paid, int) or total < 0 or paid < 0 or paid > total:
            _issue(issues, "invoice_invalid_minor_unit_amounts")
        lines = invoice.get("lines") or []
        line_total = 0
        if not lines:
            _issue(issues, "invoice_missing_lines")
        for line in lines:
            quantity, unit_price = line.get("quantity"), line.get("unit_price_minor")
            if not isinstance(quantity, int) or not isinstance(unit_price, int) or quantity <= 0 or unit_price < 0:
                _issue(issues, "invoice_invalid_line")
            else:
                line_total += quantity * unit_price
        if isinstance(total, int) and lines and line_total != total:
            _issue(issues, "invoice_line_total_mismatch")
        payments = invoice.get("payments") or []
        payment_total = 0
        for payment in payments:
            amount = payment.get("amount_minor")
            method = payment.get("method")
            if not isinstance(amount, int) or amount <= 0:
                _issue(issues, "invoice_invalid_payment")
            else:
                payment_total += amount
            if method not in {"cash", "card_terminal", "upi", "bank_transfer", "insurance"}:
                _issue(issues, "invoice_invalid_payment_method")
        if isinstance(paid, int) and payment_total != paid:
            _issue(issues, "invoice_payment_total_mismatch")
        creator = str(invoice.get("created_by") or "").strip()
        if creator and creator not in user_ids:
            _issue(issues, "invoice_unknown_creator")

    row_counts["prescriptions"] = 0
    for prescription in snapshot.get("prescriptions", ()):
        row_counts["prescriptions"] += 1
        if str(prescription.get("patient_id") or "") not in patient_ids:
            _issue(issues, "prescription_unknown_patient")
        prescriber = str(prescription.get("prescriber_id") or "").strip()
        if not prescriber or prescriber not in clinician_ids:
            _issue(issues, "prescription_unknown_prescriber")
        if prescription.get("status") not in {"issued", "discontinued"}:
            _issue(issues, "prescription_invalid_status")
        items = prescription.get("items") or []
        if not items:
            _issue(issues, "prescription_missing_items")
        for item in items:
            required = ("medication_name", "dose", "route", "frequency")
            if any(not str(item.get(field) or "").strip() for field in required):
                _issue(issues, "prescription_item_missing_required_field")
            duration, quantity = item.get("duration_days"), item.get("quantity")
            if not isinstance(duration, int) or duration < 1 or duration > 365:
                _issue(issues, "prescription_item_invalid_duration")
            if not isinstance(quantity, int) or quantity < 1 or quantity > 10000:
                _issue(issues, "prescription_item_invalid_quantity")

    row_counts["consents"] = 0
    for consent in snapshot.get("consents", ()):
        row_counts["consents"] += 1
        if str(consent.get("patient_id") or "") not in patient_ids:
            _issue(issues, "consent_unknown_patient")
        if consent.get("scope") not in CONSENT_SCOPES:
            _issue(issues, "consent_invalid_scope")
        if consent.get("source") not in {"paper", "portal", "verbal", "other"}:
            _issue(issues, "consent_invalid_source")
        recorded_by = str(consent.get("recorded_by") or "").strip()
        if recorded_by and recorded_by not in user_ids:
            _issue(issues, "consent_unknown_recorder")
        expiry = consent.get("valid_until")
        if expiry is not None and _as_aware_datetime(expiry) is None:
            _issue(issues, "consent_invalid_expiry")

    row_counts["files"] = 0
    for file_record in snapshot.get("files", ()):
        row_counts["files"] += 1
        if str(file_record.get("patient_id") or "") not in patient_ids:
            _issue(issues, "file_unknown_patient")
        if not str(file_record.get("storage_path") or "").strip():
            _issue(issues, "file_missing_storage_key")
        if not str(file_record.get("original_filename") or "").strip():
            _issue(issues, "file_missing_original_filename")
        if not str(file_record.get("content_type") or "").strip():
            _issue(issues, "file_missing_media_type")
        size = file_record.get("size")
        if not isinstance(size, int) or size < 0:
            _issue(issues, "file_invalid_size")
        if file_record.get("category", "other") not in {"lab_report", "prescription", "imaging", "consent", "other"}:
            _issue(issues, "file_invalid_category")
        uploader = str(file_record.get("uploaded_by") or "").strip()
        if uploader and uploader not in user_ids:
            _issue(issues, "file_unknown_uploader")

    row_counts["events"] = 0
    for event in snapshot.get("events", ()):
        row_counts["events"] += 1
        if str(event.get("patient_id") or "") not in patient_ids:
            _issue(issues, "event_unknown_patient")
        if not str(event.get("type") or "").strip() or not str(event.get("content") or "").strip():
            _issue(issues, "event_missing_type_or_content")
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
        if not _valid_time(start_time) or not _valid_time(end_time) or start_time >= end_time:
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
        if not str(notification.get("kind") or "").strip() or not str(notification.get("title") or "").strip():
            _issue(issues, "notification_missing_required_fields")

    row_counts["audit_logs"] = 0
    for audit in snapshot.get("audit_logs", ()):
        row_counts["audit_logs"] += 1
        actor_id = str(audit.get("actor_id") or "").strip()
        if actor_id and actor_id not in user_ids:
            _issue(issues, "audit_event_unknown_actor")
        if not str(audit.get("action") or "").strip() or not str(audit.get("entity") or "").strip():
            _issue(issues, "audit_event_missing_action_or_entity")

    return {
        "source_counts": row_counts,
        "violations": dict(sorted(issues.items())),
        "violation_total": sum(issues.values()),
        "transformation_requirements": dict(sorted(transformations.items())),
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
        "ready": not missing and not missing_columns and migration_count >= 8,
    }


def run_preflight(mongo_url: str, database_name: str, database_url: str) -> dict[str, Any]:
    projections = {
        "users": {"user_id": 1, "role": 1},
        "patients": {"id": 1, "mrn": 1, "dob": 1, "sex": 1, "status": 1, "assigned_doctor_id": 1},
        "departments": {"id": 1, "code": 1, "name": 1, "description": 1},
        "wards": {"id": 1, "department_id": 1, "name": 1, "description": 1},
        "beds": {"id": 1, "ward_id": 1, "code": 1, "category": 1},
        "appointments": {"id": 1, "patient_id": 1, "doctor_id": 1, "scheduled_at": 1, "ends_at": 1, "status": 1, "created_by": 1},
        "lab_orders": {"id": 1, "patient_id": 1, "ordered_by": 1, "test_name": 1, "specimen": 1, "priority": 1, "status": 1, "notes": 1, "result_summary": 1},
        "appointment_waitlist": {"patient_id": 1, "doctor_id": 1, "requested_from": 1, "requested_until": 1, "priority": 1, "status": 1, "appointment_id": 1, "created_by": 1},
        "admissions": {"patient_id": 1, "status": 1, "ward_id": 1, "bed_id": 1, "ward": 1, "bed": 1},
        "invoices": {"patient_id": 1, "status": 1, "currency": 1, "total_minor": 1, "amount_paid_minor": 1, "lines": 1, "payments": 1, "created_by": 1},
        "prescriptions": {"patient_id": 1, "prescriber_id": 1, "status": 1, "items": 1},
        "consents": {"patient_id": 1, "scope": 1, "source": 1, "recorded_by": 1, "valid_until": 1},
        "files": {"patient_id": 1, "storage_path": 1, "original_filename": 1, "content_type": 1, "size": 1, "category": 1, "uploaded_by": 1},
        "events": {"patient_id": 1, "type": 1, "content": 1, "author_id": 1},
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
