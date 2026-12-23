#!/usr/bin/env bash
# Recreates the throw-away database muj_e2e, seeds the catalogue and one administrator, and serves the built app.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f apps/web/dist/index.html ] || npm run build -w @muj/web
ADMIN_URL="${E2E_ADMIN_URL:-postgresql://muj:muj@localhost:5432/postgres}"
export DATABASE_URL="${ADMIN_URL%/*}/muj_e2e" STORAGE_DIR=./storage/e2e API_PORT=4100 WEB_ORIGIN=http://localhost:4100 LLM_PROVIDER=none ADMIN_EMAIL=admin@e2e.test ADMIN_PASSWORD=e2e-admin-password
node --input-type=module -e 'import pg from "pg"; const c = new pg.Client(process.argv[1]); await c.connect(); await c.query("DROP DATABASE IF EXISTS muj_e2e WITH (FORCE)"); await c.query("CREATE DATABASE muj_e2e"); await c.end()' "$ADMIN_URL"
export IMPORT_DIR=./storage/e2e-import
rm -rf storage/e2e storage/e2e-import && mkdir -p storage/e2e-import/misc
# Names that say nothing: subject, type, exam and year have to come from the documents.
cp tests/fixtures/generated/CSC2201_MAKEUP_2022-23_scanned.pdf storage/e2e-import/misc/scan1.pdf; cp tests/fixtures/generated/CSC2201_Assignment_2.docx storage/e2e-import/misc/file2.docx; cp tests/fixtures/generated/CSC2201_MTE_2024-25.pdf storage/e2e-import/CSC2203_wrong_code.pdf
npm run -s db:migrate && npm run -s db:seed
cd apps/api && exec npx tsx src/server.ts
