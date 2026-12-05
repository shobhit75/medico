"""Hospital appointment wait-list API with compare-and-set transitions."""
from datetime import datetime,timezone
from fastapi import APIRouter,Depends,HTTPException
from pymongo import ReturnDocument
from lib.auth import current_member,ensure_patient_access
from lib.db import db
from models.waitlist import WaitlistCreate,WaitlistEntry,WaitlistStatusUpdate,WAITLIST_TRANSITIONS

router=APIRouter(prefix="/api")
READ_ROLES={"admin","doctor","nurse","front_desk"}
CREATE_ROLES={"admin","doctor","front_desk"}

@router.get("/waitlist",response_model=list[WaitlistEntry])
async def list_waitlist(status:str|None=None,member:dict=Depends(current_member)):
 if member.get("role") not in READ_ROLES: raise HTTPException(403,"Not allowed for your role")
 query={}
 if status in {"waiting","contacted","booked","cancelled"}: query["status"]=status
 if member["role"]=="doctor": query["doctor_id"]=member["user_id"]
 rows=await db.appointment_waitlist.find(query,{"_id":0}).sort([("priority_rank",-1),("created_at",1)]).to_list(500)
 return [WaitlistEntry(**row) for row in rows]

@router.post("/waitlist",response_model=WaitlistEntry,status_code=201)
async def add_waitlist_entry(body:WaitlistCreate,member:dict=Depends(current_member)):
 if member.get("role") not in CREATE_ROLES: raise HTTPException(403,"Not allowed for your role")
 patient=await db.patients.find_one({"id":body.patient_id})
 if not patient: raise HTTPException(404,"Patient not found")
 ensure_patient_access(member,patient)
 if patient.get("status")=="discharged": raise HTTPException(409,"Cannot wait-list a discharged patient")
 doctor_id=body.doctor_id
 doctor_name=""
 if member["role"]=="doctor":
  if doctor_id and doctor_id!=member["user_id"]: raise HTTPException(403,"Doctors may only manage their own wait-list")
  doctor_id=member["user_id"]
 if doctor_id:
  doctor=await db.users.find_one({"user_id":doctor_id,"role":"doctor"})
  if not doctor: raise HTTPException(422,"Selected clinician is not an active doctor")
  doctor_name=doctor.get("name","")
 record=WaitlistEntry(
  patient_id=patient["id"],patient_name=patient.get("full_name",""),
  doctor_id=doctor_id,doctor_name=doctor_name,
  requested_from=body.requested_from,requested_until=body.requested_until,
  priority=body.priority,priority_rank=2 if body.priority=="urgent" else 1,
  notes=body.notes.strip(),created_by=member["user_id"])
 await db.appointment_waitlist.insert_one(record.model_dump())
 await db.audit_logs.insert_one({"actor_id":member["user_id"],"actor_name":member.get("name",""),
  "actor_role":member.get("role",""),"action":"waitlist_create","entity":"appointment_waitlist",
  "entity_id":record.id,"details":{"patient_id":patient["id"],"priority":record.priority},
  "created_at":datetime.now(timezone.utc)})
 return record

@router.post("/waitlist/{entry_id}/status",response_model=WaitlistEntry)
async def transition_waitlist(entry_id:str,body:WaitlistStatusUpdate,member:dict=Depends(current_member)):
 if member.get("role") not in READ_ROLES: raise HTTPException(403,"Not allowed for your role")
 current=await db.appointment_waitlist.find_one({"id":entry_id},{"_id":0})
 if current is None: raise HTTPException(404,"Wait-list entry not found")
 if member["role"]=="doctor" and current.get("doctor_id")!=member["user_id"]:
  raise HTTPException(404,"Wait-list entry not found")
 patient=await db.patients.find_one({"id":current["patient_id"]})
 if patient is None: raise HTTPException(404,"Wait-list entry not found")
 ensure_patient_access(member,patient)
 if body.to_status not in WAITLIST_TRANSITIONS.get(current["status"],set()):
  raise HTTPException(409,f"Cannot move wait-list entry from {current['status']} to {body.to_status}")
 if body.to_status=="booked":
  if not body.appointment_id: raise HTTPException(422,"A booked wait-list entry must reference an appointment")
  appt=await db.appointments.find_one({"id":body.appointment_id,"patient_id":current["patient_id"]})
  if appt is None: raise HTTPException(422,"Appointment must belong to the wait-listed patient")
  if current.get("doctor_id") and appt.get("doctor_id")!=current["doctor_id"]:
   raise HTTPException(422,"Appointment clinician does not match the wait-list request")
 elif body.appointment_id:
  raise HTTPException(422,"appointment_id is only valid when booking an entry")
 now=datetime.now(timezone.utc)
 updates={"status":body.to_status,"updated_at":now,"appointment_id":body.appointment_id if body.to_status=="booked" else None}
 updated=await db.appointment_waitlist.find_one_and_update(
  {"id":entry_id,"status":current["status"]},{"$set":updates},return_document=ReturnDocument.AFTER)
 if updated is None: raise HTTPException(409,"Wait-list entry changed; refresh and retry")
 await db.audit_logs.insert_one({"actor_id":member["user_id"],"actor_name":member.get("name",""),
  "actor_role":member.get("role",""),"action":"waitlist_"+body.to_status,"entity":"appointment_waitlist",
  "entity_id":entry_id,"details":{"from_status":current["status"],"to_status":body.to_status},
  "created_at":now})
 return WaitlistEntry(**updated)
