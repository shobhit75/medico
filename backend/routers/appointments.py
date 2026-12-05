"""Appointments: timezone-aware scheduling, conflict checks and lifecycle transitions."""
import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from lib.notify import email_appointment_cancellation, email_appointment_confirmation
from models.appointments import Appointment, AppointmentCreate, AppointmentStatusUpdate
from models.patients import PatientEvent

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

INTAKE_ROLES = {"admin", "doctor", "front_desk"}
CONSULT_ROLES = {"admin", "doctor"}
CHECKIN_ROLES = {"admin", "doctor", "nurse", "front_desk"}
ACTIVE_SLOT_STATUSES = ["scheduled", "checked_in", "in_consultation"]
APPT_TRANSITIONS = {
    "scheduled": {"checked_in", "cancelled", "no_show"},
    "checked_in": {"in_consultation", "cancelled"},
    "in_consultation": {"completed"},
    "completed": set(), "cancelled": set(), "no_show": set(),
}
APPT_LABELS = {
    "scheduled": "Scheduled", "checked_in": "Checked in", "in_consultation": "In consultation",
    "completed": "Completed", "cancelled": "Cancelled", "no_show": "No show",
}


async def add_appointment_event(appt: dict, type_: str, content: str, member: dict, meta: dict | None = None) -> None:
    event = PatientEvent(
        patient_id=appt["patient_id"], patient_name=appt.get("patient_name", ""), type=type_,
        content=content, author_id=member.get("user_id", ""), author_name=member.get("name", ""), meta=meta or {},
    )
    await db.events.insert_one(event.model_dump())


async def _appt_or_404(appt_id: str) -> dict:
    appt = await db.appointments.find_one({"id": appt_id})
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found")
    return appt


def _doctor_scope(member: dict, query: dict) -> dict:
    # Doctors can only list or mutate their own appointments.
    if member.get("role") == "doctor":
        query["doctor_id"] = member["user_id"]
    return query


async def _validate_doctor(doctor_id: str) -> str:
    if not doctor_id:
        return ""
    doctor = await db.users.find_one({"user_id": doctor_id, "role": {"$in": ["doctor", "admin"]}})
    if not doctor:
        raise HTTPException(status_code=422, detail="Selected clinician is not an active doctor")
    return doctor.get("name", "")


async def _check_slot(doctor_id: str, scheduled_at: datetime, exclude_id: str | None = None) -> None:
    if not doctor_id:
        return
    query = {
        "doctor_id": doctor_id,
        "scheduled_at": {"$gt": scheduled_at - timedelta(minutes=29), "$lt": scheduled_at + timedelta(minutes=29)},
        "status": {"$in": ACTIVE_SLOT_STATUSES},
    }
    if exclude_id:
        query["id"] = {"$ne": exclude_id}
    conflict = await db.appointments.find_one(query, {"_id": 0, "id": 1})
    if conflict:
        raise HTTPException(status_code=409, detail="Clinician already has an appointment within this 30-minute slot")


@router.get("/appointments", response_model=list[Appointment])
async def list_appointments(patient_id: str | None = None, doctor_id: str | None = None,
                            status: str | None = None, date: str | None = None,
                            member: dict = Depends(current_member)):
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
    if status in APPT_LABELS:
        query["status"] = status
    _doctor_scope(member, query)
    docs = await db.appointments.find(query).sort("scheduled_at", 1).to_list(500)
    return [Appointment(**doc) for doc in docs]


@router.post("/appointments", response_model=Appointment, status_code=201)
async def create_appointment(body: AppointmentCreate, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    patient = await db.patients.find_one({"id": body.patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    if patient.get("status") == "discharged":
        raise HTTPException(status_code=409, detail="Cannot schedule a discharged patient")
    doctor_name = await _validate_doctor(body.doctor_id)
    await _check_slot(body.doctor_id, body.scheduled_at)
    appt = Appointment(
        patient_id=body.patient_id, patient_name=patient.get("full_name", ""),
        doctor_id=body.doctor_id, doctor_name=doctor_name, scheduled_at=body.scheduled_at,
        reason=body.reason, created_by=member["user_id"], created_by_name=member.get("name", ""),
    )
    await db.appointments.insert_one(appt.model_dump())
    await add_appointment_event(
        appt.model_dump(), "appointment",
        f"Appointment scheduled for {appt.scheduled_at.astimezone(timezone.utc):%d %b %Y, %H:%M UTC}",
        member, meta={"appointment_id": appt.id},
    )
    await email_appointment_confirmation(patient, appt.model_dump())
    return appt


@router.post("/appointments/{appt_id}/status", response_model=Appointment)
async def change_appointment_status(appt_id: str, body: AppointmentStatusUpdate,
                                    member: dict = Depends(current_member)):
    appt = await _appt_or_404(appt_id)
    if member["role"] == "doctor" and appt.get("doctor_id") != member["user_id"]:
        raise HTTPException(status_code=403, detail="Doctors can only manage their own appointments")
    if body.to_status == "checked_in":
        if member["role"] not in CHECKIN_ROLES:
            raise HTTPException(status_code=403, detail="Not allowed for your role")
    elif member["role"] not in CONSULT_ROLES:
        raise HTTPException(status_code=403, detail="Only doctors and admins manage consultations")
    allowed = APPT_TRANSITIONS.get(appt["status"], set())
    if body.to_status not in allowed:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot move from {APPT_LABELS.get(appt['status'], appt['status'])} to {APPT_LABELS[body.to_status]}",
        )
    now = datetime.now(timezone.utc)
    updated_doc = await db.appointments.find_one_and_update(
        {"id": appt_id, "status": appt["status"]},
        {"$set": {"status": body.to_status}},
        return_document=True,
    )
    if updated_doc is None:
        raise HTTPException(status_code=409, detail="Appointment changed; refresh and retry")
    updated = {**appt, "status": body.to_status}
    await add_appointment_event(
        updated, "appointment",
        f"Appointment {APPT_LABELS[body.to_status].lower()} ({appt['scheduled_at'].strftime('%d %b %Y, %H:%M UTC')})",
        member, meta={"appointment_id": appt_id, "from_status": appt["status"], "to_status": body.to_status},
    )
    if body.to_status == "cancelled":
        patient = await db.patients.find_one({"id": appt["patient_id"]})
        if patient:
            await email_appointment_cancellation(patient, updated)
    return Appointment(**updated)


class RescheduleBody(BaseModel):
    scheduled_at: datetime

    @field_validator("scheduled_at")
    @classmethod
    def validate_scheduled_at(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("scheduled_at must include a timezone offset")
        if value <= datetime.now(timezone.utc):
            raise ValueError("scheduled_at must be in the future")
        return value


@router.post("/appointments/{appt_id}/reschedule", response_model=Appointment)
async def reschedule_appointment(appt_id: str, body: RescheduleBody, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    appt = await _appt_or_404(appt_id)
    if member["role"] == "doctor" and appt.get("doctor_id") != member["user_id"]:
        raise HTTPException(status_code=403, detail="Doctors can only reschedule their own appointments")
    if appt["status"] in ("completed", "cancelled", "no_show"):
        raise HTTPException(status_code=409, detail=f"Cannot reschedule a {APPT_LABELS[appt['status']].lower()} appointment")
    await _check_slot(appt.get("doctor_id", ""), body.scheduled_at, exclude_id=appt_id)
    result = await db.appointments.find_one_and_update(
        {"id": appt_id, "status": appt["status"]},
        {"$set": {"scheduled_at": body.scheduled_at}},
        return_document=True,
    )
    if result is None:
        raise HTTPException(status_code=409, detail="Appointment changed; refresh and retry")
    updated = {**appt, "scheduled_at": body.scheduled_at}
    await add_appointment_event(
        updated, "appointment",
        f"Appointment rescheduled to {body.scheduled_at.strftime('%d %b %Y, %H:%M UTC')}",
        member, meta={"appointment_id": appt_id},
    )
    return Appointment(**updated)
