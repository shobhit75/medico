#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"
ENV_FILE="${ENV_FILE:-.env.oracle}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE." >&2
  exit 2
fi

# Load the protected deployment file only for this backup process. The MongoDB
# root credential is passed to a one-shot archive command, never to the API.
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a
MONGO_ROOT_URL="mongodb://${MONGO_ROOT_USER}:${MONGO_ROOT_PASSWORD}@mongo:27017/?authSource=admin"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

compose() {
  docker compose --env-file "$ENV_FILE" -f docker-compose.yml -f docker-compose.oracle.yml "$@"
}

POSTGRES_FILE="$BACKUP_DIR/medicore-postgres-$STAMP.dump"
MONGO_CONTAINER_FILE="/tmp/medicore-mongo-$STAMP.jsonl.gz"
MONGO_FILE="$BACKUP_DIR/medicore-mongo-$STAMP.jsonl.gz"

compose exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom' > "$POSTGRES_FILE"
compose exec -T -e MONGO_URL="$MONGO_ROOT_URL" backend python scripts/mongo_archive.py dump --database "$DB_NAME" --output "$MONGO_CONTAINER_FILE"
compose cp "backend:$MONGO_CONTAINER_FILE" "$MONGO_FILE"
compose exec -T backend rm -f "$MONGO_CONTAINER_FILE"

(
  cd "$BACKUP_DIR"
  sha256sum "$(basename "$POSTGRES_FILE")" "$(basename "$MONGO_FILE")" > "checksums-$STAMP.sha256"
)
chmod 600 "$POSTGRES_FILE" "$MONGO_FILE" "$BACKUP_DIR/checksums-$STAMP.sha256"
echo "Synthetic-data backups created under $BACKUP_DIR"
echo "Copy them to a separate encrypted/off-host location; this script does not provide off-host backup."
