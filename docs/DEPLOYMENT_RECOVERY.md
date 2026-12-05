# Deployment and recovery runbook (assessment template)

## Scope and warnings

This is an operational template, not a production deployment certification. The live application stores operational data in MongoDB. PostgreSQL currently hosts only the assessment relational schema. Back up both stores if both contain data.

Never load real patient information into a demonstration environment. Store secrets in a managed secret store, not in source control, Docker images, shell history or deployment manifests.

## Local container start

1. Copy .env.example to .env and replace POSTGRES_PASSWORD.
2. Add Clerk and optional integration credentials only in the local ignored .env file.
3. Run docker compose up --build.
4. Check the frontend, GET /healthz and GET /api/health/ready.
5. Apply the assessment PostgreSQL schema with docker compose run --rm backend python -m postgres.migrate.

The app readiness endpoint currently checks MongoDB. PostgreSQL migration availability is a separate deployment check.

## Production release gates

- Use a managed container runtime and private database network; do not publish database ports.
- Terminate TLS at a maintained ingress/load balancer. Redirect HTTP to HTTPS and set HSTS only after HTTPS is verified end-to-end.
- Use distinct least-privilege database users and unique per-environment credentials.
- Disable public Swagger or protect it through the organisation's access gateway.
- Configure structured logs, request correlation, alerting, error-rate and latency monitoring.
- Apply migrations as a controlled release step before application rollout. Never edit an applied migration; add a new numbered migration.
- Require peer review and a tested rollback plan for clinical schema changes.

## Backup and restore exercise

MongoDB backup (run from a secured host with authenticated connection string):
```bash
mongodump --uri "$MONGO_BACKUP_URI" --archive=medicore.archive.gz --gzip
mongorestore --uri "$MONGO_RESTORE_URI" --archive=medicore.archive.gz --gzip --dryRun
```

PostgreSQL assessment-schema backup:
```bash
pg_dump "$DATABASE_URL" --format=custom --file=medicore-relational.dump
pg_restore --list medicore-relational.dump
```

Protect backups with encryption and restricted access before moving them off-host. Record backup time, checksum, retention, restore destination and operator. A restore is not proven until it is performed in an isolated environment and application consistency is checked. The commands above are templates; no backup/restore drill has yet been executed by this repository workflow.

## Rollback

1. Stop rollout and route traffic to the last known-good application image.
2. Preserve logs, audit events and relevant deployment metadata.
3. Do not automatically reverse destructive clinical migrations. Restore from a verified backup or deploy a forward-fix migration under review.
4. Reconcile any writes made during the failed release before reopening service.


## Automated backup/restore evidence

CI verifies the PostgreSQL assessment schema can be dumped in custom format, restored into an isolated empty database, and queried for both applied migration records. This is a repeatable database-engine smoke test using synthetic schema data. It does not prove backup completeness for the live MongoDB application store, off-site retention, encryption-key recovery, point-in-time recovery, RPO/RTO targets or a production disaster-recovery drill.


The PostgreSQL development schema now includes tables for user notifications, patient timeline events and weekly clinician availability. The MongoDB application runtime remains active; the target schema does not imply a live-data migration.
