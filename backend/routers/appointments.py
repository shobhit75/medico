"""Appointments: timezone-aware scheduling, assignment checks and lifecycle transitions."""
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, field_validator
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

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


async def _check_slot(doctor_id: str, scheduled_at: datetime, exclude_id: str | None = None) -> int:
    if not doctor_id:
        return 30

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

    # This read-only check gives a fast, clear conflict response for existing
    # appointment documents. The reservation collection below is the atomic
    # concurrency boundary across API workers.
    query = {
        "doctor_id": doctor_id,
        "scheduled_at": {
            "$gt": scheduled_at - timedelta(minutes=slot_minutes),
            "$lt": scheduled_at + timedelta(minutes=slot_minutes),
        },
        "status": {"$in": ACTIVE_SLOT_STATUSES},
    }
    if exclude_id:
        query["id"] = {"$ne": exclude_id}
    if await db.appointments.find_one(query, {"_id": 0, "id": 1}):
        raise HTTPException(status_code=409, detail="Clinician already has an appointment in this time slot")
    return slot_minutes


async def _release_slot_reservations(
    doctor_id: str,
    appointment_id: str,
    reservation_id: str | None = None,
    keep_reservation_id: str | None = None,
) -> None:
    """Release reservations for an appointment; optionally keep its new rescheduled slot."""
    if not doctor_id:
        return

    query = {
        "doctor_id": doctor_id,
        "reservations": {"$elemMatch": {"appointment_id": appointment_id}},
    }
    async for lock in db.appointment_slot_locks.find(query, {"_id": 1}):
        criteria: dict = {"appointment_id": appointment_id}
        if reservation_id:
            criteria["reservation_id"] = reservation_id
        elif keep_reservation_id:
            criteria["reservation_id"] = {"$ne": keep_reservation_id}
        await db.appointment_slot_locks.update_one(
            {"_id": lock["_id"]},
            {"$pull": {"reservations": criteria}, "$set": {"updated_at": datetime.now(timezone.utc)}},
        )
        await db.appointment_slot_locks.delete_one(
            {"_id": lock["_id"], "reservations": {"$size": 0}}
        )


async def _prune_stale_slot_reservations(doctor_id: str, local_date: str) -> None:
    """Remove abandoned or terminal reservations after a conservative grace period.

    A worker may stop after reserving but before inserting an appointment. Such a
    pending reservation is retained for ten minutes to avoid racing a slow request,
    then removed if no active appointment with that ID exists. Terminal appointment
    reservations are also reconciled once their reservation is older than the grace.
    """
    lock_id = f"{doctor_id}:{local_date}"
    lock = await db.appointment_slot_locks.find_one(
        {"_id": lock_id}, {"reservations": 1}
    )
    if not lock:
        return

    cutoff = datetime.now(timezone.utc) - timedelta(minutes=10)
    for reservation in lock.get("reservations", []):
        reserved_at = reservation.get("reserved_at")
        if not isinstance(reserved_at, datetime):
            continue
        if reserved_at.tzinfo is None or reserved_at.utcoffset() is None:
            reserved_at = reserved_at.replace(tzinfo=timezone.utc)
        if reserved_at > cutoff:
            continue
        appointment = await db.appointments.find_one(
            {"id": reservation.get("appointment_id")},
            {"_id": 0, "status": 1},
        )
        if appointment and appointment.get("status") in ACTIVE_SLOT_STATUSES:
            continue
        await db.appointment_slot_locks.update_one(
            {"_id": lock_id},
            {"$pull": {"reservations": {"reservation_id": reservation.get("reservation_id")}},
             "$set": {"updated_at": datetime.now(timezone.utc)}},
        )
    await db.appointment_slot_locks.delete_one(
        {"_id": lock_id, "reservations": {"$size": 0}}
    )


async def _reserve_slot(
    doctor_id: str,
    appointment_id: str,
    scheduled_at: datetime,
    slot_minutes: int,
    ignore_appointment_id: str | None = None,
) -> str | None:
    """Atomically reserve a clinician interval in per-day MongoDB lock documents.

    A single MongoDB document update is atomic. The predicate excludes any
    overlapping reservation, and the unique day-document key elects one winner
    when concurrent requests try to create the first reservation for that day.
    """
    if not doctor_id:
        return None

    zone = ZoneInfo(os.getenv("APP_TZ", "Asia/Kolkata"))
    start_utc = scheduled_at.astimezone(timezone.utc)
    end_utc = start_utc + timedelta(minutes=slot_minutes)
    last_instant = end_utc - timedelta(microseconds=1)
    first_day = start_utc.astimezone(zone).date()
    last_day = last_instant.astimezone(zone).date()
    local_days = []
    day = first_day
    while day <= last_day:
        local_days.append(day)
        day += timedelta(days=1)

    reservation_id = str(uuid.uuid4())
    reservation = {
        "reservation_id": reservation_id,
        "appointment_id": appointment_id,
        "start_at": start_utc,
        "end_at": end_utc,
        "reserved_at": datetime.now(timezone.utc),
    }

    try:
        for local_day in local_days:
            await _prune_stale_slot_reservations(doctor_id, local_day.isoformat())
            lock_id = f"{doctor_id}:{local_day.isoformat()}"
            overlap: dict = {
                "start_at": {"$lt": end_utc},
                "end_at": {"$gt": start_utc},
            }
            if ignore_appointment_id:
                overlap["appointment_id"] = {"$ne": ignore_appointment_id}
            predicate = {
                "_id": lock_id,
                "reservations": {"$not": {"$elemMatch": overlap}},
            }
            update = {
                "$push": {"reservations": reservation},
                "$set": {"updated_at": datetime.now(timezone.utc)},
                "$setOnInsert": {
                    "doctor_id": doctor_id,
                    "local_date": local_day.isoformat(),
                },
            }
            try:
                result = await db.appointment_slot_locks.update_one(
                    predicate, update, upsert=True
                )
            except DuplicateKeyError:
                # Another worker created the day document after this worker's
                # upsert filter found no match. Retry against the existing doc.
                result = await db.appointment_slot_locks.update_one(
                    predicate, update, upsert=False
                )
            if result.modified_count != 1 and result.upserted_id is None:
                raise HTTPException(
                    status_code=409,
                    detail="Clinician already has an appointment in this time slot",
                )
        return reservation_id
    except Exception:
        # If a cross-midnight slot reserved one day before colliding on the
        # next, release its partial reservation before returning the error.
        await _release_slot_reservations(
            doctor_id, appointment_id, reservation_id=reservation_id
        )
        raise


def _same_instant(left: datetime, right: datetime) -> bool:
    """Compare aware/naive stored Mongo UTC datetimes by their actual instant."""
    if left.tzinfo is None or left.utcoffset() is None:
        left = left.replace(tzinfo=timezone.utc)
    if right.tzinfo is None or right.utcoffset() is None:
        right = right.replace(tzinfo=timezone.utc)
    return left.astimezone(timezone.utc) == right.astimezone(timezone.utc)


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
    slot_minutes = await _check_slot(doctor_id, body.scheduled_at)
    appt = Appointment(
        patient_id=body.patient_id, patient_name=patient.get("full_name", ""),
        doctor_id=doctor_id, doctor_name=doctor_name, scheduled_at=body.scheduled_at,
        reason=body.reason, created_by=member["user_id"], created_by_name=member.get("name", ""),
    )
    reservation_id = await _reserve_slot(
        doctor_id, appt.id, appt.scheduled_at, slot_minutes
    )
    try:
        await db.appointments.insert_one(appt.model_dump())
    except Exception:
        if reservation_id:
            await _release_slot_reservations(
                doctor_id, appt.id, reservation_id=reservation_id
            )
        raise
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
    if body.to_status in {"completed", "cancelled", "no_show"}:
        await _release_slot_reservations(appt.get("doctor_id", ""), appt_id)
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
    if _same_instant(appt["scheduled_at"], body.scheduled_at):
        return Appointment(**appt)
    doctor_id = appt.get("doctor_id", "")
    slot_minutes = await _check_slot(doctor_id, body.scheduled_at, exclude_id=appt_id)
    new_reservation_id = await _reserve_slot(
        doctor_id, appt_id, body.scheduled_at, slot_minutes,
        ignore_appointment_id=appt_id,
    )
    result = await db.appointments.find_one_and_update(
        {"id": appt_id, "status": appt["status"], "scheduled_at": appt["scheduled_at"]},
        {"$set": {"scheduled_at": body.scheduled_at}},
        return_document=ReturnDocument.AFTER,
    )
    if result is None:
        if new_reservation_id:
            await _release_slot_reservations(
                doctor_id, appt_id, reservation_id=new_reservation_id
            )
        raise HTTPException(status_code=409, detail="Appointment changed; refresh and retry")
    await _release_slot_reservations(
        doctor_id, appt_id, keep_reservation_id=new_reservation_id
    )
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
