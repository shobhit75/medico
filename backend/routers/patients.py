"""Patient records: registry, intake, edits, care status, notes and timeline."""
import io
import logging
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from openpyxl import Workbook
from typing import Optional

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from lib.notifications import notify_user
from lib.notify import email_doctor_care_update
from models.appointments import Appointment
from models.dashboard import DashboardData
from models.patients import (
    PATIENT_STATUSES, NoteCreate, Patient, PatientCreate, PatientEvent,
    PatientStatusUpdate, PatientUpdate,
)

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

CLINICAL_ROLES = ("admin", "doctor", "nurse")
REVIEW_ROLES = ("admin", "doctor")
INTAKE_ROLES = ("admin", "doctor", "front_desk")
PATIENT_TRANSITIONS = {"intake": {"active"}, "active": {"discharged"}, "discharged": {"active"}}
STATUS_LABELS = {"intake": "Intake", "active": "Active care", "discharged": "Discharged"}


async def add_event(patient: dict, type_: str, content: str, member: dict, meta: dict | None = None) -> None:
    event = PatientEvent(
        patient_id=patient["id"], patient_name=patient.get("full_name", ""),
        type=type_, content=content, author_id=member.get("user_id", ""),
        author_name=member.get("name", ""), meta=meta or {},
    )
    await db.events.insert_one(event.model_dump())
    doctor_id = patient.get("assigned_doctor_id", "")
    if doctor_id and doctor_id != member.get("user_id"):
        await notify_user(
            doctor_id, "patient_update", "Patient record updated",
            f"A {type_.replace('_', ' ')} entry was added to an assigned patient record.",
            f"/patients/{patient['id']}",
        )


async def _patient_or_404(patient_id: str, member: dict | None = None) -> dict:
    if member is not None and member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access the patient registry")
    patient = await db.patients.find_one({"id": patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    if member is not None and member.get("role") == "doctor" and patient.get("assigned_doctor_id") != member.get("user_id"):
        # Record a denied cross-patient lookup without persisting the target ID,
        # MRN, name or any clinical content in the security event.
        await db.audit_logs.insert_one({
            "actor_id": member.get("user_id", ""),
            "actor_name": member.get("name", ""),
            "actor_role": member.get("role", ""),
            "action": "access_denied",
            "entity": "patient",
            "entity_id": "patient_scope_guard",
            "details": {"reason": "assigned_patient_scope_mismatch", "route": "patient_record"},
            "created_at": datetime.now(timezone.utc),
        })
        raise HTTPException(status_code=404, detail="Patient not found")
    if member is not None:
        ensure_patient_access(member, patient)
    return patient


def _mrn() -> str:
    return f"MC-{datetime.now(timezone.utc):%Y}-{secrets.token_hex(4).upper()}"


async def _resolve_doctor(doctor_id: str) -> tuple[str, str]:
    if not doctor_id:
        return "", ""
    doc_user = await db.users.find_one({"user_id": doctor_id, "role": {"$in": ["doctor", "admin"]}})
    if not doc_user:
        raise HTTPException(status_code=422, detail="Assigned clinician is not an active doctor")
    return doctor_id, doc_user.get("name", "")


@router.get("/patients", response_model=list[Patient])
async def list_patients(
    q: Optional[str] = None,
    status: Optional[str] = None,
    urgent: Optional[bool] = None,
    member: dict = Depends(current_member),
):
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access the patient registry")
    query: dict = {}
    if member["role"] == "doctor":
        query["assigned_doctor_id"] = member["user_id"]
    if status in PATIENT_STATUSES:
        query["status"] = status
    if urgent is not None:
        query["urgent"] = urgent
    if q and q.strip():
        safe = re.escape(q.strip())
        query["$or"] = [
            {"full_name": {"$regex": safe, "$options": "i"}},
            {"mrn": {"$regex": safe, "$options": "i"}},
        ]
    docs = await db.patients.find(query).sort("created_at", -1).to_list(500)
    return [Patient(**doc) for doc in docs]



@router.get("/patients/export.xlsx")
async def export_patients_excel(
    q: Optional[str] = None,
    status: Optional[str] = None,
    urgent: Optional[bool] = None,
    member: dict = Depends(current_member),
):
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access the patient registry")

    query: dict = {}
    if member["role"] == "doctor":
        query["assigned_doctor_id"] = member["user_id"]
    if status in PATIENT_STATUSES:
        query["status"] = status
    if urgent is not None:
        query["urgent"] = urgent
    if q and q.strip():
        safe = re.escape(q.strip())
        query["$or"] = [
            {"full_name": {"$regex": safe, "$options": "i"}},
            {"mrn": {"$regex": safe, "$options": "i"}},
        ]

    docs = await db.patients.find(query).sort("created_at", -1).to_list(500)

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Patients"
    sheet.append([
        "MRN", "Patient Name", "Date of Birth", "Sex",
        "Status", "Urgent", "Assigned Doctor",
    ])

    def safe_cell(value):
        text = "" if value is None else str(value)
        if text.startswith(("=", "+", "-", "@", "\t", "\r")):
            return "'" + text
        return text

    for doc in docs:
        raw_status = doc.get("status", "")
        sheet.append([
            safe_cell(doc.get("mrn")),
            safe_cell(doc.get("full_name")),
            safe_cell(doc.get("dob")),
            safe_cell(doc.get("sex")),
            safe_cell(STATUS_LABELS.get(raw_status, raw_status)),
            "Yes" if doc.get("urgent", False) else "No",
            safe_cell(doc.get("assigned_doctor_name") or "Unassigned"),
        ])

    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    for column, width in {
        "A": 20, "B": 28, "C": 16, "D": 12,
        "E": 18, "F": 12, "G": 28,
    }.items():
        sheet.column_dimensions[column].width = width

    output = io.BytesIO()
    workbook.save(output)
    output.seek(0)

    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="medicore-patients.xlsx"'},
    )


@router.post("/patients", response_model=Patient, status_code=201)
async def create_patient(body: PatientCreate, member: dict = Depends(current_member)):
    if member["role"] not in INTAKE_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    doctor_id = body.assigned_doctor_id or (member["user_id"] if member["role"] == "doctor" else "")
    if member["role"] == "doctor" and doctor_id != member["user_id"]:
        raise HTTPException(status_code=403, detail="Doctors may only assign patients to themselves")
    doctor_id, doctor_name = await _resolve_doctor(doctor_id)
    patient = Patient(
        **{**body.model_dump(), "assigned_doctor_id": doctor_id},
        mrn=_mrn(), created_by=member["user_id"],
        created_by_name=member.get("name", ""), assigned_doctor_name=doctor_name,
    )
    await db.patients.insert_one(patient.model_dump())
    await add_event(
        patient.model_dump(), "status_change",
        f"Patient registered — intake started ({patient.mrn})",
        member, meta={"to_status": "intake"},
    )
    await notify_user(
        member["user_id"], "patient_registered",
        "Patient registration recorded",
        "A new patient record was successfully registered.",
        f"/patients/{patient.id}",
    )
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
        if member["role"] == "doctor" and updates["assigned_doctor_id"] != member["user_id"]:
            raise HTTPException(status_code=403, detail="Doctors may only assign patients to themselves")
        doctor_id, doctor_name = await _resolve_doctor(updates["assigned_doctor_id"])
        updates["assigned_doctor_id"] = doctor_id
        updates["assigned_doctor_name"] = doctor_name
    if not updates:
        raise HTTPException(status_code=422, detail="Nothing to update")
    now = datetime.now(timezone.utc)
    updates["updated_at"] = now
    await db.patients.update_one({"id": patient_id}, {"$set": updates})
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "update", "entity": "patient",
        "entity_id": patient_id, "details": {"changed_fields": sorted(updates.keys())},
        "created_at": now,
    })
    return Patient(**{**patient, **updates})


@router.post("/patients/{patient_id}/status", response_model=Patient)
async def change_patient_status(patient_id: str, body: PatientStatusUpdate, member: dict = Depends(current_member)):
    if member["role"] not in REVIEW_ROLES:
        raise HTTPException(status_code=403, detail="Only doctors and admins change care status")
    patient = await _patient_or_404(patient_id, member)
    allowed = PATIENT_TRANSITIONS.get(patient["status"], set())
    if body.to_status not in allowed:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot move from {STATUS_LABELS[patient['status']]} to {STATUS_LABELS[body.to_status]}",
        )
    now = datetime.now(timezone.utc)
    result = await db.patients.update_one(
        {"id": patient_id, "status": patient["status"]},
        {"$set": {"status": body.to_status, "updated_at": now}},
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="Patient status changed; refresh and retry")
    updated = {**patient, "status": body.to_status, "updated_at": now}
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "status_change", "entity": "patient",
        "entity_id": patient_id, "details": {"from_status": patient["status"], "to_status": body.to_status},
        "created_at": now,
    })
    content = f"Care status changed: {STATUS_LABELS[patient['status']]} → {STATUS_LABELS[body.to_status]}"
    await add_event(updated, "status_change", content, member,
                    meta={"from_status": patient["status"], "to_status": body.to_status})
    if body.to_status in ("active", "discharged") and patient.get("assigned_doctor_id"):
        doctor = await db.users.find_one({"user_id": patient["assigned_doctor_id"]})
        if doctor and doctor.get("email"):
            await email_doctor_care_update(
                doctor["email"], patient, STATUS_LABELS[body.to_status], member.get("name", ""),
            )
    return Patient(**updated)


@router.post("/patients/{patient_id}/notes", response_model=PatientEvent, status_code=201)
async def add_note(patient_id: str, body: NoteCreate, member: dict = Depends(current_member)):
    if member["role"] not in CLINICAL_ROLES:
        raise HTTPException(status_code=403, detail="Only clinical staff can add clinical notes")
    patient = await _patient_or_404(patient_id, member)
    await db.patients.update_one({"id": patient_id}, {"$set": {"updated_at": datetime.now(timezone.utc)}})
    event = PatientEvent(
        patient_id=patient_id, patient_name=patient.get("full_name", ""), type="note",
        content=body.content.strip(), author_id=member["user_id"], author_name=member.get("name", ""),
    )
    await db.events.insert_one(event.model_dump())
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "add_note", "entity": "patient",
        "entity_id": patient_id, "details": {"event_id": event.id},
        "created_at": event.created_at,
    })
    doctor_id = patient.get("assigned_doctor_id", "")
    if doctor_id and doctor_id != member["user_id"]:
        await notify_user(doctor_id, "patient_update", "Patient note added", "A clinical note was added to an assigned patient record.", f"/patients/{patient_id}")
    return event


@router.get("/patients/{patient_id}/events", response_model=list[PatientEvent])
async def list_events(patient_id: str, member: dict = Depends(current_member)):
    await _patient_or_404(patient_id, member)
    docs = await db.events.find({"patient_id": patient_id}).sort("created_at", -1).to_list(500)
    return [PatientEvent(**doc) for doc in docs]


@router.get("/dashboard", response_model=DashboardData)
async def dashboard(member: dict = Depends(current_member)):
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role does not have access to the clinical dashboard")
    zone = ZoneInfo(os.getenv("APP_TZ", "Asia/Kolkata"))
    local_start = datetime.now(zone).replace(hour=0, minute=0, second=0, microsecond=0)
    today_start = local_start.astimezone(timezone.utc)
    today_end = (local_start + timedelta(days=1)).astimezone(timezone.utc)
    appt_query: dict = {
        "scheduled_at": {"$gte": today_start, "$lt": today_end},
        "status": {"$ne": "cancelled"},
    }
    patient_scope = {"assigned_doctor_id": member["user_id"]} if member["role"] == "doctor" else {}
    if member["role"] == "doctor":
        appt_query["doctor_id"] = member["user_id"]
    appts = await db.appointments.find(appt_query).sort("scheduled_at", 1).to_list(100)
    counts = {
        status: await db.patients.count_documents({**patient_scope, "status": status})
        for status in PATIENT_STATUSES
    }
    counts["appointments_today"] = len(appts)
    event_query: dict = {}
    if member["role"] == "doctor":
        patient_ids = await db.patients.distinct("id", patient_scope)
        event_query["patient_id"] = {"$in": patient_ids}
    events = await db.events.find(event_query).sort("created_at", -1).limit(12).to_list(12)
    return DashboardData(
        counts=counts,
        today_appointments=[Appointment(**appt) for appt in appts],
        recent_events=[PatientEvent(**event) for event in events],
    )
