# MediCore — AWS EC2 staging deployment

## 1. Purpose and architecture

This runbook documents the current AWS EC2 staging deployment.

The running application uses:
- Vite frontend served by Nginx on public HTTP port 80.
- Existing FastAPI backend on the private Docker network.
- MongoDB 7 with authentication enabled.
- Clerk test-mode authentication.
- Synthetic assessment data only.

PostgreSQL, Express API, analytics and the OCI Caddy configuration are
defined elsewhere in the repository but are not part of this AWS runtime.

This is a single-VM staging/demo environment. It is not a production
clinical deployment and must not store real patient information.

## 2. Prerequisites

- Ubuntu EC2 instance with Docker Engine and Docker Compose.
- Repository cloned into ~/medicore.
- AWS overlay: docker-compose.aws.yml.
- Private environment file: .env (permissions 600).
- Clerk test-mode keys and a verified test account.
- MongoDB credentials generated locally on the server.

Never commit, print, share or upload .env or database credentials.

## 3. Network exposure

The frontend is published on TCP port 80.

MongoDB and the FastAPI backend are exposed only inside the Docker
network; their container ports are not published to the public host.

Restrict SSH (TCP 22) to trusted source addresses. Do not expose
MongoDB or backend ports in the EC2 security group.

This deployment currently uses HTTP, not HTTPS. Do not use real
credentials or patient information beyond the synthetic assessment data.

## 4. Start and inspect services

Run from the repository root:

    cd ~/medicore

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml up -d

Inspect service status:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml ps

Check frontend HTTP:

    curl -sSI http://localhost

Check backend and database readiness:

    curl -sS http://localhost/api/health/ready

Expected readiness response:

    {"status":"ready","database":"connected"}

## 5. Restart and stop

Restart the running services:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml restart

Stop the services without deleting persistent volumes:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml down

Start them again:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml up -d

Do not use 'down -v'. Removing volumes can permanently delete database data.

The current services use Docker restart policy 'unless-stopped'.

## 6. Logs and troubleshooting

View recent logs:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml logs --tail=200

Follow backend logs:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml logs -f backend

Follow frontend logs:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml logs -f frontend

Follow MongoDB logs:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml logs --tail=100 mongo

Check disk and memory:

    df -h
    free -h
    sudo docker stats --no-stream

If a container is unhealthy, inspect its logs and health status before
rebuilding or changing configuration. Never delete database volumes
as a troubleshooting shortcut.

## 7. Updating application code

Review the Git branch and working tree before pulling changes:

    git status --short
    git branch --show-current

Preserve local changes before switching branches or pulling updates.
After reviewing and obtaining the intended code version, rebuild the
affected services:

    sudo docker compose -f docker-compose.yml -f docker-compose.aws.yml up -d --build backend frontend

Check readiness and browser behavior after each update.

Do not run the OCI deployment script on this AWS host.

## 8. Persistent data and backups

MongoDB uses the named Docker volume 'medicore-mongo', mounted at
/data/db. The MongoDB application account is scoped to the MediCore
database with readWrite privileges.

The current AWS deployment does not yet have a verified automated
backup and restore procedure.

Before any destructive operation or database migration, establish a
verified backup and test its restore procedure. Store backups encrypted
outside the EC2 instance with restricted access and retention.

A Docker volume on the same VM is persistent across container recreation,
but it is not an off-host disaster-recovery backup.

Do not assume the OCI backup script is compatible with this AWS topology.

## 9. Security and operating limits

- Keep .env private and set permissions to 600.
- Use Clerk test-mode credentials for this staging environment.
- Keep external integrations in sandbox mode.
- Never publish MongoDB or backend ports to the internet.
- Do not put secrets in Git, terminal output, screenshots or support messages.
- Use synthetic patient and appointment records only.
- Review AWS security group rules and billing before adding infrastructure.

This single-VM HTTP deployment does not provide high availability,
automated disaster recovery, clinical certification or authorization
to process real patient data.

## Verified MongoDB backup and restore test

**Test date:** 2026-12-06
**Environment:** AWS EC2 staging, synthetic data only

A MongoDB archive was created from the `medicore` database using
`mongodump --archive --gzip`.

- Archive: `~/backups/medicore/medicore-20261206-180531.archive.gz`
- Archive size: approximately 3.0 KB
- File permissions: `600`
- SHA-256: `68b323bd921b721d7ca20ee1c022f8b6652b00656791f92c7aa5834c05b81f38`
- Gzip integrity check: passed

The archive was restored into a separate database named
`medicore_restore_test`, using namespace remapping. The live `medicore`
database was not overwritten.

**Restore result:** 9 documents restored, 0 failures.

A subsequent comparison checked all 20 source collections against the
restored database. All collection document counts matched:

| Collection | Documents |
|---|---:|
| patients | 3 |
| events | 3 |
| notifications | 2 |
| users | 1 |
| All other 16 collections | 0 |

**Verification:** passed; all 20 collection counts matched.

**Limitations:** This test demonstrates a successful logical backup and
restore on the same EC2 instance. The archive is not an off-instance
disaster-recovery copy, and no automated backup schedule or retention
policy is configured. The archive contains application data and must be
kept private. This test used synthetic staging data only.
