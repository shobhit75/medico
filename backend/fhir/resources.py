"""Small, explicit FHIR R4 resource subset for consent-authorized export."""
from datetime import datetime,timezone

APPOINTMENT_STATUS={
 "scheduled":"booked","checked_in":"arrived","in_consultation":"arrived",
 "completed":"fulfilled","cancelled":"cancelled","no_show":"noshow",
}
SERVICE_REQUEST_STATUS={
 "ordered":"active","collected":"active","processing":"active",
 "completed":"completed","cancelled":"revoked",
}

def _iso(value):
 if value is None: return None
 return value.isoformat() if isinstance(value,datetime) else str(value)

def patient_resource(patient:dict)->dict:
 full_name=str(patient.get("full_name","")).strip()
 parts=full_name.split()
 name={"text":full_name}
 if parts:
  name["family"]=parts[-1]
  name["given"]=parts[:-1] or [parts[0]]
 sex=patient.get("sex","unknown")
 gender=sex if sex in {"female","male","other"} else "unknown"
 birth=str(patient.get("dob",""))
 birth_date=birth[:10] if len(birth)>=10 else None
 resource={
  "resourceType":"Patient","id":patient["id"],
  "identifier":[{"system":"https://medicore.example/identifiers/mrn","value":patient.get("mrn","")}],
  "name":[name],"gender":gender,
 }
 if birth_date: resource["birthDate"]=birth_date
 return resource

def appointment_resource(appt:dict)->dict:
 status=APPOINTMENT_STATUS.get(appt.get("status"),"unknown")
 return {
  "resourceType":"Appointment","id":appt["id"],"status":status,
  "start":_iso(appt.get("scheduled_at")),
  "participant":[
   {"actor":{"reference":f"Patient/{appt.get('patient_id')}"},"status":"accepted"},
   *([{"actor":{"reference":f"Practitioner/{appt.get('doctor_id')}"},"status":"accepted"}] if appt.get("doctor_id") else []),
  ],
 }

def service_request_resource(order:dict)->dict:
 return {
  "resourceType":"ServiceRequest","id":order["id"],
  "status":SERVICE_REQUEST_STATUS.get(order.get("status"),"unknown"),
  "intent":"order",
  "code":{"text":order.get("test_name","Laboratory test")},
  "subject":{"reference":f"Patient/{order.get('patient_id')}"},
  "authoredOn":_iso(order.get("created_at")),
 }

def observation_resource(order:dict)->dict|None:
 value=str(order.get("result_summary") or "").strip()
 if not value: return None
 status="final" if order.get("status")=="completed" else "preliminary"
 resource={
  "resourceType":"Observation","id":f"{order['id']}-result","status":status,
  "code":{"text":order.get("test_name","Laboratory result")},
  "subject":{"reference":f"Patient/{order.get('patient_id')}"},
  "valueString":value,
 }
 if order.get("completed_at"): resource["effectiveDateTime"]=_iso(order["completed_at"])
 return resource

def patient_everything_bundle(patient:dict,appointments:list[dict],lab_orders:list[dict],now:datetime|None=None)->dict:
 resources=[patient_resource(patient)]
 resources.extend(appointment_resource(x) for x in appointments)
 for order in lab_orders:
  resources.append(service_request_resource(order))
  observation=observation_resource(order)
  if observation: resources.append(observation)
 stamp=now or datetime.now(timezone.utc)
 return {
  "resourceType":"Bundle","type":"collection","timestamp":_iso(stamp),"total":len(resources),
  "entry":[{"fullUrl":f"https://medicore.example/fhir/R4/{item['resourceType']}/{item['id']}","resource":item} for item in resources],
 }
