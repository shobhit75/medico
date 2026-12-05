"""Immutable consent records for patient data-use purposes."""
import uuid
from datetime import datetime,timezone
from typing import Literal
from pydantic import BaseModel,Field,field_validator
from models.common import MongoAware

ConsentScope=Literal["treatment","records","interoperability","analytics","notifications"]
ConsentSource=Literal["paper","portal","verbal","other"]

class ConsentCreate(BaseModel):
 scope:ConsentScope
 granted:bool
 source:ConsentSource
 reference_code:str=Field(default="",max_length=100)
 valid_until:datetime|None=None
 @field_validator("valid_until")
 @classmethod
 def validate_expiry(cls,value):
  if value is not None:
   if value.tzinfo is None or value.utcoffset() is None: raise ValueError("valid_until must include a timezone offset")
   if value<=datetime.now(timezone.utc): raise ValueError("valid_until must be in the future")
  return value

class ConsentRecord(MongoAware):
 id:str=Field(default_factory=lambda:str(uuid.uuid4()))
 patient_id:str
 scope:ConsentScope
 granted:bool
 source:ConsentSource
 reference_code:str=""
 recorded_by:str=""
 recorded_by_name:str=""
 recorded_at:datetime=Field(default_factory=lambda:datetime.now(timezone.utc))
 valid_until:datetime|None=None
 revoked_at:datetime|None=None
