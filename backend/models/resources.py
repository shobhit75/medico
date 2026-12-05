"""Hospital master data: departments, wards, beds and doctor working schedules."""
import uuid
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from models.common import MongoAware


class DepartmentCreate(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    code: str = Field(min_length=2, max_length=12, pattern=r"^[A-Za-z0-9_-]+$")
    description: str = Field(default="", max_length=1000)


class DepartmentUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=100)
    description: str | None = Field(default=None, max_length=1000)
    active: bool | None = None


class Department(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    name: str
    code: str
    description: str = ""
    active: bool = True
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class WardCreate(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    department_id: str = ""
    description: str = Field(default="", max_length=1000)


class Ward(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    name: str
    department_id: str = ""
    department_name: str = ""
    description: str = ""
    active: bool = True
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class BedCreate(BaseModel):
    code: str = Field(min_length=1, max_length=30, pattern=r"^[A-Za-z0-9_-]+$")
    category: Literal["general", "private", "icu", "isolation", "maternity", "pediatric", "other"] = "general"


class Bed(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    ward_id: str
    ward_name: str
    code: str
    category: Literal["general", "private", "icu", "isolation", "maternity", "pediatric", "other"] = "general"
    active: bool = True
    occupied: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class DoctorAvailabilityCreate(BaseModel):
    doctor_id: str = ""
    weekday: int = Field(ge=0, le=6)
    start_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end_time: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    slot_minutes: int = Field(default=30, ge=10, le=240)
    active: bool = True

    @model_validator(mode="after")
    def validate_time_window(self):
        if self.start_time >= self.end_time:
            raise ValueError("end_time must be after start_time")
        if 60 % self.slot_minutes != 0 and self.slot_minutes not in {90, 120, 180, 240}:
            raise ValueError("slot_minutes must divide an hour or be a supported longer interval")
        return self


class DoctorAvailability(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    doctor_id: str
    doctor_name: str = ""
    weekday: int
    start_time: str
    end_time: str
    slot_minutes: int = 30
    active: bool = True
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
