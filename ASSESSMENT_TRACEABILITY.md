# MediCore — 15-assessment traceability

Reference: the assessment outline supplied on 5 December 2026. Status is based on code evidence, not on a green build alone.

| # | Required outcome | Current evidence | Status and remaining acceptance work |
|---:|---|---|---|
| 01 | Six role-based frontend experiences | Six runtime roles, dedicated lab and billing workspaces, role-filtered navigation, role-aware landing route with unit tests, frontend direct-route guard, backend route gates, limited billing lookup and direct route-denial tests | Substantial/partial: authenticated walkthroughs for each role and user acceptance remain. |
| 02 | REST APIs, validation and audit hooks | FastAPI routers, Pydantic validation, role dependencies, append-only audit entries, privacy-minimizing access-denied events, and wait-list/consent/FHIR/sandbox/analytics paths | Substantial/partial: complete audit coverage matrix and assessor review of API contracts. |
| 03 | PostgreSQL relations, constraints, transactions and migrations | Versioned schema including patient events, notifications, weekly clinician availability, department/ward descriptions and bed categories; eight checksum-verified migrations; source-field parity for patient, prescription, lab, admission, billing, consent and document metadata, plus an explicit encounter entity; overlap constraint; lifecycle trigger; FK/invoice/schedule tests; read-only MongoDB migration preflight; new aggregate source/target reconciliation for mapped row counts, normalized child-row counts and invoice totals by currency, with synthetic unit tests | Partial: the read-only aggregate reconciliation command and synthetic unit tests have been added; live MongoDB/PostgreSQL reconciliation, row-level identity checks and runtime cut-over remain. |
| 04 | Least privilege, consent, record-level authorization and IDOR | Clerk-verified sessions, doctor-assigned-patient scope with non-enumerating 404, privacy-minimizing denial audit event, append-only consent grants/withdrawals, consent-gated FHIR export, direct-route guards and ASGI-level role-denial tests | Partial: live Clerk token tests, consent-revocation race and broader object-level authorization coverage remain. |
| 05 | Python cleaning, units, missing values and benchmarks | backend/clinical_data/cleaning.py, explicit unit/reference-range conversions, synthetic benchmark fixture and deterministic tests | Partial: synthetic benchmark passes; assessor-provided real dataset and clinical-domain approval remain. |
| 06 | FastAPI utilization, waiting-time and lab-turnaround analytics | GET /api/analytics/operations; appointment transition timestamps; lab completed_at | Partial: aggregate metrics exist; authenticated API and historical-data acceptance tests remain. |
| 07 | Scheduling, time zones, waiting lists and transitions | timezone-aware input, clinician schedules, atomic MongoDB per-clinician/day reservation locks with stale-orphan reconciliation, wait-list compare-and-set transitions, reschedule lock management and React queue UI | Partial: CI tests concurrent booking rejection, cancellation slot reuse, reservation movement on reschedule, stale orphan recovery and competing wait-list transitions; external calendar/provider integration remains. |
| 08 | FHIR and email/SMS sandbox integrations | Consent-gated FHIR R4-style Patient $everything export, synthetic email/SMS dispatch sandbox, plus existing server-side email templates | Partial: full FHIR conformance, actual provider sandbox credentials and external delivery acceptance remain. |
| 09 | Docker isolation, persistence and health checks | backend/frontend Dockerfiles, Compose services, named Mongo/Postgres volumes, health probes and CI boot of all four services with proxied API readiness and repeatable PostgreSQL migrations | Development runtime verified in CI; host-level isolation, production secrets and deployment-host verification remain. |
| 10 | Protected branches and reviewed schema changes | CODEOWNERS, clinical-impact PR template and immutable numbered migration history | Partial: GitHub ruleset/protected-branch settings must be enabled and verified by repository owner. |
| 11 | Scanning, migrations, staging and controlled release | npm audit, pip-audit, high-confidence Bandit scan, PostgreSQL migration checks, container builds and CI gates | Partial: a real staging host/environment, secrets, release approval and deployment workflow remain. |
| 12 | Negative, privacy and concurrency tests | unit/ASGI role tests, doctor/patient and doctor/document IDOR tests, authorized/denied document-download audit tests, MongoDB workflow concurrency/recovery tests, PostgreSQL overlap/state/invoice/FK tests, synthetic data benchmark and setup-state browser smoke | Partial: live Clerk browser workflow and incident-exercise evidence remain. |
| 13 | API docs and examples | FastAPI-generated OpenAPI/Swagger, synthetic request/response/error examples, and versioned Postman collection exported from all live OpenAPI operations as a commit-keyed CI artifact | Partial: expand curated examples across remaining operations and have assessor validate the collection. |
| 14 | HTTPS, backups, monitoring and secure deployment | liveness/readiness endpoints, local Docker topology, CI PostgreSQL dump/restore and MongoDB logical archive/restore into separate databases with synthetic fixtures | Not production-ready: HTTPS ingress, encrypted off-host managed backups, cluster/PITR recovery, production restore drill, observability and host hardening remain. |
| 15 | Incident simulation, RCA and regression prevention | Executable synthetic IDOR incident regression in MongoDB-backed CI, non-enumerating 404, privacy-minimizing access-denied audit evidence, and incident worksheet | Partial: human tabletop exercise, real identity-provider containment, root-cause review and sign-off remain. |

## Required build order
1. Phase 1 — 03 → 01 → 02
2. Phase 2 — 04
3. Phase 3 — 07
4. Phase 4 — 05 → 06
5. Phase 5 — 08
6. Phase 6 — 09 → 10 → 11
7. Phase 7 — 12 → 13
8. Phase 8 — 14 → 15

The runtime now has six staff roles; lab-technician and billing-officer workflows are restricted to diagnostics and billing, respectively. Do not describe the PostgreSQL reference schema as a runtime database migration. Do not describe the browser setup-state smoke as authenticated workflow coverage. Local scaffolding does not establish legal compliance, EHR certification or clinical safety.
