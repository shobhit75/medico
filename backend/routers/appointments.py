"""Appointments: timezone-aware scheduling, assignment checks and lifecycle transitions."""
import logging
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator
from pymongo import ReturnDocument

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from lib.notifications import notify_user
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


async def add_appointment_event(appt: dict, content: str, member: dict, meta: dict | None = None) -> None:
    event = PatientEvent(
        patient_id=appt["patient_id"], patient_name=appt.get("patient_name", ""),
        type="appointment", content=content, author_id=member.get("user_id", ""),
        author_name=member.get("name", ""), meta=meta or {},
    )
    await db.events.insert_one(event.model_dump())


async def _appt_or_404(appt_id: str, member: dict) -> dict:
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access appointments")
    appt = await db.appointments.find_one({"id": appt_id})
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found")
    if member.get("role") == "doctor" and appt.get("doctor_id") != member.get("user_id"):
        raise HTTPException(status_code=404, detail="Appointment not found")
    patient = await db.patients.find_one({"id": appt["patient_id"]})
    if not patient:
        raise HTTPException(status_code=404, detail="Appointment not found")
    ensure_patient_access(member, patient)
    return appt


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

    # A doctor's configured weekly schedule is authoritative once at least one day
    # has been configured. Doctors without any saved rules retain legacy scheduling.
    rules = await db.doctor_availability.find(
        {"doctor_id": doctor_id, "active": True}
    ).to_list(7)
    slot_minutes = 30
    if rules:
        zone = ZoneInfo(os.getenv("APP_TZ", "Asia/Kolkata"))
        local_start = scheduled_at.astimezone(zone)
        day_rules = [rule for rule in rules if rule["weekday"] == local_start.weekday()]
        if not day_rules:
            raise HTTPException(status_code=409, detail="Clinician is not available on this weekday")
        rule = day_rules[0]
        start_of_day = local_start.hour * 60 + local_start.minute
        opening = int(rule["start_time"][:2]) * 60 + int(rule["start_time"][3:])
        closing = int(rule["end_time"][:2]) * 60 + int(rule["end_time"][3:])
        slot_minutes = int(rule.get("slot_minutes", 30))
        if start_of_day < opening or start_of_day + slot_minutes > closing:
            raise HTTPException(status_code=409, detail="Appointment falls outside the clinician's working hours")
        if (start_of_day - opening) % slot_minutes != 0:
            raise HTTPException(status_code=409, detail=f"Appointment must start on a {slot_minutes}-minute schedule boundary")

    query = {
        "doctor_id": doctor_id,
        "scheduled_at": {
            "$gt": scheduled_at - timedelta(minutes=slot_minutes - 1),
            "$lt": scheduled_at + timedelta(minutes=slot_minutes - 1),
        },
        "status": {"$in": ACTIVE_SLOT_STATUSES},
    }
    if exclude_id:
        query["id"] = {"$ne": exclude_id}
    if await db.appointments.find_one(query, {"_id": 0, "id": 1}):
        raise HTTPException(status_code=409, detail="Clinician already has an appointment in this time slot")


@router.get("/appointments", response_model=list[Appointment])
async def list_appointments(
    patient_id: str | None = None,
    doctor_id: str | None = None,
    status: str | None = None,
    date: str | None = None,
    member: dict = Depends(current_member),
):
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access appointments")
    query: dict = {}
    if date:
        try:
            local_day = datetime.strptime(date, "%Y-%m-%d").replace(
                tzinfo=ZoneInfo(os.getenv("APP_TZ", "Asia/Kolkata"))
            )
        except ValueError:
            raise HTTPException(status_code=422, detail="date must be YYYY-MM-DD")
        day_start = local_day.astimezone(timezone.utc)
        day_end = (local_day + timedelta(days=1)).astimezone(timezone.utc)
        query["scheduled_at"] = {"$gte": day_start, "$lt": day_end}
    if patient_id:
        query["patient_id"] = patient_id
    if doctor_id:
        query["doctor_id"] = doctor_id
    if status in APPT_LABELS:
        query["status"] = status
    if member["role"] == "doctor":
        query["doctor_id"] = member["user_id"]
        assigned_patient_ids = await db.patients.distinct("id", {"assigned_doctor_id": member["user_id"]})
        query["patient_id"] = {"$in": assigned_patient_ids}
    docs = await db.appointments.find(query).sort("scheduled_at", 1).to_list(500)
    return [Appointment(**doc) for doc in docs]


@router.post("/appointments", response_model=Appointment, status_code=201)
async def create_appointment(body: AppointmentCreate, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    patient = await db.patients.find_one({"id": body.patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    ensure_patient_access(member, patient)
    if patient.get("status") == "discharged":
        raise HTTPException(status_code=409, detail="Cannot schedule a discharged patient")
    doctor_id = body.doctor_id
    if member["role"] == "doctor":
        if doctor_id and doctor_id != member["user_id"]:
            raise HTTPException(status_code=403, detail="Doctors can only book their own appointments")
        doctor_id = member["user_id"]
    doctor_name = await _validate_doctor(doctor_id)
    await _check_slot(doctor_id, body.scheduled_at)
    appt = Appointment(
        patient_id=body.patient_id, patient_name=patient.get("full_name", ""),
        doctor_id=doctor_id, doctor_name=doctor_name, scheduled_at=body.scheduled_at,
        reason=body.reason, created_by=member["user_id"], created_by_name=member.get("name", ""),
    )
    await db.appointments.insert_one(appt.model_dump())
    await add_appointment_event(
        appt.model_dump(),
        f"Appointment scheduled for {appt.scheduled_at.astimezone(timezone.utc):%d %b %Y, %H:%M UTC}",
        member, meta={"appointment_id": appt.id},
    )
    await email_appointment_confirmation(patient, appt.model_dump())
    if doctor_id and doctor_id != member["user_id"]:
        await notify_user(
            doctor_id, "appointment", "Appointment scheduled",
            "A new consultation was added to your schedule.",
            f"/patients/{patient['id']}",
        )
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "schedule", "entity": "appointment",
        "entity_id": appt.id, "details": {"patient_id": patient["id"], "doctor_id": doctor_id},
        "created_at": datetime.now(timezone.utc),
    })
    return appt


@router.post("/appointments/{appt_id}/status", response_model=Appointment)
async def change_appointment_status(
    appt_id: str, body: AppointmentStatusUpdate, member: dict = Depends(current_member)
):
    appt = await _appt_or_404(appt_id, member)
    if body.to_status == "checked_in":
        if member["role"] not in CHECKIN_ROLES:
            raise HTTPException(status_code=403, detail="Not allowed for your role")
    elif member["role"] not in CONSULT_ROLES:
        raise HTTPException(status_code=403, detail="Only doctors and admins manage consultations")
    if body.to_status not in APPT_TRANSITIONS.get(appt["status"], set()):
        raise HTTPException(
            status_code=409,
            detail=f"Cannot move from {APPT_LABELS.get(appt['status'], appt['status'])} to {APPT_LABELS[body.to_status]}",
        )
    now = datetime.now(timezone.utc)
    timestamp_fields = {
        "checked_in": "checked_in_at",
        "in_consultation": "consultation_started_at",
        "completed": "completed_at",
    }
    updates = {"status": body.to_status, "updated_at": now}
    timestamp_field = timestamp_fields.get(body.to_status)
    if timestamp_field:
        updates[f"timestamps.{timestamp_field}"] = now
    updated_doc = await db.appointments.find_one_and_update(
        {"id": appt_id, "status": appt["status"]},
        {"$set": updates},
        return_document=ReturnDocument.AFTER,
    )
    if updated_doc is None:
        raise HTTPException(status_code=409, detail="Appointment changed; refresh and retry")
    updated = dict(updated_doc)
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": body.to_status, "entity": "appointment",
        "entity_id": appt_id, "details": {"from_status": appt["status"], "to_status": body.to_status},
        "created_at": datetime.now(timezone.utc),
    })
    await add_appointment_event(
        updated, f"Appointment {APPT_LABELS[body.to_status].lower()}",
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
async def reschedule_appointment(
    appt_id: str, body: RescheduleBody, member: dict = Depends(current_member)
):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    appt = await _appt_or_404(appt_id, member)
    if appt["status"] in ("completed", "cancelled", "no_show"):
        raise HTTPException(status_code=409, detail=f"Cannot reschedule a {APPT_LABELS[appt['status']].lower()} appointment")
    await _check_slot(appt.get("doctor_id", ""), body.scheduled_at, exclude_id=appt_id)
    result = await db.appointments.find_one_and_update(
        {"id": appt_id, "status": appt["status"]},
        {"$set": {"scheduled_at": body.scheduled_at}},
        return_document=ReturnDocument.AFTER,
    )
    if result is None:
        raise HTTPException(status_code=409, detail="Appointment changed; refresh and retry")
    updated = dict(result)
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "reschedule", "entity": "appointment",
        "entity_id": appt_id, "details": {"old_scheduled_at": appt["scheduled_at"].isoformat(), "new_scheduled_at": body.scheduled_at.isoformat()},
        "created_at": datetime.now(timezone.utc),
    })
    await add_appointment_event(
        updated, f"Appointment rescheduled to {body.scheduled_at:%d %b %Y, %H:%M %Z}",
        member, meta={"appointment_id": appt_id},
    )
    return Appointment(**updated)
