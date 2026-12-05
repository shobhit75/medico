from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from lib.auth import ensure_patient_access
from models.appointments import AppointmentCreate
from models.clinical import (
    InvoiceCreate,
    LabOrderCreate,
    MedicationItem,
    PaymentCreate,
    PrescriptionCreate,
)
from models.resources import DoctorAvailabilityCreate, DepartmentCreate
from routers.files import _validate_payload
from routers.operations import _local_range


def test_doctor_access_is_limited_to_assigned_patients():
    doctor = {"user_id": "doctor-1", "role": "doctor"}
    assigned = {"id": "p1", "assigned_doctor_id": "doctor-1"}
    other = {"id": "p2", "assigned_doctor_id": "doctor-2"}
    ensure_patient_access(doctor, assigned)
    with pytest.raises(HTTPException) as exc:
        ensure_patient_access(doctor, other)
    assert exc.value.status_code == 404


def test_non_doctor_clinical_roles_are_not_filtered_by_assignment_guard():
    nurse = {"user_id": "nurse-1", "role": "nurse"}
    patient = {"id": "p1", "assigned_doctor_id": "doctor-1"}
    ensure_patient_access(nurse, patient)


def test_appointment_requires_future_timezone_aware_timestamp():
    with pytest.raises(ValidationError):
        AppointmentCreate(patient_id="p1", scheduled_at=datetime.now())
    with pytest.raises(ValidationError):
        AppointmentCreate(patient_id="p1", scheduled_at=datetime(2020, 1, 1, tzinfo=timezone.utc))
    appointment = AppointmentCreate(
        patient_id="p1",
        scheduled_at=datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=1),
        reason="  Review  ",
    )
    assert appointment.reason == "Review"


def test_medication_course_fields_are_bounded():
    item = MedicationItem(
        medication_name="Example medicine", dose="1 tablet", frequency="Once daily",
        duration_days=7, quantity=7,
    )
    assert item.route == "oral"
    with pytest.raises(ValidationError):
        MedicationItem(
            medication_name="Example medicine", dose="1 tablet", frequency="Once daily",
            duration_days=0, quantity=7,
        )


def test_prescription_requires_at_least_one_item():
    with pytest.raises(ValidationError):
        PrescriptionCreate(patient_id="p1", items=[])


def test_lab_order_priority_is_restricted():
    assert LabOrderCreate(patient_id="p1", test_name="Complete blood count", priority="stat").priority == "stat"
    with pytest.raises(ValidationError):
        LabOrderCreate(patient_id="p1", test_name="CBC", priority="whenever")


def test_invoice_and_payment_use_positive_integer_minor_units():
    invoice = InvoiceCreate(
        patient_id="p1",
        lines=[{"description": "Consultation", "quantity": 2, "unit_price_minor": 12500}],
    )
    assert invoice.currency == "INR"
    assert invoice.lines[0].quantity * invoice.lines[0].unit_price_minor == 25000
    with pytest.raises(ValidationError):
        PaymentCreate(amount_minor=0, method="upi")
    with pytest.raises(ValidationError):
        PaymentCreate(amount_minor=100, method="card_terminal", reference="4111 1111 1111 1111")
    assert PaymentCreate(amount_minor=100, method="upi", reference="UPI-TXN-98765").reference == "UPI-TXN-98765"


def test_department_code_is_validated():
    department = DepartmentCreate(name="Cardiology", code="card")
    assert department.code == "card"
    with pytest.raises(ValidationError):
        DepartmentCreate(name="Cardiology", code="*bad*")


def test_doctor_availability_rejects_inverted_and_invalid_windows():
    with pytest.raises(ValidationError):
        DoctorAvailabilityCreate(weekday=0, start_time="17:00", end_time="09:00")
    with pytest.raises(ValidationError):
        DoctorAvailabilityCreate(weekday=7, start_time="09:00", end_time="17:00")
    rule = DoctorAvailabilityCreate(weekday=0, start_time="09:00", end_time="17:00", slot_minutes=30)
    assert rule.slot_minutes == 30


def test_file_validation_rejects_extension_spoofing_and_invalid_payloads():
    with pytest.raises(HTTPException) as exc:
        _validate_payload("pdf", b"not a PDF")
    assert exc.value.status_code == 415
    with pytest.raises(HTTPException):
        _validate_payload("png", b"not a PNG")
    with pytest.raises(HTTPException):
        _validate_payload("json", b"{ invalid")
    with pytest.raises(HTTPException):
        _validate_payload("txt", bytes([0xff, 0xfe]))
    _validate_payload("txt", b"UTF-8 clinical document")
    _validate_payload("json", b'{"ok": true}')


def test_report_range_uses_hospital_timezone_and_rejects_invalid_range(monkeypatch):
    monkeypatch.setenv("APP_TZ", "Asia/Kolkata")
    start, end = _local_range("2026-12-01", "2026-12-02")
    assert start.isoformat().startswith("2026-11-30T18:30:00")
    assert end.isoformat().startswith("2026-12-02T18:30:00")
    with pytest.raises(HTTPException):
        _local_range("2026-12-10", "2026-12-01")
    with pytest.raises(HTTPException):
        _local_range("2025-01-01", "2026-12-31")
