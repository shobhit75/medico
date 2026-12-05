"""Patient consent lifecycle. Records are append-only; withdrawal creates a new record."""
from datetime import datetime,timezone
from fastapi import APIRouter,Depends,HTTPException
from lib.auth import current_member,ensure_patient_access
from lib.db import db
from models.consents import ConsentCreate,ConsentRecord,ConsentScope

router=APIRouter(prefix="/api")
CONSENT_ROLES={"admin","doctor","nurse"}

async def _scoped_patient(patient_id:str,member:dict)->dict:
 patient=await db.patients.find_one({"id":patient_id})
 if patient is None: raise HTTPException(404,"Patient not found")
 ensure_patient_access(member,patient)
 return patient

@router.get("/patients/{patient_id}/consents",response_model=list[ConsentRecord])
async def list_consents(patient_id:str,member:dict=Depends(current_member)):
 if member.get("role") not in CONSENT_ROLES: raise HTTPException(403,"Not allowed for your role")
 await _scoped_patient(patient_id,member)
 rows=await db.consents.find({"patient_id":patient_id},{"_id":0}).sort("recorded_at",-1).to_list(200)
 return [ConsentRecord(**row) for row in rows]

@router.post("/patients/{patient_id}/consents",response_model=ConsentRecord,status_code=201)
async def record_consent(patient_id:str,body:ConsentCreate,member:dict=Depends(current_member)):
 if member.get("role") not in CONSENT_ROLES: raise HTTPException(403,"Not allowed for your role")
 await _scoped_patient(patient_id,member)
 now=datetime.now(timezone.utc)
 record=ConsentRecord(
  patient_id=patient_id,scope=body.scope,granted=body.granted,source=body.source,
  reference_code=body.reference_code.strip(),recorded_by=member["user_id"],
  recorded_by_name=member.get("name",""),recorded_at=now,
  valid_until=body.valid_until,revoked_at=None)
 await db.consents.insert_one(record.model_dump())
 await db.audit_logs.insert_one({
  "actor_id":member["user_id"],"actor_name":member.get("name",""),"actor_role":member.get("role",""),
  "action":"consent_record","entity":"consent","entity_id":record.id,
  "details":{"patient_id":patient_id,"scope":record.scope,"granted":record.granted},
  "created_at":now})
 return record

@router.post("/patients/{patient_id}/consents/{scope}/revoke",response_model=ConsentRecord,status_code=201)
async def revoke_consent(patient_id:str,scope:ConsentScope,member:dict=Depends(current_member)):
 if member.get("role") not in CONSENT_ROLES: raise HTTPException(403,"Not allowed for your role")
 await _scoped_patient(patient_id,member)
 previous=await db.consents.find_one(
  {"patient_id":patient_id,"scope":scope},{"_id":0},sort=[("recorded_at",-1)])
 from security.consent import active_grant
 if not active_grant(previous):
  raise HTTPException(409,"No active grant exists for this consent scope")
 now=datetime.now(timezone.utc)
 record=ConsentRecord(patient_id=patient_id,scope=scope,granted=False,source="other",
  reference_code="withdrawn",recorded_by=member["user_id"],recorded_by_name=member.get("name",""),
  recorded_at=now,revoked_at=now)
 await db.consents.insert_one(record.model_dump())
 await db.audit_logs.insert_one({
  "actor_id":member["user_id"],"actor_name":member.get("name",""),"actor_role":member.get("role",""),
  "action":"consent_revoke","entity":"consent","entity_id":record.id,
  "details":{"patient_id":patient_id,"scope":scope},"created_at":now})
 return record
