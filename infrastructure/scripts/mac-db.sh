#!/usr/bin/env bash
# Starts Homebrew's PostgreSQL and creates the local role and databases if they are missing.
set -euo pipefail
P="$(brew --prefix)"; export PATH="$P/opt/postgresql@17/bin:$PATH"
if ! pg_isready -q -h localhost; then
  brew services start postgresql@17 >/dev/null || true
  for _ in $(seq 20); do pg_isready -q -h localhost && break; sleep 1; done
  pg_isready -q -h localhost || LC_ALL=en_US.UTF-8 pg_ctl -D "$P/var/postgresql@17" -l "$P/var/log/postgresql@17.log" -w start >/dev/null || true
fi
pg_isready -q -h localhost || { echo "PostgreSQL did not start. Look at $P/var/log/postgresql@17.log" >&2; exit 1; }
if ! PGPASSWORD=muj psql -h localhost -U muj -d postgres -Atc 'select 1' >/dev/null 2>&1; then
  psql -h localhost -d postgres -qc "CREATE ROLE muj LOGIN SUPERUSER PASSWORD 'muj'" || { echo "Could not create the database role. Another PostgreSQL (for example Postgres.app) may be using port 5432. Quit it and run this again." >&2; exit 1; }
fi
sql() { PGPASSWORD=muj psql -h localhost -U muj -d postgres -Atqc "$1"; }
[ "$(sql "select count(*) from pg_available_extensions where name='vector'")" = 1 ] || { echo "The PostgreSQL on port 5432 has no pgvector. Quit other PostgreSQL apps, then run: brew services restart postgresql@17" >&2; exit 1; }
for d in muj muj_test; do [ "$(sql "select count(*) from pg_database where datname='$d'")" = 1 ] || sql "CREATE DATABASE $d"; done
echo "PostgreSQL $(sql 'show server_version') is ready, with pgvector"
