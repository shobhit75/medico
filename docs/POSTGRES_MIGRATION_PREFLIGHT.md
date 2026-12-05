# MongoDB to PostgreSQL migration preflight

The runtime application currently reads and writes MongoDB. The PostgreSQL schema under `backend/postgres/migrations` is a separately tested target; this script does not copy records and does not switch the runtime database.

## Run a read-only preflight

Provide the current MongoDB and PostgreSQL connection strings through environment variables in a secured shell or secret manager:

```bash
cd backend
MONGO_URL="$MONGO_URL" DB_NAME="medicore" DATABASE_URL="$DATABASE_URL" python -m postgres.preflight
```

The command checks connectivity, the PostgreSQL target table/migration inventory, and projected MongoDB records for:
- missing/duplicate patient identifiers and invalid demographics/statuses
- assigned clinician and appointment references
- lab, prescription, admission, wait-list, file and consent references
- timeline-event authors, clinician schedules, user notifications and audit actors
- invoice currency, status and integer-minor-unit balance consistency

The JSON report contains collection counts and aggregate issue codes only. It never emits patient names, MRNs, emails, record IDs or clinical content. Exit code 0 means the data appears ready for a human migration review; exit code 2 means review blockers were detected.

## Important limitations

- This is a preflight, not an ETL/import utility. `data_copied` is always false.
- A clean report does not prove that all MongoDB-only fields have a reviewed PostgreSQL mapping.
- Large installations should run this in a maintenance/read replica context and assess index/query load before execution.
- Any actual migration needs a reviewed field mapping, snapshot/backup, deterministic ID reconciliation, transaction strategy, downtime or change-capture plan, row-count and checksum reconciliation, and a rollback plan.
- Do not run an unreviewed cut-over against production data. The API runtime continues to use MongoDB after the preflight.


The preflight includes MongoDB `events`, `doctor_availability`, `notifications` and `audit_logs` collections. It verifies their patient/user/clinician references and schedule bounds. Imported user/author/actor and clinician identifiers must be resolved from the source Clerk subject into the PostgreSQL `app_users.id`/clinician UUIDs by the separately reviewed ETL; the preflight itself never rewrites or maps identifiers.

The target schema currently uses eight numbered PostgreSQL migrations. CI tests appointment overlap/state rules, invoice and foreign-key integrity, workflow-event, notification and clinician-availability tables, resource descriptions and bed categories, source-field parity and the explicit encounter entity. The availability constraint is tested against zero-length slot values and invalid time windows. CI also dumps the schema and restores it into a fresh database, then confirms all eight migration records survived.

The schema preserves the main source-only fields in numbered migration 005, the wait-list creator in migration 006, resource descriptions/bed category in migration 007, and the encounter entity in migration 008. Field-by-field mapping and transformations that require owner approval are listed in [docs/MONGODB_TO_POSTGRES_FIELD_MAP.md](docs/MONGODB_TO_POSTGRES_FIELD_MAP.md).

The target schema report compares required source-parity columns across core tables, not only table names. A successful target check requires all mapped fields and all eight migrations to be present. It returns only schema metadata (missing table/column names) and does not read patient data.

The source preflight validates nested invoice lines and payment totals, prescription item fields, lab order names, consent source/expiry, document metadata, schedule windows and admission-to-bed references. It also reports known transformations (including appointment end-time derivation and generated ward codes) separately from hard data blockers. A report with zero violations still requires owner sign-off on every listed transformation before ETL.

The relational target includes an `encounters` table, but there is no direct MongoDB source collection for encounters. The preflight checks that the table and required columns exist; it does not create or infer encounter records. Encounter backfill requires a separate approved source-evidence rule.


## Aggregate source/target reconciliation

After an approved import into the PostgreSQL target, run the separate read-only count and financial reconciliation described in [docs/POSTGRES_RECONCILIATION.md](POSTGRES_RECONCILIATION.md):

```bash
cd backend
MONGO_URL="$MONGO_URL" DB_NAME="medicore" DATABASE_URL="$DATABASE_URL" python -m postgres.reconcile
```

This compares mapped table counts, normalized child-row counts, and invoice counts/totals/paid amounts by currency. It does not write to either database. A passing aggregate report is necessary evidence, not sufficient cut-over approval; identifier crosswalk, field-level and document-object checksum checks remain separate gates.
