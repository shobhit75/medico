from datetime import datetime,timedelta,timezone
import pytest
from pydantic import ValidationError
from models.consents import ConsentCreate
from security.consent import active_grant
from fhir.resources import patient_everything_bundle

def test_interoperability_consent_requires_an_aware_expiry():
 with pytest.raises(ValidationError):
  ConsentCreate(scope="interoperability",granted=True,source="portal",valid_until=datetime.now())
 grant=ConsentCreate(scope="interoperability",granted=True,source="portal",valid_until=datetime.now(timezone.utc)+timedelta(days=1))
 assert grant.granted

def test_expired_or_withdrawn_consent_does_not_authorize_export():
 now=datetime.now(timezone.utc)
 assert active_grant({"granted":True,"revoked_at":None,"valid_until":now+timedelta(days=1)},now)
 assert not active_grant({"granted":True,"revoked_at":None,"valid_until":now-timedelta(seconds=1)},now)
 assert not active_grant({"granted":False,"revoked_at":None,"valid_until":None},now)
 assert not active_grant({"granted":True,"revoked_at":now,"valid_until":None},now)

def test_fhir_bundle_uses_real_source_fields_and_resource_types():
 patient={"id":"p1","mrn":"MC-1","full_name":"Asha Rao","dob":"1990-01-02","sex":"female"}
 appointment={"id":"a1","patient_id":"p1","doctor_id":"d1","scheduled_at":now_utc(),"status":"scheduled"}
 lab={"id":"l1","patient_id":"p1","test_name":"Glucose","status":"completed",
      "created_at":now_utc(),"result_summary":"5.2 mmol/L","completed_at":now_utc()}
 bundle=patient_everything_bundle(patient,[appointment],[lab])
 resources=[entry["resource"] for entry in bundle["entry"]]
 assert bundle["resourceType"]=="Bundle" and bundle["total"]==4
 assert [r["resourceType"] for r in resources]==["Patient","Appointment","ServiceRequest","Observation"]
 assert resources[0]["identifier"][0]["value"]=="MC-1"

def now_utc():
 return datetime.now(timezone.utc)
