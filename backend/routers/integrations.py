"""Strictly simulated email/SMS sandbox. This adapter performs no network calls."""
import os
import uuid
from datetime import datetime,timezone
from typing import Literal
from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,Field
from pymongo.errors import DuplicateKeyError
from lib.auth import require_role
from lib.db import db

router=APIRouter(prefix="/api")
class SandboxDispatch(BaseModel):
 channel:Literal["email","sms"]
 recipient_ref:str=Field(pattern=r"^TEST-[A-Z0-9_-]{3,36}$")
 template_id:str=Field(pattern=r"^[a-z0-9_.-]{2,60}$")
 idempotency_key:str=Field(pattern=r"^[A-Za-z0-9_-]{8,100}$")

@router.post("/integrations/sandbox/messages",status_code=202)
async def dispatch_sandbox_message(body:SandboxDispatch,admin:dict=Depends(require_role("admin"))):
 if os.getenv("INTEGRATION_MODE","").lower()!="sandbox":
  raise HTTPException(404,"Sandbox integration is disabled")
 now=datetime.now(timezone.utc)
 message={
  "id":str(uuid.uuid4()),"channel":body.channel,"recipient_ref":body.recipient_ref,
  "template_id":body.template_id,"idempotency_key":body.idempotency_key,
  "provider":"medicore-local-sandbox","status":"simulated","delivery_attempted":False,
  "created_by":admin["user_id"],"created_at":now,
 }
 try:
  await db.integration_sandbox_messages.insert_one(message)
 except DuplicateKeyError:
  previous=await db.integration_sandbox_messages.find_one({"idempotency_key":body.idempotency_key},{"_id":0})
  if previous is None: raise HTTPException(409,"Idempotency conflict; retry with a new key")
  return previous
 await db.audit_logs.insert_one({
  "actor_id":admin["user_id"],"actor_name":admin.get("name",""),"actor_role":admin.get("role",""),
  "action":"sandbox_notification","entity":"integration_message","entity_id":message["id"],
  "details":{"channel":body.channel,"template_id":body.template_id,"simulated":True},
  "created_at":now})
 return message
