# MongoDB → PostgreSQL source-field mapping

This mapping describes the intended ETL between the current MongoDB runtime and the PostgreSQL assessment schema. It is a design artefact, **not an executed data migration**. Do not switch application reads/writes to PostgreSQL until mappings, data reconciliation, rollback and clinical-owner approval are complete.

## Identity and foreign-key crosswalk

MongoDB application entities currently carry string IDs. Staff identifiers are Clerk subject strings; they are not PostgreSQL UUIDs. The ETL must create `app_users.id` UUIDs and retain each original subject in unique `app_users.external_subject`. It must then resolve all staff references (clinician, prescriber, uploader, recorder, creator, payment receiver, notification owner, event author and audit actor) through that crosswalk.

Patient, appointment, invoice, admission, lab-order, prescription, file, event, consent, wait-list and availability IDs are generated as UUID strings in the current application. The ETL should parse and preserve valid UUIDs; any non-UUID legacy ID needs a deterministic crosswalk table and must never be silently replaced.

## Collection mapping

| MongoDB collection | PostgreSQL table(s) | Mapping / transformation |
|---|---|---|
| `encounters` (no direct source collection) | `encounters` | Do not manufacture encounters or treat each appointment as an encounter. Create encounter rows only from verified clinical workflow evidence after the owner approves the definition and mapping; otherwise leave the target table empty during the initial cut-over. |
| `encounters` (no direct source collection) | `encounters` | Do not manufacture encounters or treat each appointment as an encounter. Create rows only from verified clinical workflow evidence after owner approval; otherwise leave the target table empty during initial cut-over. |
| `users` | `app_users`, `roles`, `user_roles`, `clinicians` | `user_id` → `external_subject`; display name/email/active → `app_users`; role string → `user_roles.role_code`; doctor/admin clinical accounts get `clinicians` rows. |
| `patients` | `patients` | `dob` → `date_of_birth`; `assigned_doctor_id` resolves to `assigned_clinician`; clinical attributes, contact fields, urgency and recorder names are preserved by migration 005. |
| `appointments` | `appointments`, `appointment_status_history` | `scheduled_at` → `starts_at`; staff IDs resolve to UUIDs; statuses/reason/creator map directly. `ends_at` is required in PostgreSQL but not stored in the present MongoDB model. The owner must approve a duration derivation policy (e.g. clinician slot duration/default) before ETL. Historical status history must be reconstructed only from reliable audit/timeline evidence; do not invent it. |
| `appointment_waitlist` | `appointment_waitlist` | Patient and optional clinician references resolve to UUIDs; requested time window, priority, status, appointment reference and notes are preserved; the creator subject resolves to the new `created_by` UUID column from migration 006. |
| `doctor_availability` | `doctor_availability` | Doctor subject resolves to `clinicians.user_id`; weekday, time window, slot size, active flag and update timestamp map directly. |
| `departments`, `wards`, `beds` | `departments`, `wards`, `beds` | Preserve source IDs where valid UUIDs; preserve department/ward descriptions and bed category via migration 007. Resolve ward→department and bed→ward references. The source Ward model has no code while PostgreSQL requires a unique code, so ETL must generate a deterministic unique code (for example, `W-` plus a stable UUID fragment) and record it in the migration manifest. |
| `admissions` | `admissions` | Patient and bed references resolve to UUIDs; diagnosis/notes/status/discharge metadata map to columns. Legacy admissions may have empty `bed_id` when the master directory was not configured. The preflight flags these; reconcile them to a real bed or deliberately hold them out. Do not invent bed assignments. |
| `prescriptions` | `prescriptions`, `prescription_items` | Top-level diagnosis/status/prescriber/timestamps and nested medication items are split into the two relational tables. Migration 005 preserves strength and instructions. |
| `lab_orders` | `lab_orders`, `lab_observations` | Order fields, status, priority, specimen and notes map to `lab_orders`. A legacy free-text `result_summary` can map to a text `lab_observations.value_text` row with an explicit source-summary code; it is not a structured analyte/value/unit result. |
| `invoices` | `invoices`, `invoice_lines`, `payments` | Nested lines/payments are split. `amount_paid_minor` → `paid_minor`; amount fields remain integer minor units; currency is not combined across currencies. Due date, notes, creator and recorder names are preserved by migration 005. |
| `files` | `clinical_documents` | `storage_path` → `storage_key`; content type/size/uploader/category/filename/deletion state map to columns. Object bytes remain in object storage: verify every referenced object, byte size and checksum independently before enabling downloads from the migrated DB. |
| `consents` | `patient_consents` | Scope/granted/source/reference/validity/recorded time map directly; recorder subject resolves to UUID. Keep every grant/withdrawal event in sequence. |
| `events` | `patient_events` | Patient, event type/content, timestamp, metadata and author crosswalk map directly. |
| `notifications` | `user_notifications` | Owner subject resolves to `app_users.id`; kind/title/message/link/create/read timestamps map directly. |
| `audit_logs` | `audit_events` | Actor subject resolves through crosswalk; action/entity/details/timestamp and actor display metadata map directly. Preserve original event order and append-only semantics. |

## Transformations requiring approval

1. **Appointment end times:** current Mongo documents store a start only. PostgreSQL requires `ends_at`; choose a deterministic rule and record the chosen rule in the migration run manifest.
2. **Legacy admissions without `bed_id`:** reconcile using ward/bed labels against the master directory or hold the row for manual review.
3. **Historical status events:** PostgreSQL status history has source/target states; populate only when the source event/audit data proves the transition.
4. **Lab result summaries:** free text is not equivalent to structured laboratory observations. Keep it as text; never parse it into numeric clinical values without a validated analyte-specific workflow.
5. **Object storage:** a database row does not prove the document bytes exist. Reconcile object count, size and checksum and retain a rollback path.
6. **Staff UUID crosswalk:** store a protected export of external-subject→UUID mappings during migration; do not expose it in reports/logs.

## Cut-over gate

The current preflight is read-only and validates aggregates/references. A production ETL still needs an approved frozen snapshot or change-capture plan, source backup, idempotent import, row-count and checksum reconciliation, financial balance reconciliation, document-object verification, application dual-read/dual-write strategy (if applicable), maintenance window, tested rollback and clinical-owner acceptance. No migration has been executed by this repository change.


## Encounter entity note

The PostgreSQL assessment model contains an `encounters` entity linked to a patient, an optional unique appointment, and a clinician. The present MongoDB application does not persist a distinct encounter collection. It is therefore a target-domain entity without a direct source collection. The ETL must not synthesize an encounter from every appointment. Any backfill must be based on a documented clinical event/consultation evidence rule and approved by the clinical data owner; otherwise leave the new table empty during the initial migration.
