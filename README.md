# MediCore

Hospital, appointment and patient-care management workspace built with React, TypeScript, Vite, FastAPI, MongoDB and Clerk.

> **Clinical safety notice:** This repository is an educational/development application, not a certified electronic health record or medical device. Do not use it for real patient care or production PHI until your organisation completes a jurisdiction-specific privacy, security, clinical safety, threat-model and legal review. The AI panel is decision support only and must never replace a qualified clinician.

## Current capabilities

- Clerk sign-in/sign-up and backend-verified session tokens.
- Runtime staff roles: administrator, doctor, nurse, front desk, laboratory technician and billing officer. Laboratory staff work only in diagnostics; billing staff work in invoices/payments with a minimal patient name/MRN lookup.
- Patient registration, registry search/filtering, patient details, clinical notes and status transitions.
- Appointment booking, check-in, consultation lifecycle, cancellation, rescheduling, clinician ownership checks, weekly availability rules and configurable slot conflict checking.
- Patient documents stored through the configured object-storage integration and served through authenticated backend downloads.
- Patient-scoped AI chat, record summary and document extraction when an LLM integration is configured.
- Prescriptions with structured medication instructions and clinician-only issue/discontinue operations.
- Laboratory orders with priority, specimen, result summary and validated status transitions.
- Inpatient admissions with registered ward/bed selection, live availability display, active-patient and bed collision checks, and doctor/admin discharge.
- Invoices with integer minor-unit amounts, issue workflow, payment recording and concurrency-safe balance updates. This is a ledger record, not a payment gateway; no card data is collected.
- Append-only audit entries for patient changes, appointments, role changes, documents, prescriptions, laboratory, admissions and billing operations.
- Per-user in-app notifications for assigned-clinician patient updates, appointments, documents and role changes.
- Operational reports with date range filtering and CSV export, with billing totals separated by currency.
- Lazy-loaded workspace routes to reduce the initial page bundle.
- Liveness/readiness endpoints, Mongo indexes, typed frontend API and test scaffolding.

## Repository layout

```text
backend/
  clerk_auth.py
  server.py
  lib/                 # Mongo, role checks and notifications
  models/              # Pydantic API/data models
  routers/             # FastAPI route modules
  tests/               # backend tests
frontend/
  src/
    components/
    pages/
    lib/
tests/                 # Playwright end-to-end test harness
```

## Requirements

- Node.js 20.19+ or 22.12+ (Vite 8 requirement)
- npm
- Python 3.11+
- MongoDB 6+ (local or managed)
- Clerk application keys for interactive sign-in
- Optional: object storage, transactional email and LLM provider credentials

## Local setup (Windows PowerShell)

Open two PowerShell terminals from the repository root.

### 1. Backend

```powershell
cd backend
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
```

Set `MONGO_URL`, `DB_NAME`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `ADMIN_EMAIL` in `backend/.env`. Ensure MongoDB is running. The first verified email in `ADMIN_EMAIL` receives the administrator role on first sign-in.

Start the API from **inside the backend directory** (imports are relative to this working directory):

```powershell
python -m uvicorn server:app --reload --host 127.0.0.1 --port 8001
```

Verify:
- http://127.0.0.1:8001/healthz
- http://127.0.0.1:8001/api/health/live
- http://127.0.0.1:8001/api/health/ready
- http://127.0.0.1:8001/docs

The readiness endpoint reports 503 until MongoDB is reachable. Liveness does not require MongoDB.

### 2. Frontend

```powershell
cd frontend
npm ci
npm run dev
```

Open http://localhost:3000. Vite forwards `/api` requests to `http://localhost:8001`.

### 3. Optional seeded demonstration data

Only run against a dedicated development database. The seed command creates fictional examples and exits if any patient record already exists.

```powershell
cd backend
python seed.py
```

Do not seed a production database.

## API overview

All endpoints below are under `/api` and require a valid Clerk session unless explicitly marked health.

| Area | Routes | Access |
|---|---|---|
| Session/staff | `GET /me`, `GET /staff`, `GET /users`, `PATCH /users/{id}/role` | Signed-in staff; role changes admin-only |
| Patients | `GET/POST /patients`, `GET/PATCH /patients/{id}`, status, notes, events | Role-checked |
| Appointments | `GET/POST /appointments`, status and reschedule actions | Role-checked; doctors limited to their own schedule |
| Documents | Patient files, `GET /files`, download and delete | Authenticated |
| Prescriptions | `GET/POST /prescriptions`, discontinue | Clinical read; doctor/admin write |
| Diagnostics | `GET/POST /lab-orders`, `PATCH /lab-orders/{id}` | Clinical staff; lab technicians can process and update existing orders |
| Admissions | `GET/POST /admissions`, discharge | Clinical staff; doctor/admin discharge |
| Billing | `GET/POST /invoices`, issue and payments, `GET /billing/patients?q=` | Admin/front desk/billing officer; lookup exposes only name and MRN |
| Notifications | `GET /notifications`, `POST /notifications/{id}/read`, `POST /notifications/read-all` | Authenticated, own account only |
| Reports/audit | `GET /reports/summary`, `GET /audit-logs` | Reports role-scoped; audit admin-only |
| Resources | `GET/POST /departments`, wards, beds, `GET/PUT/DELETE /doctor-availability` | Master data admin-only; schedule doctor/admin |
| AI | Patient AI stream and message history | Admin/doctor/nurse; integration required |
| Health | `GET /health/live`, `GET /health/ready` | Public operational probes |

Amounts are integer minor units (for INR, paise); convert for display using the invoice currency. Never accept PAN/CVV or store payment credentials. Payment records describe payments recorded by staff; they do not charge a card or UPI handle.

## Roles

| Role | Intended responsibility |
|---|---|
| Administrator | Staff access, clinical operations and billing |
| Doctor | Assigned consultations, clinical notes, prescriptions, orders and care decisions |
| Nurse | Patient care notes, check-in, diagnostics and admission operations |
| Front desk | Patient intake, appointment scheduling, invoicing and payment recording |
| Laboratory technician | Diagnostics queue, collection/processing transitions and result recording; no registry or documents |
| Billing officer | Invoice issue and payment ledger using limited patient lookup; no clinical record access |

The frontend hides actions for usability, but the FastAPI backend is the enforcement boundary. Add a dedicated role-scope review before production; current permissions are a baseline, not a formal healthcare access-control certification.

## Tests and quality gates

Backend:
```powershell
cd backend
pytest -n 0
```

Frontend:
```powershell
cd frontend
npm ci
npm run typecheck
npm run lint
npm run build
```

End-to-end harness (from `tests`):
```powershell
cd tests
npm install
npx playwright install chromium
npx playwright test --project=desktop
```

The committed E2E smoke test starts Vite without backend/Clerk credentials and verifies that the user receives a clear setup message. Full authenticated workflows still require a test Clerk tenant, a disposable MongoDB database and seeded fictional patients; configure these separately before claiming authenticated E2E coverage. Do not treat skipped tests as passing.

## 15-assessment coverage plan

The supplied assessment requirements and required phase order are mapped individually in [ASSESSMENT_TRACEABILITY.md](ASSESSMENT_TRACEABILITY.md). That document distinguishes implemented code, partial coverage and external acceptance gates. A green build does not mean all 15 assessments are accepted.

Required order: 03 → 01 → 02; 04; 07; 05 → 06; 08; 09 → 10 → 11; 12 → 13; 14 → 15.

## Production readiness checklist (not yet certified)

- Complete the actual assessment's full 15 exercise instructions and acceptance criteria.
- Add threat modelling, independent security review, rate limiting, CSRF strategy, secrets rotation, backup/restore drills and retention/deletion policy.
- Configure database encryption, private networking, least-privilege DB users and point-in-time recovery.
- Review every clinical data read/write against the hospital's policies and applicable law.
- Add immutable/tamper-evident audit storage and audited access to clinical records.
- Connect a real payment processor only via hosted/tokenized checkout; do not collect card data in this app.
- Add clinician sign-off, prescription validation, medication catalog/formulary and jurisdictional rules before prescribing workflows are used clinically.
- Add bed/ward master data, scheduling calendars, laboratory integrations and workflow-specific E2E tests.
- Run dependency, SAST, DAST and accessibility scans; publish test reports and deployment evidence.
- Deploy to a compliant environment with monitored backups, incident response and operational runbooks.

## Environment and secrets

`backend/.env.example` is safe to commit. Never commit `backend/.env`, API keys, database URLs with credentials, Clerk secret keys or real patient data. Rotate any credential that was accidentally committed or shared.


## Assessment implementation additions

The PostgreSQL relational assessment schema and checksum-verified migration runner are in backend/postgres/. CI applies the schema to PostgreSQL 16. The live FastAPI business routes still use MongoDB; this is an explicit intermediate stage, not a completed application datastore migration.

The deterministic clinical data cleaner is in backend/clinical_data/cleaning.py. It preserves missing results as pending, rejects missing results for completed rows, duplicate IDs and non-finite values, and only performs explicitly enumerated analyte/unit conversions. It does not infer diagnoses or replace clinician interpretation.

See ASSESSMENT_TRACEABILITY.md for evidence and outstanding acceptance work across all 15 assessments.


## Operational analytics and wait-list API

The assessment analytics endpoint is GET /api/analytics/operations. It returns aggregate appointment utilization, recorded check-in-to-consultation wait time, consultation duration, lab turnaround time and bed occupancy. Waiting-time and consultation-duration samples are only available for transitions recorded after timestamp capture was added; older appointments are not backfilled.

The GET/POST /api/waitlist and POST /api/waitlist/{id}/status endpoints provide a controlled waiting/contacted/booked/cancelled queue. A booking transition must reference an appointment for the same patient and (when assigned) clinician.

## Local Docker development

Copy .env.example to .env, set POSTGRES_PASSWORD, and run docker compose up --build. The web client is served at http://localhost:8080. Apply the relational reference migration with docker compose run --rm backend python -m postgres.migrate. PostgreSQL remains a reference/assessment schema; MongoDB remains the current runtime store.

Compose is for local development only. Do not expose it directly to the public internet. TLS ingress, managed secrets, encrypted backup/restore and operational monitoring are still deployment responsibilities.


## Consent, interoperability and notification sandbox

Patient consent is recorded as append-only scope-specific events through POST/GET /api/patients/{patient_id}/consents. A withdrawal appends a new event. FHIR export at GET /fhir/R4/Patient/{patient_id}/$everything is restricted to administrators and treating doctors and requires a current, unexpired interoperability grant. The exporter produces a deliberately limited FHIR R4-style Bundle with Patient, Appointment, ServiceRequest and text Observation resources; this is not a claim of full FHIR conformance or certification.

The email/SMS sandbox endpoint POST /api/integrations/sandbox/messages is enabled only with INTEGRATION_MODE=sandbox and an administrator session. It accepts synthetic TEST-* recipient references and template IDs only, stores an idempotent simulation record, and performs no network delivery. It must not be used to dispatch real patient notifications.


## Waiting-list workflow

Authorized patient-facing staff can manage the queue under Clinical operations → Waiting list. The requested window is captured in the operator's local time and submitted as an offset-aware UTC timestamp. Entries use waiting → contacted → booked/cancelled transitions; booking requires selecting an appointment belonging to the same patient. State changes use compare-and-set updates to prevent stale concurrent transitions.


## PostgreSQL scheduling invariants

Migration `002_scheduling_workflow.sql` installs a PostgreSQL GiST exclusion constraint that blocks overlapping active appointments for a clinician, including overlaps with different start times. A database trigger enforces allowed appointment lifecycle transitions and records status history. CI checks both behaviors against PostgreSQL 16. The application runtime remains MongoDB; this migration proves the relational assessment schema only.

Operational analytics distinguishes `total_slots`, `slots_used`, and `remaining_slots`. A no-show consumes a scheduled slot for utilization purposes; a cancelled appointment does not.


## Security and release controls

CI runs npm audit, pip-audit, a high-confidence/high-severity Bandit scan, backend and frontend checks, PostgreSQL migrations/integration tests, Docker Compose validation and image builds. GitHub repository rulesets are not enabled by source files; follow [docs/GITHUB_PROTECTION.md](docs/GITHUB_PROTECTION.md) and configure them in repository settings. A staging verification workflow is manually dispatched against an already-deployed HTTPS staging URL; it does not provision a cloud host or deploy the application.


CI starts the six-service Docker Compose stack (MongoDB, PostgreSQL, FastAPI, Express, analytics and Nginx frontend), waits for health checks, applies PostgreSQL migrations and role provisioning twice, checks that the Express login cannot rewrite audit events and that analytics cannot query patient tables, and verifies the proxied liveness/readiness routes. This validates the local container topology; it does not validate a production host, TLS ingress, external secret manager or managed backup service.

CI also performs a PostgreSQL custom-format dump and restores it into a fresh temporary database, then verifies the migration ledger survived the restore. This is a schema-level recovery test, not a production backup certification.


Before any MongoDB-to-PostgreSQL data cut-over, run the read-only validation script documented in [docs/POSTGRES_MIGRATION_PREFLIGHT.md](docs/POSTGRES_MIGRATION_PREFLIGHT.md). It reports aggregate reference/data quality blockers and does not copy or modify records.


## Relational migration inventory

The PostgreSQL target includes patient timeline events, user notifications and clinician weekly availability, in addition to patient, appointment, consent, clinical, billing, resource and audit tables. The checksum-verified migration runner uses numbered immutable migrations. Run the read-only MongoDB-to-PostgreSQL preflight in [docs/POSTGRES_MIGRATION_PREFLIGHT.md](docs/POSTGRES_MIGRATION_PREFLIGHT.md) before designing an ETL/cut-over. Runtime business routes remain MongoDB-backed until a separately reviewed migration is performed.


The fifth PostgreSQL migration adds source-field parity columns for patient clinical details, prescribing instructions, lab notes, admission audit metadata, invoice metadata, consent recorder names, and clinical document metadata. See [docs/POSTGRES_FIELD_MAPPING.md](docs/POSTGRES_FIELD_MAPPING.md) before designing an ETL or cut-over.

The relational target also retains department/ward descriptions and bed category. Since MongoDB ward records have no ward code while PostgreSQL requires a unique code, the ETL mapping specifies a deterministic generated code and requires the chosen value to be recorded in the migration manifest.

The PostgreSQL target now includes the relational encounter entity; the current MongoDB runtime does not have a dedicated encounters collection, so the field map explicitly treats encounter backfill as a separately approved transformation rather than deriving one from every appointment.


## Disposable MongoDB workflow integration tests

Backend CI starts an isolated MongoDB 7 service and uses the dedicated `medicore_ci` database. ASGI tests inject synthetic staff identities at the `current_member` dependency boundary and exercise real FastAPI routes against MongoDB for patient assignment/IDOR, appointment lifecycle, wait-list booking, consent-gated FHIR export, billing lookup and concurrent invoice payments. The database is dropped before and after the suite. This tests application workflows and MongoDB persistence; it does not test the live Clerk token exchange or external provider delivery.

API contract artifacts are generated from the running FastAPI OpenAPI schema. See [docs/API_EXAMPLES.md](docs/API_EXAMPLES.md), [docs/MONGODB_TO_POSTGRES_FIELD_MAP.md](docs/MONGODB_TO_POSTGRES_FIELD_MAP.md), and the CI-generated versioned Postman collection artifact for the current API surface.

A synthetic-only security incident tabletop pack is available in [docs/INCIDENT_EXERCISE.md](docs/INCIDENT_EXERCISE.md), [docs/INCIDENT_EXERCISE_RUN_SHEET.md](docs/INCIDENT_EXERCISE_RUN_SHEET.md), and [docs/INCIDENT_RCA_TEMPLATE.md](docs/INCIDENT_RCA_TEMPLATE.md). These are exercise templates; no exercise is claimed as completed.





## Latest CI evidence and remaining acceptance boundaries

Backend integration tests now use disposable MongoDB to exercise patient assignment/IDOR, appointment lifecycle, wait-list booking, consent-controlled FHIR export and atomic concurrent payment handling. Appointment booking concurrency tests verify only one simultaneous overlapping booking is accepted and cancellation releases the slot. Cross-patient doctor denials remain a generic 404 and emit an audit event that deliberately excludes the target patient ID, MRN and clinical data.

The PostgreSQL schema is still an assessment target with read-only MongoDB preflight; no operational data ETL or application datastore cut-over has been run. Actual Clerk tenant/browser testing, external messaging/FHIR conformance, production staging/HTTPS/backup controls, owner-enabled GitHub branch protection and a human incident tabletop remain external sign-off gates.

Frontend CI runs the role landing-policy unit tests: administrators/doctors/nurses/front desk go to the clinical dashboard; lab technicians and billing officers land in their role-scoped Clinical operations tabs.

Appointment booking uses an atomic per-clinician/local-day MongoDB reservation document to prevent concurrent API workers from double-booking an active slot. Reservations move on reschedule and are released on completion, cancellation or no-show. CI includes concurrent booking, reschedule/release and competing wait-list transition tests.

The scheduling reservation design and its crash-recovery grace period are documented in [docs/SCHEDULING_CONCURRENCY.md](docs/SCHEDULING_CONCURRENCY.md).

A streaming MongoDB logical archive tool is available at [backend/scripts/mongo_archive.py](backend/scripts/mongo_archive.py); its CI backup/restore probe uses synthetic data only. Format and production limitations are documented in [docs/MONGODB_LOGICAL_BACKUP.md](docs/MONGODB_LOGICAL_BACKUP.md).


## Parallel Express API and bounded analytics services

The assessment branch `work/medicore-postgres-integration` adds an Express/PostgreSQL business API and a separate FastAPI analytics service without switching the live frontend away from the existing FastAPI/MongoDB runtime. This is an intentional strangler migration: the old route remains operational until parity, authorization, regression and cut-over checks are complete.

The Express service is private inside Docker Compose and documents its endpoints in `express-api/README.md` and Swagger UI. The analytics service is documented in `analytics-service/README.md`; its database login can execute a narrow identity resolver and read only approved aggregate views, not the underlying patient or clinical tables. Migration `016_analytics_read_models.sql` installs those read models. Compose creates separate PostgreSQL logins for the Express application and analytics service on a new database volume.

For a fresh local Compose volume, copy `.env.example` to `.env`, change all local-only passwords, and run:

```powershell
docker compose up -d --build --wait
docker compose run --build --rm db-migrate
```

The one-shot `db-migrate` maintenance container runs the checksum migration runner and role provisioner. The migration-owner URL and passwords are available only to this short-lived container, not the long-running FastAPI app, Express API or analytics service. It creates separate non-superuser Express and analytics logins; analytics receives only the aggregate-reader role and a read-only transaction default. Docker entrypoint scripts run only when PostgreSQL initializes an empty data directory; the provisioner also supports an existing local/managed database.

The branch is not a production cut-over: the Vite frontend still proxies application requests to FastAPI/MongoDB, no MongoDB records have been copied, and external Clerk/FHIR/messaging, HTTPS deployment, incident drills and full cross-service E2E acceptance remain outstanding.


## Staging hosting preparation

The intended synthetic-data hosting topology, private service wiring, environment-variable inventory, deploy order, backup controls and rollback procedure are documented in [docs/HOSTING_STAGING_RUNBOOK.md](docs/HOSTING_STAGING_RUNBOOK.md). The frontend Nginx upstream is configured with `BACKEND_UPSTREAM`; APIs and databases remain private. The current live frontend continues to use FastAPI/MongoDB until a separately reviewed PostgreSQL cut-over.


## Oracle Cloud Always Free staging option

Railway provisioning is not available on the connected account. The repository now includes an OCI Always Free staging deployment option for one Ubuntu/Ampere VM, using the current Docker Compose services plus Caddy automatic HTTPS and a MongoDB application login. See [deploy/oracle/README.md](deploy/oracle/README.md) and [docs/HOSTING_STAGING_RUNBOOK.md](docs/HOSTING_STAGING_RUNBOOK.md). The OCI Compose overlay is validated in CI; no Oracle account, VM, DNS record or live deployment has been provisioned by this repository change. Use synthetic records only.
