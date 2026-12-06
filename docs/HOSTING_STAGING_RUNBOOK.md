# MediCore staging hosting runbook

**Deployment class:** synthetic-data staging only  
**Application state:** parallel-service migration; the browser-facing app still uses FastAPI + MongoDB  
**Production/PHI use:** not approved

This runbook describes the intended cloud topology. It does not claim that a cloud environment has been provisioned or deployed.

## 1. Service topology

Expose only the frontend service publicly. Keep application APIs and databases on the platform's private network.

| Service | Container port | Network exposure | Purpose |
|---|---:|---|---|
| `frontend` | 80 | Public HTTPS domain | Vite build served by Nginx; same-origin `/api/*` proxy |
| `backend` | 8001 | Private | Current live FastAPI API and MongoDB-backed application |
| `db-migrate` | One-shot | No network listener | Short-lived maintenance job for PostgreSQL migrations and role provisioning; never a public service |
| `mongo` / managed MongoDB | 27017 | Private | Current application system of record |
| `postgres` / managed PostgreSQL | 5432 | Private | Assessment schema and parallel Express/analytics data plane |
| `express-api` | 8002 | Private | Parallel Express/PostgreSQL REST API; not yet the frontend's live API |
| `analytics-service` | 8003 | Private | Aggregate-only analytics service |

Browser request path:

`Browser → HTTPS frontend domain → Nginx /api proxy → private FastAPI backend → MongoDB`

The Nginx upstream is runtime-configurable with `BACKEND_UPSTREAM`. Do not change it to Express until endpoint parity, user/session behavior, file handling, permissions, and end-to-end regression are accepted.

## 2. Oracle Cloud Always Free VM

Railway is not the hosting target for this deployment. The selected alternative is OCI Always Free, using one Ubuntu/Ampere A1 VM and the repository's Docker Compose overlay. The exact account/VM/DNS/bootstrap sequence is documented in [deploy/oracle/README.md](../deploy/oracle/README.md).

The service configuration is:

| Component | OCI deployment | Exposure |
|---|---|---|
| Caddy | Automatic HTTPS reverse proxy | Public TCP 80/443 and UDP 443 |
| Frontend/Nginx | Container on the Docker private network | Private; reachable through Caddy |
| FastAPI backend | Container on the Docker private network | Private port 8001 |
| Express API | Container on the Docker private network | Private port 8002 |
| Analytics | Container on the Docker private network | Private port 8003 |
| MongoDB | Persistent authenticated container volume | Private port 27017; no host mapping |
| PostgreSQL | Persistent container volume | Private port 5432; no host mapping |
| db-migrate | One-shot maintenance container | No listener; owner credentials only for this run |

Create the VM within the published Always Free home-region OCPU, memory and boot/block-storage allowances. Use an Ubuntu 24.04 ARM/Ampere A1 image, keep SSH ingress restricted to your own IP/CIDR, and expose only the web ingress ports. OCI may reclaim compute it classifies as idle and A1 capacity is not guaranteed; check the current Oracle limits and keep independent backups.

The OCI overlay `docker-compose.oracle.yml` enables MongoDB root authentication and creates an application user limited to `readWrite` on the MediCore database. Caddy terminates HTTPS and proxies to the private frontend container. Only Caddy publishes host ports. Do not publish MongoDB, PostgreSQL, FastAPI, Express or analytics.

Copy `.env.oracle.example` to `.env.oracle`, generate distinct URI-safe passwords, set the domain and Clerk staging keys, and run:

```bash
./deploy/oracle/deploy.sh
```

The deployment script starts MongoDB/PostgreSQL and the current app, applies the relational migrations and role provisioning with the short-lived maintenance container, then starts Express/analytics and Caddy. Use synthetic identities and records only. No live cloud resource or DNS record is created by repository automation.

## 3. Deploy order

1. Create the isolated staging databases and configure credentials.
2. Run the one-shot `db-migrate` maintenance job, built from the backend image, with the PostgreSQL migration-owner URL and role secrets. It applies migrations and provisions logins:
   ```sh
   python -m postgres.migrate
   python -m postgres.provision_roles
   ```
   Run both from the backend image working directory. The migration runner is checksum-verified and safe to invoke repeatedly. The role provisioner is intended for an administrator/migration-owner connection, not the Express or analytics login. Do not put the owner URL or password into the long-running `backend` container.
3. Deploy the `backend` service with its MongoDB connection and Clerk staging keys only.
4. Confirm `GET /health/live` and `GET /api/health/ready` from inside the private network.
5. Deploy `express-api` with the dedicated application database login. Confirm `GET /health/live` and `GET /health/ready`. Keep it private.
6. Deploy `analytics-service` with the dedicated analytics login. Confirm `GET /health/live` and `GET /health/ready`. Keep it private.
7. Deploy `frontend` with `BACKEND_UPSTREAM=http://<backend-private-host>:8001`. Attach the public HTTPS domain to port 80.
8. Configure Clerk's allowed origins, sign-in/sign-up redirect URLs and test-mode keys for the staging host.
9. Run the staging verification workflow, then perform authenticated manual tests using fictional users and synthetic patient records.

The backend and Express APIs must receive the exact public frontend origin in `CORS_ORIGINS` if direct browser calls are introduced. Current browser API calls use the Nginx same-origin proxy.

## 4. Required variables

Values below describe names and intent; secrets must be entered through the hosting provider's secret manager, not committed to Git or pasted into chat.

### `backend` (long-running API)

| Variable | Value / purpose |
|---|---|
| `MONGO_URL` | Private MongoDB URI, including TLS/auth as required |
| `DB_NAME` | `medicore_staging` |
| `CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` | Staging/test Clerk keys |
| `ADMIN_EMAIL` | Verified test admin address |
| `CORS_ORIGINS` | Exact staging frontend origin |
| `INTEGRATION_MODE` | `sandbox` |

### `db-migrate` (one-shot maintenance job)

| Variable | Value / purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL migration-owner/admin connection; never add to the long-running backend |
| `POSTGRES_APP_USER` / `POSTGRES_APP_PASSWORD` | Dedicated Express login name and secret |
| `POSTGRES_ANALYTICS_USER` / `POSTGRES_ANALYTICS_PASSWORD` | Dedicated analytics login name and secret |

Optional LLM, object-storage and email keys should remain unset until their corresponding sandbox integration has been reviewed and tested.

### `express-api`

Use discrete connection fields to avoid URL-encoding errors in generated database passwords:

- `PGHOST`: private PostgreSQL host
- `PGPORT`: `5432`
- `PGDATABASE`: staging PostgreSQL database name
- `PGUSER`: same value as `POSTGRES_APP_USER`
- `PGPASSWORD`: same secret as `POSTGRES_APP_PASSWORD`
- `PGSSLMODE`: `require` only when required by the provider's database connection instructions
- `PG_POOL_MAX`: start with `5` for a small staging database
- `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `ADMIN_EMAIL`

Never give this service the migration-owner password.

### `analytics-service`

Use the same `PGHOST`, `PGPORT`, `PGDATABASE` values, but set:
- `PGUSER` to `POSTGRES_ANALYTICS_USER`
- `PGPASSWORD` to `POSTGRES_ANALYTICS_PASSWORD`
- `PGSSLMODE` as required by the provider
- staging Clerk keys

This login is a member of `medicore_analytics_reader`, has a read-only transaction default, and is intended to read approved aggregate views and call narrow aggregate/identity functions only. Do not grant it direct patient or clinical-table reads.

### `frontend`

- `BACKEND_UPSTREAM=http://<backend-private-host>:8001`
- Attach the provider's HTTPS domain to port `80`.

Nginx preserves the incoming `/api/*` path and disables proxy buffering to support streaming endpoints. It also accepts uploads up to the application's 20 MB document limit plus multipart overhead.

## 5. Security and privacy controls

- Use synthetic patients, fictional identities and sandbox messages only.
- Never import or enter real patient information, documents, diagnoses or appointments in this staging environment.
- Do not publish MongoDB, PostgreSQL, Express or analytics ports to the public internet.
- Keep database-owner credentials away from runtime API services other than the migration-capable backend container.
- Store secrets in the platform secret manager. Rotate any secret that has been pasted into a repository, log or chat.
- Keep the Nginx frontend as the only public ingress. Let the hosting platform terminate TLS and maintain the HTTPS certificate.
- Set non-root runtime images, health probes, restart policies, resource limits and an explicit log-retention policy.
- Configure managed, encrypted, off-host MongoDB and PostgreSQL backups before any persistent staging data is entered. Schedule a restore test into separate databases.
- Use provider logs/metrics and alerts for restarts, sustained 5xx rates, database saturation, backup failures and disk usage.

## 6. Release and rollback

Before each deploy:
1. Confirm the source branch/commit and all GitHub Actions checks.
2. Take or verify a recoverable database backup before schema changes.
3. Run checksum migrations and role provisioning as a controlled release step.
4. Verify all health endpoints and run the HTTPS staging smoke workflow.
5. Record the deployed commit, migration ledger and backup reference.

For rollback, redeploy the prior application image/commit. Do not blindly roll back or edit an applied SQL migration: migrations are append-only. If a schema rollback is required, write a reviewed forward-fix migration or restore a known-good backup into a separate database and switch only after validation.

## 7. Go-live gates still open

Staging hosting does not complete the assessment or approve production use. Before a production release, the project still needs live Clerk/browser tests, reviewed MongoDB-to-PostgreSQL reconciliation and ETL/cut-over, external provider/FHIR acceptance, full cross-service E2E coverage, domain-specific privacy/legal/security review, production backup/PITR and restore drills, monitoring/incident contact ownership, repository branch protection, and a human incident tabletop with signed RCA.

The repository's current architecture remains MongoDB-backed at runtime. The PostgreSQL schema, Express API and bounded analytics service are parallel assessment components, not a verified production cut-over.
