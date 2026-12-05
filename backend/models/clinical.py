"""Clinical operations: prescriptions, diagnostics, admissions and billing.

Money is stored as integer minor units (paise for INR); card numbers and payment
credentials are deliberately never accepted or stored by this API.
"""
import re
import uuid
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from models.common import MongoAware


class MedicationItem(BaseModel):
    medication_name: str = Field(min_length=1, max_length=120)
    strength: str = Field(default="", max_length=80)
    dose: str = Field(min_length=1, max_length=80)
    route: Literal["oral", "topical", "inhaled", "intravenous", "intramuscular", "subcutaneous", "other"] = "oral"
    frequency: str = Field(min_length=1, max_length=100)
    duration_days: int = Field(gt=0, le=365)
    quantity: int = Field(gt=0, le=10000)
    refills: int = Field(default=0, ge=0, le=12)
    instructions: str = Field(default="", max_length=1000)


class PrescriptionCreate(BaseModel):
    patient_id: str
    diagnosis: str = Field(default="", max_length=500)
    items: list[MedicationItem] = Field(min_length=1, max_length=30)


class Prescription(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str
    diagnosis: str = ""
    items: list[MedicationItem]
    status: Literal["issued", "discontinued"] = "issued"
    prescriber_id: str = ""
    prescriber_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class LabOrderCreate(BaseModel):
    patient_id: str
    test_name: str = Field(min_length=2, max_length=160)
    specimen: str = Field(default="", max_length=100)
    priority: Literal["routine", "urgent", "stat"] = "routine"
    notes: str = Field(default="", max_length=1000)


class LabOrderUpdate(BaseModel):
    status: Literal["ordered", "collected", "processing", "completed", "cancelled"] | None = None
    result_summary: str | None = Field(default=None, max_length=5000)


class LabOrder(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str
    test_name: str
    specimen: str = ""
    priority: Literal["routine", "urgent", "stat"] = "routine"
    notes: str = ""
    status: Literal["ordered", "collected", "processing", "completed", "cancelled"] = "ordered"
    result_summary: str = ""
    ordered_by: str = ""
    ordered_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    completed_at: datetime | None = None


class AdmissionCreate(BaseModel):
    patient_id: str
    ward: str = Field(min_length=1, max_length=100)
    bed: str = Field(min_length=1, max_length=40)
    diagnosis: str = Field(min_length=2, max_length=500)
    notes: str = Field(default="", max_length=2000)


class Admission(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str
    ward: str
    bed: str
    ward_id: str = ""
    bed_id: str = ""
    diagnosis: str
    notes: str = ""
    status: Literal["admitted", "discharged"] = "admitted"
    admitted_by: str = ""
    admitted_by_name: str = ""
    admitted_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    discharged_by: str = ""
    discharged_at: datetime | None = None


class InvoiceLine(BaseModel):
    description: str = Field(min_length=2, max_length=200)
    quantity: int = Field(gt=0, le=10000)
    unit_price_minor: int = Field(ge=0, le=100000000)


class InvoiceCreate(BaseModel):
    patient_id: str
    currency: Literal["INR", "USD", "EUR", "GBP"] = "INR"
    lines: list[InvoiceLine] = Field(min_length=1, max_length=50)
    due_date: str | None = None
    notes: str = Field(default="", max_length=2000)


class PaymentCreate(BaseModel):
    amount_minor: int = Field(gt=0, le=100000000)
    method: Literal["cash", "card_terminal", "upi", "bank_transfer", "insurance"]
    reference: str = Field(default="", max_length=120)

    @field_validator("reference")
    @classmethod
    def reject_payment_card_data(cls, value: str) -> str:
        value = value.strip()
        digits = re.sub(r"\D", "", value)
        if len(digits) in range(13, 20):
            raise ValueError("Do not store payment card numbers; use a provider transaction reference")
        if re.search(r"(?i)\b(cvv|cvc|security code|card number|pan)\b", value):
            raise ValueError("Card security data must never be stored in MediCore")
        return value


class PaymentRecord(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    amount_minor: int
    method: Literal["cash", "card_terminal", "upi", "bank_transfer", "insurance"]
    reference: str = ""
    received_by: str = ""
    received_by_name: str = ""
    received_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class Invoice(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str
    currency: Literal["INR", "USD", "EUR", "GBP"] = "INR"
    lines: list[InvoiceLine]
    total_minor: int
    amount_paid_minor: int = 0
    payments: list[PaymentRecord] = Field(default_factory=list)
    status: Literal["draft", "issued", "part_paid", "paid", "void"] = "draft"
    due_date: str | None = None
    notes: str = ""
    created_by: str = ""
    created_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
