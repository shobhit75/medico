#!/usr/bin/env bash
set -Eeuo pipefail

REPO_DIR="/home/ubuntu/medicore"
BACKUP_DIR="/var/backups/medicore"
DB_NAME="medicore"
RETENTION_DAYS=7

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

exec 9>/run/lock/medicore-mongodb-backup.lock
if ! flock -n 9; then
    echo "Another MongoDB backup is already running; exiting."
    exit 0
fi

STAMP="$(date -u +%Y%m%d-%H%M%S)"
ARCHIVE="$BACKUP_DIR/${DB_NAME}-${STAMP}.archive.gz"
TEMP_ARCHIVE="$(mktemp "$BACKUP_DIR/.${DB_NAME}-${STAMP}.XXXXXX")"

cleanup() {
    rm -f "$TEMP_ARCHIVE"
}
trap cleanup EXIT

cd "$REPO_DIR"

echo "Starting MongoDB backup at $(date -u --iso-8601=seconds)"

docker compose \
    -f docker-compose.yml \
    -f docker-compose.aws.yml \
    exec -T mongo sh -c \
    'mongodump --host 127.0.0.1 \
      --username "$MONGO_INITDB_ROOT_USERNAME" \
      --password "$MONGO_INITDB_ROOT_PASSWORD" \
      --authenticationDatabase admin \
      --db medicore \
      --archive --gzip' > "$TEMP_ARCHIVE"

test -s "$TEMP_ARCHIVE"
gzip -t "$TEMP_ARCHIVE"
chmod 600 "$TEMP_ARCHIVE"
mv "$TEMP_ARCHIVE" "$ARCHIVE"
trap - EXIT

sha256sum "$ARCHIVE" > "${ARCHIVE}.sha256"
chmod 600 "${ARCHIVE}.sha256"

echo "Backup created: $ARCHIVE"
echo "Backup size: $(du -h "$ARCHIVE" | cut -f1)"
echo "SHA-256: $(cut -d' ' -f1 "${ARCHIVE}.sha256")"
echo "Gzip integrity: PASSED"

find "$BACKUP_DIR" -maxdepth 1 -type f \
    -name 'medicore-*.archive.gz' \
    -mtime +"$RETENTION_DAYS" -delete

find "$BACKUP_DIR" -maxdepth 1 -type f \
    -name 'medicore-*.archive.gz.sha256' \
    -mtime +"$RETENTION_DAYS" -delete

echo "Retention cleanup: archives older than ${RETENTION_DAYS} days removed."
echo "MongoDB backup completed successfully."
