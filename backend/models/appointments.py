"""Appointment models: scheduling and the consultation status lifecycle."""

import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field

from models.common import MongoAware


class Appointment(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str = ""
    doctor_id: str = ""
    doctor_name: str = ""
    scheduled_at: datetime
    reason: str = ""
    status: Literal["scheduled", "checked_in", "in_consultation", "completed", "cancelled", "no_show"] = "scheduled"
    created_by: str = ""
    created_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class AppointmentCreate(BaseModel):
    patient_id: str
    doctor_id: str = ""
    scheduled_at: datetime
    reason: str = ""


class AppointmentStatusUpdate(BaseModel):
    to_status: Literal["checked_in", "in_consultation", "completed", "cancelled", "no_show"]


class AppointmentReschedule(BaseModel):
    scheduled_at: datetime
