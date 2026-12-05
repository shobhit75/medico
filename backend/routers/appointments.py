"""Appointments: scheduling and the consultation status lifecycle, with patient
confirmation/cancellation emails (recipients from server-side records)."""

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from lib.auth import current_member
from lib.db import db
from lib.notify import email_appointment_cancellation, email_appointment_confirmation
from models.appointments import Appointment, AppointmentCreate, AppointmentStatusUpdate
from models.patients import PatientEvent

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

INTAKE_ROLES = ("admin", "doctor", "front_desk")
CONSULT_ROLES = ("admin", "doctor")
CHECKIN_ROLES = ("admin", "doctor", "nurse", "front_desk")

APPT_TRANSITIONS = {
    "scheduled": {"checked_in", "cancelled", "no_show"},
    "checked_in": {"in_consultation", "cancelled"},
    "in_consultation": {"completed"},
    "completed": set(),
    "cancelled": set(),
    "no_show": set(),
}
APPT_LABELS = {"scheduled": "Scheduled", "checked_in": "Checked in", "in_consultation": "In consultation",
               "completed": "Completed", "cancelled": "Cancelled", "no_show": "No show"}


async def add_appointment_event(appt: dict, type_: str, content: str, member: dict, meta: dict | None = None) -> None:
    event = PatientEvent(patient_id=appt["patient_id"], patient_name=appt.get("patient_name", ""),
                         type=type_, content=content, author_id=member.get("user_id", ""),
                         author_name=member.get("name", ""), meta=meta or {})
    await db.events.insert_one(event.model_dump())


async def _appt_or_404(appt_id: str) -> dict:
    appt = await db.appointments.find_one({"id": appt_id})
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found")
    return appt


@router.get("/appointments", response_model=list[Appointment])
async def list_appointments(
    patient_id: Optional[str] = None,
    doctor_id: Optional[str] = None,
    status: Optional[str] = None,
    date: Optional[str] = None,
    member: dict = Depends(current_member),
):
    query: dict = {}
    if date:
        try:
            day_start = datetime.fromisoformat(f"{date}T00:00:00+00:00")
        except ValueError:
            raise HTTPException(status_code=422, detail="date must be YYYY-MM-DD")
        query["scheduled_at"] = {"$gte": day_start, "$lt": day_start + timedelta(days=1)}
    if patient_id:
        query["patient_id"] = patient_id
    if doctor_id:
        query["doctor_id"] = doctor_id
    if status:
        query["status"] = status
    docs = await db.appointments.find(query).sort("scheduled_at", 1).to_list(500)
    return [Appointment(**doc) for doc in docs]


@router.post("/appointments", response_model=Appointment, status_code=201)
async def create_appointment(body: AppointmentCreate, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    patient = await db.patients.find_one({"id": body.patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    doctor_name = ""
    if body.doctor_id:
        doc_user = await db.users.find_one({"user_id": body.doctor_id})
        doctor_name = (doc_user or {}).get("name", "")
    appt = Appointment(patient_id=body.patient_id, patient_name=patient.get("full_name", ""),
                       doctor_id=body.doctor_id, doctor_name=doctor_name,
                       scheduled_at=body.scheduled_at, reason=body.reason.strip(),
                       created_by=member["user_id"], created_by_name=member.get("name", ""))
    await db.appointments.insert_one(appt.model_dump())
    await add_appointment_event(appt.model_dump(), "appointment",
                                f"Appointment scheduled for {appt.scheduled_at.strftime('%d %b %Y, %H:%M UTC')}",
                                member, meta={"appointment_id": appt.id})
    await email_appointment_confirmation(patient, appt.model_dump())
    return appt


@router.post("/appointments/{appt_id}/status", response_model=Appointment)
async def change_appointment_status(appt_id: str, body: AppointmentStatusUpdate,
                                    member: dict = Depends(current_member)):
    appt = await _appt_or_404(appt_id)
    if body.to_status == "checked_in":
        if member["role"] not in CHECKIN_ROLES:
            raise HTTPException(status_code=403, detail="Not allowed for your role")
    elif member["role"] not in CONSULT_ROLES:
        raise HTTPException(status_code=403, detail="Only doctors and admins manage consultations")
    allowed = APPT_TRANSITIONS.get(appt["status"], set())
    if body.to_status not in allowed:
        raise HTTPException(status_code=400,
                            detail=f"Cannot move from {APPT_LABELS[appt['status']]} to {APPT_LABELS[body.to_status]}")
    await db.appointments.update_one({"id": appt_id}, {"$set": {"status": body.to_status}})
    updated = {**appt, "status": body.to_status}
    await add_appointment_event(updated, "appointment",
                                f"Appointment {APPT_LABELS[body.to_status].lower()} "
                                f"({appt['scheduled_at'].strftime('%d %b %Y, %H:%M UTC')})",
                                member, meta={"appointment_id": appt_id, "from_status": appt["status"],
                                              "to_status": body.to_status})
    if body.to_status == "cancelled":
        patient = await db.patients.find_one({"id": appt["patient_id"]})
        if patient:
            await email_appointment_cancellation(patient, updated)
    return Appointment(**updated)


class RescheduleBody(BaseModel):
    scheduled_at: datetime


@router.post("/appointments/{appt_id}/reschedule", response_model=Appointment)
async def reschedule_appointment(appt_id: str, body: RescheduleBody, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    appt = await _appt_or_404(appt_id)
    if appt["status"] in ("completed", "cancelled", "no_show"):
        raise HTTPException(status_code=400, detail=f"Cannot reschedule a {APPT_LABELS[appt['status']].lower()} appointment")
    await db.appointments.update_one({"id": appt_id}, {"$set": {"scheduled_at": body.scheduled_at}})
    updated = {**appt, "scheduled_at": body.scheduled_at}
    await add_appointment_event(updated, "appointment",
                                f"Appointment rescheduled to {body.scheduled_at.strftime('%d %b %Y, %H:%M UTC')}",
                                member, meta={"appointment_id": appt_id})
    return Appointment(**updated)
