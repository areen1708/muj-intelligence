#!/usr/bin/env bash
# Brings accounts, material and everything else from the Railway installation to this server. REPLACES what is on this server.
#   sudo bash infrastructure/scripts/server-move.sh      (the bucket values are in Railway: app service > Variables)
set -euo pipefail
cd "$(dirname "$0")/../.."
dc() { docker compose -f docker-compose.yml -f docker-compose.prod.yml "$@"; }
ask() { local v; read -r ${3:+-s} -p "$2: " v </dev/tty; [ -z "${3:-}" ] || echo >&2; export "$1=$v"; }
ask OLD_S3_ENDPOINT "Value of AWS_ENDPOINT_URL_S3"
ask OLD_S3_BUCKET "Value of S3_BUCKET"
ask OLD_S3_ACCESS_KEY_ID "Value of S3_ACCESS_KEY_ID"
ask OLD_S3_SECRET_ACCESS_KEY "Value of S3_SECRET_ACCESS_KEY (hidden)" hide
dc stop app
dc run --rm -e OLD_S3_ENDPOINT -e OLD_S3_BUCKET -e OLD_S3_ACCESS_KEY_ID -e OLD_S3_SECRET_ACCESS_KEY app sh -c "npm run db:migrate && npm run move -w @muj/api"
dc up -d --wait
echo "Moved. Sign in on the new address and check a few documents before you delete anything on Railway."
