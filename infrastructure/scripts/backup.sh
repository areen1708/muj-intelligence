#!/usr/bin/env bash
# Database dump plus uploaded files into ./backups. Restore steps are in docs/DEPLOYMENT.md.
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; [ -f .env ] && . ./.env; set +a
OUT="${1:-backups}/$(date +%Y%m%d-%H%M%S)"; mkdir -p "$OUT"; chmod 700 "$OUT"
pg_dump --format=custom --file "$OUT/db.dump" "$DATABASE_URL"
if [ "${STORAGE_DRIVER:-local}" = local ]; then tar czf "$OUT/storage.tgz" -C "${STORAGE_DIR:-./storage}" --exclude=./test --exclude=./e2e .; else echo "Files are in S3: use bucket versioning or replication."; fi
echo "Backup written to $OUT"
