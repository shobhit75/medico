# FHIR and notification sandbox

- Export endpoint: `GET /fhir/R4/Patient/{patient_id}/$everything`.
- Requires an active interoperability consent record. Consent withdrawal appends a denying record and disables later exports.
- Only administrator and treating-doctor roles may export; doctor exports are limited to assigned patients.
- Resources are a bounded FHIR R4-style subset: Patient, Appointment, ServiceRequest and Observation (text lab result summaries only).
- Notification simulation: `POST /api/integrations/sandbox/messages`, with `INTEGRATION_MODE=sandbox` and synthetic recipient refs (`TEST-*`). No network request is sent, no live phone/email address is accepted, and idempotency keys prevent duplicate simulation records.
- These adapters are not validated against an external FHIR server or messaging vendor. Do not describe them as certified interoperability.