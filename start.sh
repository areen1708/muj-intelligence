#!/usr/bin/env bash
# Starts MUJ Intelligence with one command. The first run installs what is missing and creates the database;
# later runs just start the app. Safe to run again. macOS with Homebrew, or Debian/Ubuntu.
# ./start.sh --materials also collects the course material, imports it and checks the counts.
set -euo pipefail
cd "$(dirname "$0")"
MATERIALS=0
case "${1:-}" in "") ;; --materials) MATERIALS=1 ;; *) echo "Usage: ./start.sh [--materials]"; exit 2 ;; esac
say() { printf '\n== %s\n' "$*"; }

if [ "$(uname)" = Darwin ]; then
  command -v brew >/dev/null || { echo "Homebrew is needed first. Install it from https://brew.sh and run this again."; exit 1; }
  # Homebrew builds pgvector only for the two newest PostgreSQL versions. An installation that already works with 17 keeps it, because its data is there.
  PG=postgresql@18; [ ! -f "$(brew --prefix)/share/postgresql@17/extension/vector.control" ] || PG=postgresql@17
  for f in node@22 python@3.12 "$PG" pgvector tesseract; do
    brew list --formula "$f" >/dev/null 2>&1 || { say "Installing $f"; brew install "$f"; }
  done
  [ -d /Applications/LibreOffice.app ] || { say "Installing LibreOffice"; brew install --cask libreoffice; }
  PATH="$(brew --prefix node@22)/bin:$(brew --prefix python@3.12)/bin:$(brew --prefix "$PG")/bin:$PATH"; export PATH
  pg_isready -q -h localhost || { say "Starting PostgreSQL"; brew services start "$PG"; }
  admin() { psql -X -d postgres "$@"; }
else
  for c in node psql pg_isready tesseract soffice python3; do
    command -v "$c" >/dev/null || { echo "Missing: $c. Install Node 22, then: sudo apt install postgresql postgresql-16-pgvector tesseract-ocr libreoffice-impress libreoffice-writer python3-venv"; exit 1; }
  done
  pg_isready -q -h localhost || { say "Starting PostgreSQL"; if [ "$(id -u)" = 0 ]; then service postgresql start; else sudo service postgresql start; fi; }
  admin() { if [ "$(id -u)" = 0 ]; then (cd / && runuser -u postgres -- psql -X -d postgres "$@"); else (cd / && sudo -u postgres psql -X -d postgres "$@"); fi; }
fi
for _ in $(seq 30); do pg_isready -q -h localhost && break; sleep 1; done
pg_isready -q -h localhost || { echo "PostgreSQL did not start on localhost:5432."; exit 1; }

# A custom DATABASE_URL in .env means the database is managed by you.
SETUP=0
URL=$( [ -f .env ] && grep '^DATABASE_URL=' .env | cut -d= -f2- || true)
if [ -z "$URL" ] || [ "$URL" = "postgresql://muj:muj@localhost:5432/muj" ]; then
  if [ "$(admin -Atc "SELECT 1 FROM pg_available_extensions WHERE name='vector'" 2>/dev/null)" != 1 ]; then
    echo "Port 5432 is used by another PostgreSQL, or by one without pgvector. Stop it and run this again. To see what it is:"
    echo "  lsof -nP -iTCP:5432 -sTCP:LISTEN; brew services list; docker ps"
    exit 1
  fi
  [ "$(admin -Atc "SELECT 1 FROM pg_roles WHERE rolname='muj'")" = 1 ] || admin -qc "CREATE ROLE muj LOGIN SUPERUSER PASSWORD 'muj'"
  for d in muj muj_test; do
    [ "$(admin -Atc "SELECT 1 FROM pg_database WHERE datname='$d'")" = 1 ] || { say "Creating database $d"; admin -qc "CREATE DATABASE $d OWNER muj"; [ "$d" = muj ] && SETUP=1; }
  done
  # A first run that was interrupted has no accounts yet: set up again.
  [ "$(admin -d muj -Atc 'SELECT count(*) > 0 FROM "User"' 2>/dev/null)" = t ] || SETUP=1
fi

# Set up on the first run, and again after an update that changed dependencies.
[ -f .env ] && [ -x services/ai/.venv/bin/python ] && [ -f models/all-MiniLM-L6-v2/model.onnx ] && [ -f node_modules/.package-lock.json ] || SETUP=1
{ [ package-lock.json -nt node_modules/.package-lock.json ] || [ services/ai/requirements.txt -nt services/ai/.venv/pyvenv.cfg ]; } 2>/dev/null && SETUP=1
if [ "$SETUP" = 1 ]; then say "Setting up (a few minutes the first time)"; npm run setup; touch node_modules/.package-lock.json services/ai/.venv/pyvenv.cfg; else npm run -s db:migrate >/dev/null; fi

if [ "$MATERIALS" = 1 ]; then
  say "Collecting the course material"; node infrastructure/scripts/materials.mjs fetch
  # Read several documents at once if the computer has the cores for it.
  CORES=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2); if [ "$CORES" -ge 4 ]; then export WORKER_CONCURRENCY="${WORKER_CONCURRENCY:-4}"; fi
fi

( for _ in $(seq 90); do
    if curl -fs http://localhost:4000/api/health >/dev/null && curl -fs http://localhost:5173 >/dev/null; then
      say "Ready: http://localhost:5173"
      echo "Email:    $(grep '^ADMIN_EMAIL=' .env | cut -d= -f2-)"
      echo "Password: the ADMIN_PASSWORD line in .env (unless you changed it in Settings)"
      echo "Stop with Ctrl+C."
      [ "$(uname)" = Darwin ] && open http://localhost:5173
      [ "$MATERIALS" = 1 ] && { node infrastructure/scripts/materials.mjs import || true; }
      break
    fi; sleep 1
  done ) &
exec npm run dev
