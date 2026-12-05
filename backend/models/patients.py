"""Patient models: intake record, edits, status transitions and timeline events."""

import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field

from models.common import MongoAware

PATIENT_STATUSES = ("intake", "active", "discharged")


class Patient(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    mrn: str
    full_name: str
    dob: str  # YYYY-MM-DD
    sex: Literal["female", "male", "other"]
    phone: str = ""
    email: str = ""
    address: str = ""
    blood_group: str = ""
    allergies: str = ""
    chronic_conditions: str = ""
    primary_diagnosis: str = ""
    status: Literal["intake", "active", "discharged"] = "intake"
    urgent: bool = False
    assigned_doctor_id: str = ""
    assigned_doctor_name: str = ""
    created_by: str = ""
    created_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class PatientCreate(BaseModel):
    full_name: str
    dob: str
    sex: Literal["female", "male", "other"]
    phone: str = ""
    email: str = ""
    address: str = ""
    blood_group: str = ""
    allergies: str = ""
    chronic_conditions: str = ""
    primary_diagnosis: str = ""
    assigned_doctor_id: str = ""


class PatientUpdate(BaseModel):
    phone: Optional[str] = None
    email: Optional[str] = None
    address: Optional[str] = None
    blood_group: Optional[str] = None
    allergies: Optional[str] = None
    chronic_conditions: Optional[str] = None
    primary_diagnosis: Optional[str] = None
    urgent: Optional[bool] = None
    assigned_doctor_id: Optional[str] = None


class PatientStatusUpdate(BaseModel):
    to_status: Literal["active", "discharged"]


class NoteCreate(BaseModel):
    content: str


class PatientEvent(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str = ""
    type: Literal["note", "status_change", "document", "ai_summary", "ai_extract", "appointment"]
    content: str
    author_id: str = ""
    author_name: str = ""
    meta: dict = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
