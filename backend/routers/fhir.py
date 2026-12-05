"""Consent-gated FHIR R4-style Patient $everything export."""
from datetime import datetime,timezone
from fastapi import APIRouter,Depends,HTTPException
from lib.auth import current_member,ensure_patient_access
from lib.db import db
from security.consent import active_grant
from fhir.resources import patient_everything_bundle

router=APIRouter(prefix="/fhir/R4")
EXPORT_ROLES={"admin","doctor"}

@router.get("/Patient/{patient_id}/$everything")
async def export_patient_everything(patient_id:str,member:dict=Depends(current_member)):
 if member.get("role") not in EXPORT_ROLES:
  raise HTTPException(403,"FHIR export is restricted to administrators and treating doctors")
 patient=await db.patients.find_one({"id":patient_id},{"_id":0})
 if patient is None: raise HTTPException(404,"Patient not found")
 ensure_patient_access(member,patient)
 consent=await db.consents.find_one(
  {"patient_id":patient_id,"scope":"interoperability"},{"_id":0},sort=[("recorded_at",-1)])
 if not active_grant(consent):
  raise HTTPException(403,"Active interoperability consent is required")
 appointments=await db.appointments.find({"patient_id":patient_id},{"_id":0}).sort("scheduled_at",1).to_list(500)
 lab_orders=await db.lab_orders.find({"patient_id":patient_id},{"_id":0}).sort("created_at",1).to_list(500)
 bundle=patient_everything_bundle(patient,appointments,lab_orders,datetime.now(timezone.utc))
 await db.audit_logs.insert_one({
  "actor_id":member["user_id"],"actor_name":member.get("name",""),"actor_role":member.get("role",""),
  "action":"fhir_export","entity":"patient","entity_id":patient_id,
  "details":{"bundle_total":bundle["total"],"format":"FHIR-R4-subset"},
  "created_at":datetime.now(timezone.utc)})
 return bundle
