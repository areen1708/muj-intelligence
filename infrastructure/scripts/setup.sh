#!/usr/bin/env bash
# One-time local setup for macOS (Apple Silicon or Intel) and Debian/Ubuntu. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")/../.."
need() { command -v "$1" >/dev/null || { echo "Missing: $1. $2"; MISSING=1; }; }
MISSING=0
need node "Install Node 22 or newer: brew install node@22"
need psql "Install PostgreSQL with pgvector: on a Mac run infrastructure/scripts/mac.sh, which picks matching versions"
need tesseract "Needed for scanned papers: brew install tesseract"
command -v soffice >/dev/null || [ -x /Applications/LibreOffice.app/Contents/MacOS/soffice ] || { echo "Missing: LibreOffice (needed for PPT and DOC files): brew install --cask libreoffice"; MISSING=1; }
PY=$(command -v python3.13 || command -v python3.12 || command -v python3.11 || true); [ -n "$PY" ] || { echo "Missing: Python 3.11 or newer: brew install python@3.12"; MISSING=1; }
[ "$MISSING" = 0 ] || exit 1
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "Node 22 or newer is required"; exit 1; }

if [ ! -f .env ]; then
  node -e 'const fs=require("fs"),r=n=>require("crypto").randomBytes(n).toString("hex");fs.writeFileSync(".env",fs.readFileSync(".env.example","utf8").replace("AI_SERVICE_TOKEN=change-me","AI_SERVICE_TOKEN="+r(24)).replace("ADMIN_PASSWORD=change-this-password","ADMIN_PASSWORD="+r(10)),{mode:0o600})'
  echo "Created .env with random secrets."
fi
npm install
[ -x services/ai/.venv/bin/python ] || "$PY" -m venv services/ai/.venv
services/ai/.venv/bin/python -m pip install -q --upgrade pip
services/ai/.venv/bin/python -m pip install -q -r services/ai/requirements.txt
bash infrastructure/scripts/fetch-models.sh
npm run db:generate
npm run db:migrate
# The syllabus is parsed by the document service, so run it on a spare port just for the seed.
AI_PORT=8099 bash infrastructure/scripts/run-ai.sh >/dev/null 2>&1 & AI_PID=$!
trap 'kill $AI_PID 2>/dev/null || true' EXIT
for _ in $(seq 60); do curl -fs http://localhost:8099/health >/dev/null && break; kill -0 $AI_PID 2>/dev/null || { echo "The document service did not start. Try: npm run dev:ai"; exit 1; }; sleep 1; done
AI_SERVICE_URL=http://localhost:8099 npm run db:seed
echo; echo "Ready. Start everything with: npm run dev   then open http://localhost:5173"
echo "Administrator: $(grep '^ADMIN_EMAIL=' .env | cut -d= -f2-). The password is ADMIN_PASSWORD in .env."
