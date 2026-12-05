"""Consent policy helpers shared by consent and FHIR endpoints."""
from datetime import datetime,timezone

def active_grant(record:dict|None,now:datetime|None=None)->bool:
 if not record or not record.get("granted") or record.get("revoked_at") is not None:
  return False
 moment=now or datetime.now(timezone.utc)
 expiry=record.get("valid_until")
 if expiry is None: return True
 if expiry.tzinfo is None or expiry.utcoffset() is None:
  return False
 return expiry>moment
