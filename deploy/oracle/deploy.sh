#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

ENV_FILE="${ENV_FILE:-.env.oracle}"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE. Copy .env.oracle.example and replace all placeholders." >&2
  exit 2
fi

compose() {
  docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.oracle.yml "$@"
}

# Validate the combined production overlay before touching running services.
compose config --quiet

# Bring up only MongoDB, PostgreSQL and the existing browser-facing app first.
# Express and analytics are intentionally started after the schema/roles exist.
compose up -d --build --wait --wait-timeout 240 mongo postgres backend frontend

# The database-owner URL and login passwords are injected only into this
# short-lived maintenance container, not the long-running application services.
compose run --build --rm db-migrate

# Start the parallel APIs after their PostgreSQL schema and privileges are ready.
compose up -d --build --wait --wait-timeout 240 express-api analytics-service

# Public ingress is Caddy only; all databases and APIs remain private.
compose up -d --build --wait caddy
compose ps
