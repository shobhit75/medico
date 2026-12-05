"""Operational reporting and append-only audit review endpoints."""
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query

from lib.auth import current_member
from lib.db import db

router = APIRouter(prefix="/api")
REPORT_ROLES = {"admin", "doctor", "nurse", "front_desk"}


def _local_range(start: str | None, end: str | None) -> tuple[datetime, datetime]:
    zone = ZoneInfo(os.getenv("APP_TZ", "Asia/Kolkata"))
    now = datetime.now(zone)
    try:
        local_start = datetime.strptime(start, "%Y-%m-%d").replace(tzinfo=zone) if start else now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        local_end = datetime.strptime(end, "%Y-%m-%d").replace(tzinfo=zone) + timedelta(days=1) if end else now + timedelta(days=1)
    except ValueError:
        raise HTTPException(status_code=422, detail="Dates must use YYYY-MM-DD")
    if local_end <= local_start:
        raise HTTPException(status_code=422, detail="End date must be after start date")
    if local_end - local_start > timedelta(days=366):
        raise HTTPException(status_code=422, detail="Report range cannot exceed 366 days")
    return local_start.astimezone(timezone.utc), local_end.astimezone(timezone.utc)


@router.get("/reports/summary")
async def report_summary(
    start: str | None = None,
    end: str | None = None,
    member: dict = Depends(current_member),
):
    if member.get("role") not in REPORT_ROLES:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    start_at, end_at = _local_range(start, end)
    patient_scope: dict = {}
    if member["role"] == "doctor":
        patient_ids = await db.patients.distinct("id", {"assigned_doctor_id": member["user_id"]})
        patient_scope = {"patient_id": {"$in": patient_ids}}

    patients = {
        status: await db.patients.count_documents({**(
            {"assigned_doctor_id": member["user_id"]} if member["role"] == "doctor" else {}
        ), "status": status})
        for status in ("intake", "active", "discharged")
    }
    appointments_query = {**patient_scope, "scheduled_at": {"$gte": start_at, "$lt": end_at}}
    appointment_rows = await db.appointments.aggregate([
        {"$match": appointments_query},
        {"$group": {"_id": "$status", "count": {"$sum": 1}}},
    ]).to_list(20)
    lab_rows = await db.lab_orders.aggregate([
        {"$match": {**patient_scope, "created_at": {"$gte": start_at, "$lt": end_at}}},
        {"$group": {"_id": "$status", "count": {"$sum": 1}}},
    ]).to_list(20)
    admissions = {
        "active": await db.admissions.count_documents({**patient_scope, "status": "admitted"}),
        "discharged_in_range": await db.admissions.count_documents({
            **patient_scope, "status": "discharged",
            "discharged_at": {"$gte": start_at, "$lt": end_at},
        }),
    }
    response = {
        "period": {"start": start_at.isoformat(), "end_exclusive": end_at.isoformat()},
        "patients": patients,
        "appointments": {row["_id"]: row["count"] for row in appointment_rows},
        "laboratory": {row["_id"]: row["count"] for row in lab_rows},
        "admissions": admissions,
    }
    if member["role"] in {"admin", "front_desk"}:
        invoice_rows = await db.invoices.aggregate([
            {"$match": {"created_at": {"$gte": start_at, "$lt": end_at}, "status": {"$ne": "void"}}},
            {"$group": {
                "_id": "$currency",
                "invoiced_minor": {"$sum": "$total_minor"},
                "paid_minor": {"$sum": "$amount_paid_minor"},
                "invoice_count": {"$sum": 1},
            }},
        ]).to_list(20)
        response["billing"] = {
            row["_id"]: {
                "invoiced_minor": row["invoiced_minor"],
                "paid_minor": row["paid_minor"],
                "outstanding_minor": row["invoiced_minor"] - row["paid_minor"],
                "invoice_count": row["invoice_count"],
            }
            for row in invoice_rows
        }
    response["resource_utilization"] = {
        "active_beds": await db.beds.count_documents({"active": True}),
        "occupied_beds": await db.admissions.count_documents({"status": "admitted"}),
        "active_doctor_schedules": await db.doctor_availability.count_documents({"active": True}),
    }
    return response


@router.get("/audit-logs")
async def list_audit_logs(
    entity: str | None = Query(default=None, max_length=80),
    actor_id: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=100, ge=1, le=500),
    before: datetime | None = None,
    member: dict = Depends(current_member),
):
    if member.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Administrator access is required")
    query: dict = {}
    if entity:
        query["entity"] = entity
    if actor_id:
        query["actor_id"] = actor_id
    if before:
        if before.tzinfo is None:
            raise HTTPException(status_code=422, detail="before must include a timezone offset")
        query["created_at"] = {"$lt": before}
    rows = await db.audit_logs.find(query, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    return {"items": rows, "count": len(rows)}
