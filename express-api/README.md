# MediCore Express API

This is the new Express business-API service being introduced alongside the existing FastAPI/MongoDB runtime. It is deliberately not wired into the current frontend proxy yet; the existing `/api` path continues to use FastAPI until the Express endpoints pass integration and regression tests.

## Requirements

- Node.js 22 or later
- PostgreSQL with the MediCore migrations applied
- Clerk publishable and secret keys for authenticated routes

## Local setup

From this directory:

```powershell
npm install
Copy-Item .env.example .env
```

Set `DATABASE_URL`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `ADMIN_EMAIL` in the local `.env`. Use the restricted application database account for `DATABASE_URL`; do not use a PostgreSQL superuser for runtime traffic. The root Compose file provisions that restricted role on first database initialization using `POSTGRES_APP_USER` and `POSTGRES_APP_PASSWORD`. For a database volume created before this init script was added, apply the equivalent role/grant statements as the database administrator; init scripts are not replayed against an existing data volume.

Start the service:

```powershell
npm run dev
```

The default port is `8002`. In Docker Compose, the service is available only on the private Compose network; it is not published directly to the host and the frontend proxy is not yet switched to it.

## Endpoints implemented in this phase

- `GET /health/live`
- `GET /health/ready`
- `GET /openapi.json`
- `GET /docs` (Swagger UI)
- `GET /api/patients`
- `POST /api/patients`
- `GET /api/patients/:patientId`
- `PATCH /api/patients/:patientId`
- `POST /api/patients/:patientId/status`
- `POST /api/patients/:patientId/notes`
- `GET /api/patients/:patientId/events`
- `GET /api/appointments`
- `POST /api/appointments`
- `POST /api/appointments/:appointmentId/status`
- `POST /api/appointments/:appointmentId/reschedule`
- `GET /api/waitlist`
- `POST /api/waitlist`
- `POST /api/waitlist/:entryId/status`
- `GET /api/prescriptions`
- `POST /api/prescriptions`
- `POST /api/prescriptions/:prescriptionId/discontinue`
- `GET /api/lab-orders`
- `POST /api/lab-orders`
- `PATCH /api/lab-orders/:orderId/status`
- `GET /api/lab-orders/:orderId/observations`
- `POST /api/lab-orders/:orderId/observations`
- `GET /api/encounters`
- `GET /api/encounters/:encounterId`
- `PATCH /api/encounters/:encounterId/summary`
- `GET /api/wards`
- `GET /api/beds`
- `GET /api/admissions`
- `POST /api/admissions`
- `POST /api/admissions/:admissionId/discharge`
- `GET /api/billing/patients?q=...`
- `GET /api/invoices`
- `POST /api/invoices`
- `POST /api/invoices/:invoiceId/issue`
- `POST /api/invoices/:invoiceId/payments`
- `POST /api/invoices/:invoiceId/void`
- `GET /api/patients/:patientId/consents`
- `POST /api/patients/:patientId/consents`
- `POST /api/patients/:patientId/consents/:scope/revoke`
- `GET /fhir/R4/Patient/:patientId`
- `GET /fhir/R4/Patient/:patientId/$everything`
- `GET /api/encounters`
- `GET /api/encounters/:encounterId`
- `PATCH /api/encounters/:encounterId/summary`

Protected routes require a Clerk session bearer token. The service resolves Clerk's external subject to `app_users.id` and loads assigned PostgreSQL roles. First-login provisioning follows the existing default-role policy: verified addresses in `ADMIN_EMAIL` receive `admin`; other new accounts receive the least-privilege `front_desk` role. Existing role assignments are not overwritten.

## Data integrity and authorization

Patient registration writes the patient, initial timeline event, and audit event in one PostgreSQL transaction. Status transitions lock the patient row and write their timeline/audit records in the same transaction. Patient notes also use a transaction. Appointment creation, status transitions, rescheduling, encounter start/completion, timeline updates and audit updates are transactional. Moving an appointment into consultation creates its linked encounter; completing the appointment closes that encounter in the same transaction. Encounter summaries are writable only by doctors and administrators while the encounter is open. Wait-list creation and transitions lock the patient/entry rows, write audit events in the same transaction, and only allow booking against a scheduled appointment for the same patient and clinician; the PostgreSQL GiST exclusion constraint rejects overlapping active clinician intervals even when concurrent requests pass application-level availability checks. Configured weekly availability is evaluated in `APP_TZ`; clinicians without rules retain the documented 30-minute default. Doctor list/detail/update operations are restricted to patients assigned to the authenticated clinician. Out-of-caseload patient and appointment probes are logged without changing the non-enumerating 404 response. Wait-list list and transition operations are scoped to the clinician and assigned patient; booking requires a future scheduled appointment for the same patient and clinician. Concurrent attempts to claim the same appointment resolve as a conflict. Role and resource checks are enforced by the API, not by the UI.

The API returns the existing snake_case patient contract so the current React components can be migrated without changing field names.

## Commands

```powershell
npm run typecheck
npm test
npm run build
npm start
```

## Current migration boundary

- The current FastAPI/MongoDB service remains the live application runtime.
- PostgreSQL is the system-of-record target for the new Express service.
- No automatic MongoDB data import or runtime cutover is performed here.
- Migrations `009_patient_account_links.sql` and `010_patient_link_role_fk.sql` add the Patient role, a historical, revocable one-to-one patient/account link table, and a foreign key requiring linked accounts to hold the Patient role. This is schema-only: no self-service linking, portal endpoints, or patient access is enabled until identity proofing, consent, audit and patient-scope tests are implemented. Migrations `011_waitlist_appointment_unique.sql` ensures one appointment cannot fulfil multiple wait-list entries; `012_lab_order_author_staff_fk.sql` allows authorized staff to author laboratory requests; `013_lab_observation_author.sql` stores the authenticated observer; `014_lab_order_updated_at.sql` tracks order updates; `015_payment_idempotency.sql` enforces unique payment retry keys; and `016_analytics_read_models.sql` creates aggregate-only views and a restricted analytics identity resolver.
- Prescriptions, lab orders/structured observations, consultation encounters and ward/bed/admission workflows now have PostgreSQL-backed endpoints. Admission creation locks patient and bed rows, and the schema prevents one patient or bed from having multiple active admissions. Discharge releases the bed for readmission. Starting an appointment consultation creates the linked encounter; completing the appointment closes it in the same transaction. Admissions/bed management, billing, consent workflows, FHIR, document storage, notifications and analytics are still not fully migrated from the existing FastAPI service.
