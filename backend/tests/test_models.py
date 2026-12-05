from datetime import datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from models.appointments import AppointmentCreate
from models.clinical import (
    InvoiceCreate,
    LabOrderCreate,
    MedicationItem,
    PaymentCreate,
    PrescriptionCreate,
)


def future() -> datetime:
    return datetime.now(timezone.utc) + timedelta(days=1)


def test_appointment_requires_timezone_aware_future_datetime():
    with pytest.raises(ValidationError):
        AppointmentCreate(patient_id="p1", scheduled_at=datetime.now() + timedelta(days=1))
    with pytest.raises(ValidationError):
        AppointmentCreate(patient_id="p1", scheduled_at=datetime.now(timezone.utc) - timedelta(days=1))
    appointment = AppointmentCreate(patient_id="p1", scheduled_at=future(), reason="  Review  ")
    assert appointment.reason == "Review"
    assert appointment.scheduled_at.tzinfo is not None


def test_medication_requires_safe_bounded_course_fields():
    item = MedicationItem(
        medication_name="Example medicine",
        dose="1 tablet",
        frequency="Once daily",
        duration_days=7,
        quantity=7,
    )
    assert item.route == "oral"
    with pytest.raises(ValidationError):
        MedicationItem(
            medication_name="Example medicine",
            dose="1 tablet",
            frequency="Once daily",
            duration_days=0,
            quantity=7,
        )
    with pytest.raises(ValidationError):
        MedicationItem(
            medication_name="Example medicine",
            dose="1 tablet",
            frequency="Once daily",
            duration_days=7,
            quantity=0,
        )


def test_prescription_requires_at_least_one_medication():
    with pytest.raises(ValidationError):
        PrescriptionCreate(patient_id="p1", items=[])
    request = PrescriptionCreate(
        patient_id="p1",
        items=[{
            "medication_name": "Example medicine",
            "dose": "1 tablet",
            "frequency": "Once daily",
            "duration_days": 7,
            "quantity": 7,
        }],
    )
    assert len(request.items) == 1


def test_lab_priority_is_restricted_to_supported_values():
    order = LabOrderCreate(patient_id="p1", test_name="Complete blood count", priority="stat")
    assert order.priority == "stat"
    with pytest.raises(ValidationError):
        LabOrderCreate(patient_id="p1", test_name="CBC", priority="whenever")


def test_invoice_amounts_use_integer_minor_units_and_payment_is_positive():
    invoice = InvoiceCreate(
        patient_id="p1",
        lines=[{"description": "Consultation", "quantity": 2, "unit_price_minor": 12500}],
    )
    assert invoice.currency == "INR"
    assert invoice.lines[0].quantity * invoice.lines[0].unit_price_minor == 25000
    with pytest.raises(ValidationError):
        PaymentCreate(amount_minor=0, method="upi")
    with pytest.raises(ValidationError):
        InvoiceCreate(
            patient_id="p1",
            lines=[{"description": "Consultation", "quantity": 1, "unit_price_minor": -100}],
        )
