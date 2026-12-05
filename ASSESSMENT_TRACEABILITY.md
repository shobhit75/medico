# MediCore — 15-assessment traceability

Reference: the assessment outline supplied on 5 December 2026. Status is based on code evidence, not on a green build alone.

| # | Required outcome | Current evidence | Status and remaining acceptance work |
|---:|---|---|---|
| 01 | Six role-based frontend experiences | React routes and conditional action permissions; four runtime roles | Partial: define six approved groups and verify visibility boundaries. |
| 02 | REST APIs, validation and audit hooks | FastAPI routers, Pydantic validation, role dependencies, audit entries | Substantial/partial: add endpoint-level negative authorization and audit completeness tests. |
| 03 | PostgreSQL relations, constraints, transactions and migrations | backend/postgres/migrations/001_core.sql and checksum-verified runner | Partial: schema is installable and CI-verified; live business routes still use MongoDB, with no production cut-over. |
| 04 | Least privilege, consent, record-level authorization and IDOR | Clerk-verified sessions, doctor-assigned-patient scope and 404 masking | Partial: explicit consent lifecycle and IDOR test suite remain. |
| 05 | Python cleaning, units, missing values and benchmarks | backend/clinical_data/cleaning.py and deterministic tests | Partial: explicit conversions and quality metrics exist; real source data and assessor benchmark fixture remain. |
| 06 | FastAPI utilization, waiting-time and lab-turnaround analytics | existing report summary and resource counts | Partial: timestamped wait-time/turnaround metrics need implementation and acceptance tests. |
| 07 | Scheduling, time zones, waiting lists and transitions | timezone-aware input, clinician schedules and slot checks | Partial: wait-list queue and end-to-end transition tests remain. |
| 08 | FHIR and email/SMS sandbox integrations | server-side email templates | Not complete: FHIR mappings, consent-gated export and SMS/email sandbox adapters remain. |
| 09 | Docker isolation, persistence and health checks | not yet present in this commit | Not complete. |
| 10 | Protected branches and reviewed schema changes | not yet present in this commit | Partial: branch protection must be enabled and verified by repository owner. |
| 11 | Scanning, migrations, staging and controlled release | CI quality gates; PostgreSQL migration runner | Partial: security scanners and real staging/release approval remain. |
| 12 | Negative, privacy and concurrency tests | model/helper tests and setup-state Playwright smoke | Partial: isolated API tests for authorization, IDOR, consent and race conditions remain. |
| 13 | API docs and examples | FastAPI-generated OpenAPI/Swagger | Partial: examples for each assessment endpoint remain. |
| 14 | HTTPS, backups, monitoring and secure deployment | liveness/readiness endpoints | Not production-ready: TLS, encrypted recovery drills, observability and host hardening remain. |
| 15 | Incident simulation, RCA and regression prevention | audit records and CI checks | Not complete: exercise, evidence, root-cause analysis and regression artefacts remain. |

## Required build order
1. Phase 1 — 03 → 01 → 02
2. Phase 2 — 04
3. Phase 3 — 07
4. Phase 4 — 05 → 06
5. Phase 5 — 08
6. Phase 6 — 09 → 10 → 11
7. Phase 7 — 12 → 13
8. Phase 8 — 14 → 15

Do not describe the PostgreSQL reference schema as a runtime database migration. Do not describe the browser setup-state smoke as authenticated workflow coverage. Local scaffolding does not establish legal compliance, EHR certification or clinical safety.
