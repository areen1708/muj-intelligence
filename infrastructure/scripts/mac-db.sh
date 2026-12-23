#!/usr/bin/env bash
# Starts Homebrew's PostgreSQL and creates the local role and databases if they are missing.
set -euo pipefail
P="$(brew --prefix)"
# Homebrew builds pgvector for two PostgreSQL versions only, and they change over time. Ask the installed package.
SUPPORTED="$(ls "$P/opt/pgvector/share" 2>/dev/null | grep '^postgresql@' | sort -t@ -k2 -n || true)"
[ -n "$SUPPORTED" ] || { echo "pgvector is not installed. Run: bash infrastructure/scripts/mac.sh" >&2; exit 1; }
PG=""; for v in $SUPPORTED; do [ -d "$P/opt/$v" ] && { PG=$v; break; }; done   # one that is already installed, otherwise the older one
PG="${PG:-$(echo "$SUPPORTED" | head -1)}"
[ "${1:-}" = --version ] && { echo "$PG"; exit 0; }
[ -x "$P/opt/$PG/bin/pg_ctl" ] || brew install "$PG"
export PATH="$P/opt/$PG/bin:$PATH"
if ! pg_isready -q -h localhost; then
  brew services start "$PG" >/dev/null || true
  for _ in $(seq 20); do pg_isready -q -h localhost && break; sleep 1; done
  pg_isready -q -h localhost || LC_ALL=en_US.UTF-8 pg_ctl -D "$P/var/$PG" -l "$P/var/log/$PG.log" -w start >/dev/null || true
fi
pg_isready -q -h localhost || { echo "PostgreSQL did not start. Look at $P/var/log/$PG.log" >&2; exit 1; }
if ! PGPASSWORD=muj psql -h localhost -U muj -d postgres -Atc 'select 1' >/dev/null 2>&1; then
  psql -h localhost -d postgres -qc "CREATE ROLE muj LOGIN SUPERUSER PASSWORD 'muj'" || { echo "Could not create the database role. Another PostgreSQL (for example Postgres.app) may be using port 5432. Quit it and run this again." >&2; exit 1; }
fi
sql() { PGPASSWORD=muj psql -h localhost -U muj -d postgres -Atqc "$1"; }
if [ "$(sql "select count(*) from pg_available_extensions where name='vector'")" != 1 ]; then
  echo "Another PostgreSQL ($(sql 'show server_version')) is using port 5432, and it has no pgvector. This app needs $PG." >&2
  brew services list | awk -v pg="$PG" '$1 ~ /^postgresql/ && $1 != pg && $2 == "started" {print "Stop it with: brew services stop " $1}' >&2
  echo "Then run this script again. (If you use Postgres.app, quit it.)" >&2; exit 1
fi
for d in muj muj_test; do [ "$(sql "select count(*) from pg_database where datname='$d'")" = 1 ] || sql "CREATE DATABASE $d"; done
echo "PostgreSQL $(sql 'show server_version') is ready, with pgvector"
