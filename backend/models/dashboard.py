"""Dashboard aggregate: status counts, today's appointments, recent activity."""

from typing import List

from pydantic import BaseModel

from models.appointments import Appointment
from models.common import MongoAware
from models.patients import PatientEvent


class DashboardData(BaseModel):
    counts: dict
    today_appointments: List[Appointment]
    recent_events: List[PatientEvent]