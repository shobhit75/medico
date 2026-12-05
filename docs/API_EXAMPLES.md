# MediCore API examples (synthetic values only)

FastAPI publishes the machine-readable OpenAPI contract at `/openapi.json` and interactive Swagger UI at `/docs` in a configured development environment. These examples complement that contract and use synthetic IDs; they are not live patient records.

## Create an appointment

```http
POST /api/appointments
Content-Type: application/json

{
  "patient_id": "synthetic-patient-001",
  "doctor_id": "synthetic-doctor-001",
  "scheduled_at": "2026-12-08T09:30:00+05:30",
  "reason": "Routine review"
}
```

## Add a patient to the wait-list

```http
POST /api/waitlist
Content-Type: application/json

{
  "patient_id": "synthetic-patient-001",
  "doctor_id": "synthetic-doctor-001",
  "requested_from": "2026-12-08T09:00:00+05:30",
  "requested_until": "2026-12-08T12:00:00+05:30",
  "priority": "routine",
  "notes": "Synthetic example"
}
```

A booking transition must reference an appointment for the same patient:

```http
POST /api/waitlist/synthetic-waitlist-001/status
Content-Type: application/json

{
  "to_status": "booked",
  "appointment_id": "synthetic-appointment-001"
}
```

## Record interoperability consent

```http
POST /api/patients/synthetic-patient-001/consents
Content-Type: application/json

{
  "scope": "interoperability",
  "granted": true,
  "source": "portal",
  "reference_code": "SYNTHETIC-CONSENT-001"
}
```

A current interoperability grant is required for:

```http
GET /fhir/R4/Patient/synthetic-patient-001/$everything
```

The exporter is a bounded FHIR R4-style subset and has not been validated against a production FHIR server or external conformance suite.

## Simulate an email/SMS dispatch

```http
POST /api/integrations/sandbox/messages
Content-Type: application/json

{
  "channel": "sms",
  "recipient_ref": "TEST-RECIPIENT-01",
  "template_id": "appointment.reminder",
  "idempotency_key": "synthetic-message-0001"
}
```

This endpoint stores a simulation record only; it does not send a real email or SMS.

## Success and error response examples

The generated OpenAPI document is the source of truth for each response model. The examples above use synthetic values only.

| Operation | Successful response | Common errors |
|---|---:|---|
| `POST /api/appointments` | `201 Created` with the appointment resource | `403` role or patient-scope denial; `404` missing/out-of-scope patient; `409` slot/clinician conflict or discharged patient; `422` invalid or timezone-naive input |
| `POST /api/waitlist` | `201 Created` with the wait-list entry | `403` role or patient-scope denial; `404` missing patient; `422` invalid time window |
| `POST /api/patients/{patient_id}/consents` | `201 Created` with an append-only consent record | `403` role or patient-scope denial; `404` missing patient; `422` invalid source/scope or timezone-naive expiry |
| `GET /fhir/R4/Patient/{patient_id}/$everything` | `200 OK` with a FHIR Bundle subset | `403` role/patient-scope denial or absent/expired interoperability consent; `404` patient not found |

Protected operations require a valid Clerk session token. Import the Postman collection artifact from the CI run matching the commit SHA; set `baseUrl` and a short-lived `clerkSessionToken`. Never save live credentials in the exported collection.

## Exporting the current API surface

CI generates `MediCore.postman_collection.json` from the registered FastAPI OpenAPI operations and uploads it as a commit-keyed artifact named `medicore-postman-collection-<commit SHA>`. The generated collection is not a substitute for the OpenAPI request/response schemas; it provides an importable endpoint catalogue with method, parameters, operation descriptions and auth configuration.