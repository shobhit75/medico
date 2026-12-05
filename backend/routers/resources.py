"""Hospital resource directory and doctor scheduling configuration."""
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from lib.auth import current_member
from lib.db import db
from models.resources import (
    Bed, BedCreate, Department, DepartmentCreate, DepartmentUpdate,
    DoctorAvailability, DoctorAvailabilityCreate, Ward, WardCreate,
)

router = APIRouter(prefix="/api")
RESOURCE_READ_ROLES = {"admin", "doctor", "nurse", "front_desk"}


def _read_access(member: dict) -> None:
    if member.get("role") not in RESOURCE_READ_ROLES:
        raise HTTPException(status_code=403, detail="Your role cannot access hospital resource directories")


def _admin(member: dict) -> None:
    if member.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Administrator access is required")


@router.get("/departments", response_model=list[Department])
async def list_departments(include_inactive: bool = False, member: dict = Depends(current_member)):
    _read_access(member)
    query = {} if include_inactive and member["role"] == "admin" else {"active": True}
    docs = await db.departments.find(query).sort("name", 1).to_list(500)
    return [Department(**doc) for doc in docs]


@router.post("/departments", response_model=Department, status_code=201)
async def create_department(body: DepartmentCreate, member: dict = Depends(current_member)):
    _admin(member)
    record = Department(
        name=body.name.strip(), code=body.code.upper(), description=body.description.strip(),
    )
    try:
        await db.departments.insert_one(record.model_dump())
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="A department with that code already exists")
    return record


@router.patch("/departments/{department_id}", response_model=Department)
async def update_department(department_id: str, body: DepartmentUpdate, member: dict = Depends(current_member)):
    _admin(member)
    updates = body.model_dump(exclude_unset=True, exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="Nothing to update")
    updates["updated_at"] = datetime.now(timezone.utc)
    doc = await db.departments.find_one_and_update(
        {"id": department_id}, {"$set": updates}, return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Department not found")
    return Department(**doc)


@router.get("/wards", response_model=list[Ward])
async def list_wards(member: dict = Depends(current_member)):
    _read_access(member)
    docs = await db.wards.find({"active": True}).sort("name", 1).to_list(500)
    return [Ward(**doc) for doc in docs]


@router.post("/wards", response_model=Ward, status_code=201)
async def create_ward(body: WardCreate, member: dict = Depends(current_member)):
    _admin(member)
    department_name = ""
    if body.department_id:
        department = await db.departments.find_one({"id": body.department_id, "active": True})
        if not department:
            raise HTTPException(status_code=422, detail="Department not found or inactive")
        department_name = department["name"]
    ward = Ward(
        name=body.name.strip(), department_id=body.department_id,
        department_name=department_name, description=body.description.strip(),
    )
    try:
        await db.wards.insert_one(ward.model_dump())
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="That ward already exists in the selected department")
    return ward


@router.get("/beds", response_model=list[Bed])
async def list_beds(ward_id: str | None = None, member: dict = Depends(current_member)):
    _read_access(member)
    query = {"active": True}
    if ward_id:
        query["ward_id"] = ward_id
    docs = await db.beds.find(query).sort([("ward_name", 1), ("code", 1)]).to_list(2000)
    active_admissions = await db.admissions.find(
        {"status": "admitted"}, {"_id": 0, "bed_id": 1, "ward": 1, "bed": 1}
    ).to_list(5000)
    occupied_ids = {row.get("bed_id") for row in active_admissions if row.get("bed_id")}
    occupied_legacy = {(row.get("ward", "").casefold(), row.get("bed", "").casefold()) for row in active_admissions}
    return [
        Bed(**{
            **doc,
            "occupied": doc["id"] in occupied_ids
                or (doc.get("ward_name", "").casefold(), doc.get("code", "").casefold()) in occupied_legacy,
        })
        for doc in docs
    ]


@router.post("/wards/{ward_id}/beds", response_model=Bed, status_code=201)
async def create_bed(ward_id: str, body: BedCreate, member: dict = Depends(current_member)):
    _admin(member)
    ward = await db.wards.find_one({"id": ward_id, "active": True})
    if not ward:
        raise HTTPException(status_code=404, detail="Active ward not found")
    bed = Bed(ward_id=ward_id, ward_name=ward["name"], code=body.code.upper(), category=body.category)
    try:
        await db.beds.insert_one(bed.model_dump())
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="That bed code already exists in this ward")
    return bed


@router.get("/doctor-availability", response_model=list[DoctorAvailability])
async def list_doctor_availability(doctor_id: str | None = None, member: dict = Depends(current_member)):
    _read_access(member)
    if member["role"] == "doctor":
        if doctor_id and doctor_id != member["user_id"]:
            raise HTTPException(status_code=403, detail="Doctors can only view their own schedule")
        doctor_id = member["user_id"]
    query = {"active": True}
    if doctor_id:
        query["doctor_id"] = doctor_id
    docs = await db.doctor_availability.find(query).sort([("doctor_name", 1), ("weekday", 1)]).to_list(1000)
    return [DoctorAvailability(**doc) for doc in docs]


@router.put("/doctor-availability", response_model=DoctorAvailability)
async def upsert_doctor_availability(body: DoctorAvailabilityCreate, member: dict = Depends(current_member)):
    doctor_id = body.doctor_id
    if member["role"] == "doctor":
        if doctor_id and doctor_id != member["user_id"]:
            raise HTTPException(status_code=403, detail="Doctors can only edit their own schedule")
        doctor_id = member["user_id"]
    elif member["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only doctors and administrators can edit schedules")
    doctor = await db.users.find_one({"user_id": doctor_id, "role": "doctor"})
    if not doctor:
        raise HTTPException(status_code=422, detail="Selected account is not an active doctor")
    values = {
        "doctor_id": doctor_id, "doctor_name": doctor.get("name", ""),
        "weekday": body.weekday, "start_time": body.start_time,
        "end_time": body.end_time, "slot_minutes": body.slot_minutes,
        "active": body.active, "updated_at": datetime.now(timezone.utc),
    }
    doc = await db.doctor_availability.find_one_and_update(
        {"doctor_id": doctor_id, "weekday": body.weekday},
        {"$set": values, "$setOnInsert": {"id": str(uuid.uuid4())}},
        upsert=True, return_document=ReturnDocument.AFTER,
    )
    return DoctorAvailability(**doc)


@router.delete("/doctor-availability/{schedule_id}")
async def delete_doctor_availability(schedule_id: str, member: dict = Depends(current_member)):
    query = {"id": schedule_id}
    if member["role"] == "doctor":
        query["doctor_id"] = member["user_id"]
    elif member["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only doctors and administrators can edit schedules")
    result = await db.doctor_availability.update_one(query, {"$set": {"active": False, "updated_at": datetime.now(timezone.utc)}})
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Schedule not found")
    return {"status": "inactive"}
