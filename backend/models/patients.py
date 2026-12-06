"""Patient models: intake record, edits, status transitions and timeline events."""
import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator

from models.common import MongoAware

PATIENT_STATUSES = ("intake", "active", "discharged")


class Patient(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    mrn: str
    full_name: str = Field(min_length=2, max_length=160)
    dob: str
    sex: Literal["female", "male", "other"]
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=254)
    address: str = Field(default="", max_length=500)
    blood_group: str = Field(default="", max_length=5)
    allergies: str = Field(default="", max_length=2000)
    chronic_conditions: str = Field(default="", max_length=2000)
    primary_diagnosis: str = Field(default="", max_length=1000)
    status: Literal["intake", "active", "discharged"] = "intake"
    urgent: bool = False
    assigned_doctor_id: str = ""
    assigned_doctor_name: str = ""
    created_by: str = ""
    created_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class PatientCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=160)
    dob: str
    sex: Literal["female", "male", "other"]
    phone: str = Field(default="", max_length=40)
    email: str = Field(default="", max_length=254)
    address: str = Field(default="", max_length=500)
    blood_group: str = Field(default="", max_length=5)
    allergies: str = Field(default="", max_length=2000)
    chronic_conditions: str = Field(default="", max_length=2000)
    primary_diagnosis: str = Field(default="", max_length=1000)
    assigned_doctor_id: str = ""


class PatientUpdate(BaseModel):
    phone: Optional[str] = Field(default=None, max_length=40)
    email: Optional[str] = Field(default=None, max_length=254)
    address: Optional[str] = Field(default=None, max_length=500)
    blood_group: Optional[str] = Field(default=None, max_length=5)
    allergies: Optional[str] = Field(default=None, max_length=2000)
    chronic_conditions: Optional[str] = Field(default=None, max_length=2000)
    primary_diagnosis: Optional[str] = Field(default=None, max_length=1000)
    urgent: Optional[bool] = None
    assigned_doctor_id: Optional[str] = None


class PatientStatusUpdate(BaseModel):
    to_status: Literal["active", "discharged"]


class NoteCreate(BaseModel):
    content: str = Field(min_length=1, max_length=10000)


class PatientEvent(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str = ""
    type: Literal["note", "status_change", "document", "ai_summary", "ai_extract", "appointment",
                  "prescription", "lab_order", "admission", "discharge", "billing", "consent"] 
    content: str
    author_id: str = ""
    author_name: str = ""
    meta: dict = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
