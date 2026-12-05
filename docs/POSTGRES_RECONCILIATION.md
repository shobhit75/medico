# MongoDB → PostgreSQL aggregate reconciliation

The aggregate reconciliation command is a **read-only** comparison between the current MongoDB source and a PostgreSQL target. It does not migrate data, create tables, update rows, or change the application runtime.

## Run against a secured staging target

Set connection strings through a secured shell or secret manager. Do not paste credentials into chat, commit them, or place them in an exported report.

```bash
cd backend
MONGO_URL="$MONGO_URL" DB_NAME="medicore" DATABASE_URL="$DATABASE_URL" python -m postgres.reconcile
```

Run this against an immutable MongoDB snapshot or during a controlled maintenance window so source writes do not drift while collections are scanned. PostgreSQL target counts share a repeatable-read, read-only transaction. The command reports:
- MongoDB source collection counts.
- Expected PostgreSQL table counts after known one-to-many splits (prescription items, invoice lines and payments).
- Actual PostgreSQL counts and per-table deltas.
- Invoice counts, total amounts and paid amounts grouped by currency, using integer minor units.

The report contains aggregate values only. It does not print patient names, MRNs, record identifiers, email addresses, document paths or clinical content. Exit status 0 means the aggregate count and financial checks match; exit status 2 means a mismatch or incomplete source financial data was found; connectivity/schema errors stop the command without printing connection details.

## What a passing report does not prove

This is not row-by-row checksum parity and is not permission to cut over. Complete migration acceptance still requires deterministic identifier crosswalk checks (especially Clerk subjects and legacy non-UUID IDs), field-level sampling in a protected environment, document-object byte-size/checksum verification, validated appointment duration rules, evidence-backed appointment history, a backup/restore rehearsal, rollback testing and clinical-owner approval. Encounters are not inferred from appointments.

Run `python -m postgres.preflight` first to check source references and target schema. Run this reconciliation only after the target has been populated from an approved migration snapshot. Running it against an empty PostgreSQL target will correctly report count mismatches.
