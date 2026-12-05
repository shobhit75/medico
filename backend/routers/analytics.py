"""Aggregate hospital operations analytics. No record-level output is exposed."""
import os
from datetime import datetime,timedelta
from zoneinfo import ZoneInfo
from fastapi import APIRouter,Depends,HTTPException
from lib.auth import current_member
from lib.db import db
from routers.operations import _local_range
from analytics.metrics import elapsed_minutes,average_minutes,utilization_percent

router=APIRouter(prefix="/api")
ALLOWED={"admin","doctor","nurse","front_desk"}

def _parse_time(value):
    if isinstance(value,datetime): return value
    if isinstance(value,str):
        try: return datetime.fromisoformat(value.replace("Z","+00:00"))
        except ValueError: return None
    return None

def _minutes_of_day(value:str)->int:
    try:
        hour,minute=(int(part) for part in value.split(":"))
        if hour not in range(24) or minute not in range(60): raise ValueError
        return hour*60+minute
    except (TypeError,ValueError):
        raise HTTPException(status_code=500,detail="Invalid clinician availability configuration")

@router.get("/analytics/operations")
async def operational_analytics(start:str|None=None,end:str|None=None,member:dict=Depends(current_member)):
    if member.get("role") not in ALLOWED:
        raise HTTPException(status_code=403,detail="Not allowed for your role")
    start_at,end_at=_local_range(start,end)
    appointment_query={"scheduled_at":{"$gte":start_at,"$lt":end_at}}
    availability_query={"active":True}
    if member["role"]=="doctor":
        appointment_query["doctor_id"]=member["user_id"]
        availability_query["doctor_id"]=member["user_id"]
    appointments=await db.appointments.find(appointment_query,{"_id":0}).to_list(5000)
    counts={}
    capacity_used_statuses={"scheduled","checked_in","in_consultation","completed","no_show"}
    for item in appointments:
        state=item.get("status","unknown")
        counts[state]=counts.get(state,0)+1

    local_zone=ZoneInfo(os.getenv("APP_TZ","Asia/Kolkata"))
    first_day=start_at.astimezone(local_zone).date()
    last_day=(end_at-timedelta(microseconds=1)).astimezone(local_zone).date()
    rules=await db.doctor_availability.find(availability_query,{"_id":0}).to_list(5000)
    capacity=0
    day=first_day
    while day<=last_day:
        for rule in rules:
            if rule.get("weekday")!=day.weekday(): continue
            opening=_minutes_of_day(rule.get("start_time",""))
            closing=_minutes_of_day(rule.get("end_time",""))
            slot=int(rule.get("slot_minutes",30))
            if slot<=0 or closing<=opening:
                raise HTTPException(status_code=500,detail="Invalid clinician availability configuration")
            capacity+=(closing-opening)//slot
        day+=timedelta(days=1)
    booked=sum(1 for item in appointments if item.get("status") in capacity_used_statuses)
    waits=[]; consults=[]
    for item in appointments:
        stamps=item.get("timestamps") or {}
        value=elapsed_minutes(_parse_time(stamps.get("checked_in_at")),_parse_time(stamps.get("consultation_started_at")))
        if value is not None: waits.append(value)
        value=elapsed_minutes(_parse_time(stamps.get("consultation_started_at")),_parse_time(stamps.get("completed_at")))
        if value is not None: consults.append(value)

    lab_query={"created_at":{"$gte":start_at,"$lt":end_at}}
    if member["role"]=="doctor":
        patient_ids=await db.patients.distinct("id",{"assigned_doctor_id":member["user_id"]})
        lab_query["patient_id"]={"$in":patient_ids}
    lab_orders=await db.lab_orders.find(lab_query,{"_id":0,"created_at":1,"completed_at":1,"status":1}).to_list(5000)
    turnaround=[]
    for order in lab_orders:
        value=elapsed_minutes(_parse_time(order.get("created_at")),_parse_time(order.get("completed_at")))
        if value is not None: turnaround.append(value)

    active_beds=await db.beds.count_documents({"active":True})
    occupied=await db.admissions.count_documents({"status":"admitted"})
    return {
        "period":{"start":start_at.isoformat(),"end_exclusive":end_at.isoformat()},
        "appointments":{"by_status":counts,"slots_used":booked,
            "total_slots":capacity,"remaining_slots":max(0,capacity-booked),
            "utilization_percent":utilization_percent(booked,capacity)},
        "waiting_time_minutes":{"average":average_minutes(waits),"sample_size":len(waits)},
        "consultation_duration_minutes":{"average":average_minutes(consults),"sample_size":len(consults)},
        "laboratory_turnaround_minutes":{"average":average_minutes(turnaround),"sample_size":len(turnaround),
            "completed_orders":sum(1 for item in lab_orders if item.get("status")=="completed")},
        "bed_utilization":{"active_beds":active_beds,"occupied_beds":occupied,
            "utilization_percent":utilization_percent(occupied,active_beds)},
    }
