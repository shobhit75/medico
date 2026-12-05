"""Appointment models with timezone-aware scheduling inputs."""
import uuid
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from models.common import MongoAware


def require_aware_future(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("scheduled_at must include a timezone offset")
    if value <= datetime.now(timezone.utc):
        raise ValueError("scheduled_at must be in the future")
    return value


class Appointment(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str = ""
    doctor_id: str = ""
    doctor_name: str = ""
    scheduled_at: datetime
    reason: str = Field(default="", max_length=1000)
    status: Literal["scheduled", "checked_in", "in_consultation", "completed", "cancelled", "no_show"] = "scheduled"
    created_by: str = ""
    created_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class AppointmentCreate(BaseModel):
    patient_id: str
    doctor_id: str = ""
    scheduled_at: datetime
    reason: str = Field(default="", max_length=1000)

    @field_validator("scheduled_at")
    @classmethod
    def validate_scheduled_at(cls, value: datetime) -> datetime:
        return require_aware_future(value)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        return value.strip()


class AppointmentStatusUpdate(BaseModel):
    to_status: Literal["checked_in", "in_consultation", "completed", "cancelled", "no_show"]


class AppointmentReschedule(BaseModel):
    scheduled_at: datetime

    @field_validator("scheduled_at")
    @classmethod
    def validate_scheduled_at(cls, value: datetime) -> datetime:
        return require_aware_future(value)
