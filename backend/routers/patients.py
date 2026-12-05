"""Patient records: registry, intake, edits, status transitions, notes, timeline."""

import logging
import re
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from lib.notify import email_doctor_care_update
from models.dashboard import DashboardData
from models.patients import (PATIENT_STATUSES, NoteCreate, Patient, PatientCreate,
                             PatientEvent, PatientStatusUpdate, PatientUpdate)

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

# Who may do what: admins and doctors drive the care pipeline, nurses chart,
# front desk runs intake and scheduling.
CLINICAL_ROLES = ("admin", "doctor", "nurse")
REVIEW_ROLES = ("admin", "doctor")
INTAKE_ROLES = ("admin", "doctor", "front_desk")

PATIENT_TRANSITIONS = {"intake": {"active"}, "active": {"discharged"}, "discharged": {"active"}}
STATUS_LABELS = {"intake": "Intake", "active": "Active care", "discharged": "Discharged"}


async def add_event(patient: dict, type_: str, content: str, member: dict, meta: dict | None = None) -> None:
    event = PatientEvent(patient_id=patient["id"], patient_name=patient.get("full_name", ""),
                         type=type_, content=content, author_id=member.get("user_id", ""),
                         author_name=member.get("name", ""), meta=meta or {})
    await db.events.insert_one(event.model_dump())


async def _patient_or_404(patient_id: str, member: dict | None = None) -> dict:
    patient = await db.patients.find_one({"id": patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    return patient


def _mrn() -> str:
    import secrets\n    return f"MC-{datetime.now(timezone.utc):%Y}-{secrets.token_hex(4).upper()}"


@router.get("/patients", response_model=list[Patient])
async def list_patients(
    q: Optional[str] = None,
    status: Optional[str] = None,
    urgent: Optional[bool] = None,
    member: dict = Depends(current_member),
):
    query: dict = {}
    if status in PATIENT_STATUSES:
        query["status"] = status
    if urgent is not None:
        query["urgent"] = urgent
    if q:
        safe = re.escape(q.strip())
        query["$or"] = [{"full_name": {"$regex": safe, "$options": "i"}},
                        {"mrn": {"$regex": safe, "$options": "i"}}]
    docs = await db.patients.find(query).sort("created_at", -1).to_list(500)
    return [Patient(**doc) for doc in docs]


@router.post("/patients", response_model=Patient, status_code=201)
async def create_patient(body: PatientCreate, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    doctor_name = ""
    if body.assigned_doctor_id:
        doc_user = await db.users.find_one({"user_id": body.assigned_doctor_id})
        doctor_name = (doc_user or {}).get("name", "")
    patient = Patient(**{**body.model_dump(), "assigned_doctor_id": doctor_id}, mrn=_mrn(), created_by=member["user_id"],
                      created_by_name=member.get("name", ""), assigned_doctor_name=doctor_name)
    await db.patients.insert_one(patient.model_dump())
    await add_event(patient.model_dump(), "status_change",
                    f"Patient registered — intake started ({patient.mrn})", member,
                    meta={"to_status": "intake"})
    return patient


@router.get("/patients/{patient_id}", response_model=Patient)
async def get_patient(patient_id: str, member: dict = Depends(current_member)):
    return Patient(**await _patient_or_404(patient_id, member))


@router.patch("/patients/{patient_id}", response_model=Patient)
async def update_patient(patient_id: str, body: PatientUpdate, member: dict = Depends(current_member)):
    if member["role"] not in CLINICAL_ROLES and member["role"] != "front_desk":
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    patient = await _patient_or_404(patient_id, member)
    updates = body.model_dump(exclude_unset=True, exclude_none=True)
    if "urgent" in updates and member["role"] not in CLINICAL_ROLES:
        raise HTTPException(status_code=403, detail="Only clinical staff can change urgency")
    if "assigned_doctor_id" in updates:
        if member["role"] not in REVIEW_ROLES:
            raise HTTPException(status_code=403, detail="Only doctors and admins can assign patients")
        doctor_name = ""
        if updates["assigned_doctor_id"]:
            doc_user = await db.users.find_one({"user_id": updates["assigned_doctor_id"]})
            doctor_name = (doc_user or {}).get("name", "")
        updates["assigned_doctor_name"] = doctor_name
    if not updates:
        raise HTTPException(status_code=422, detail="Nothing to update")
    updates["updated_at"] = datetime.now(timezone.utc)
    await db.patients.update_one({"id": patient_id}, {"$set": updates})
    return Patient(**{**patient, **updates})


@router.post("/patients/{patient_id}/status", response_model=Patient)
async def change_patient_status(patient_id: str, body: PatientStatusUpdate,
                                member: dict = Depends(current_member)):
    if member["role"] not in REVIEW_ROLES:
        raise HTTPException(status_code=403, detail="Only doctors and admins change care status")
    patient = await _patient_or_404(patient_id)
    allowed = PATIENT_TRANSITIONS.get(patient["status"], set())
    if body.to_status not in allowed:
        raise HTTPException(status_code=400,
                            detail=f"Cannot move from {STATUS_LABELS[patient['status']]} to {STATUS_LABELS[body.to_status]}")
    now = datetime.now(timezone.utc)
    await db.patients.update_one({"id": patient_id}, {"$set": {"status": body.to_status, "updated_at": now}})
    updated = {**patient, "status": body.to_status, "updated_at": now}
    content = (f"Care status changed: {STATUS_LABELS[patient['status']]} → {STATUS_LABELS[body.to_status]}")
    await add_event(updated, "status_change", content, member, meta={"from_status": patient["status"], "to_status": body.to_status})
    if body.to_status in ("active", "discharged") and patient.get("assigned_doctor_id"):
        doctor = await db.users.find_one({"user_id": patient["assigned_doctor_id"]})
        if doctor and doctor.get("email"):
            await email_doctor_care_update(doctor["email"], patient, STATUS_LABELS[body.to_status], member.get("name", ""))
    return Patient(**updated)


@router.post("/patients/{patient_id}/notes", response_model=PatientEvent, status_code=201)
async def add_note(patient_id: str, body: NoteCreate, member: dict = Depends(current_member)):
    if member["role"] not in CLINICAL_ROLES:
        raise HTTPException(status_code=403, detail="Only clinical staff can add clinical notes")
    patient = await _patient_or_404(patient_id)
    await db.patients.update_one({"id": patient_id}, {"$set": {"updated_at": datetime.now(timezone.utc)}})
    event = PatientEvent(patient_id=patient_id, patient_name=patient.get("full_name", ""), type="note",
                         content=body.content.strip(), author_id=member["user_id"], author_name=member.get("name", ""))
    await db.events.insert_one(event.model_dump())
    return event


@router.get("/patients/{patient_id}/events", response_model=list[PatientEvent])
async def list_events(patient_id: str, member: dict = Depends(current_member)):
    await _patient_or_404(patient_id)
    docs = await db.events.find({"patient_id": patient_id}).sort("created_at", -1).to_list(500)
    return [PatientEvent(**doc) for doc in docs]


@router.get("/dashboard", response_model=DashboardData)
async def dashboard(member: dict = Depends(current_member)):
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    today_end = today_start.replace(hour=23, minute=59, second=59, microsecond=999999)
    appts = await db.appointments.find(
        {"scheduled_at": {"$gte": today_start, "$lte": today_end}, "status": {"$ne": "cancelled"}}
    ).sort("scheduled_at", 1).to_list(100)
    patient_scope = {"assigned_doctor_id": member["user_id"]} if member["role"] == "doctor" else {}\n    counts = {s: await db.patients.count_documents({**patient_scope, "status": s}) for s in PATIENT_STATUSES}
    counts["appointments_today"] = len(appts)
    event_query = {}\n    if member["role"] == "doctor":\n        ids = await db.patients.distinct("id", patient_scope)\n        event_query["patient_id"] = {"$in": ids}\n    events = await db.events.find(event_query).sort("created_at", -1).limit(12).to_list(12)
    return DashboardData(counts=counts,
                         today_appointments=[Appointment(**a) for a in appts],
                         recent_events=[PatientEvent(**e) for e in events])
