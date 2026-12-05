"""Wait-list request and controlled transition models."""
import uuid
from datetime import datetime,timezone
from typing import Literal
from pydantic import BaseModel,Field,field_validator,model_validator
from models.common import MongoAware

WAITLIST_TRANSITIONS={
 "waiting":{"contacted","cancelled"},
 "contacted":{"waiting","booked","cancelled"},
 "booked":set(),"cancelled":set(),
}

class WaitlistCreate(BaseModel):
 patient_id:str
 doctor_id:str=""
 requested_from:datetime
 requested_until:datetime
 priority:Literal["routine","urgent"]="routine"
 notes:str=Field(default="",max_length=1000)
 @field_validator("requested_from","requested_until")
 @classmethod
 def aware(cls,value):
  if value.tzinfo is None or value.utcoffset() is None: raise ValueError("Wait-list windows must include a timezone offset")
  return value
 @model_validator(mode="after")
 def ordered_window(self):
  if self.requested_until<self.requested_from: raise ValueError("requested_until must be at or after requested_from")
  if self.requested_until<=datetime.now(timezone.utc): raise ValueError("requested_until must be in the future")
  return self

class WaitlistStatusUpdate(BaseModel):
 to_status:Literal["waiting","contacted","booked","cancelled"]
 appointment_id:str|None=None

class WaitlistEntry(MongoAware):
 id:str=Field(default_factory=lambda:str(uuid.uuid4()))
 patient_id:str
 patient_name:str
 doctor_id:str=""
 doctor_name:str=""
 requested_from:datetime
 requested_until:datetime
 priority:Literal["routine","urgent"]="routine"
 priority_rank:int=1
 status:Literal["waiting","contacted","booked","cancelled"]="waiting"
 appointment_id:str|None=None
 notes:str=""
 created_by:str=""
 created_at:datetime=Field(default_factory=lambda:datetime.now(timezone.utc))
 updated_at:datetime=Field(default_factory=lambda:datetime.now(timezone.utc))
