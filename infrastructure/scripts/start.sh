#!/usr/bin/env bash
# Starts the database (on a Mac), the document service, the API and the web app, then opens the browser. Stop with Ctrl C.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f .env ] && [ -d node_modules ] || { echo "Not installed yet. On a Mac run: bash infrastructure/scripts/mac.sh" >&2; exit 1; }
if [ "$(uname -s)" = Darwin ]; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)"; done
  export PATH="$(brew --prefix)/opt/node@22/bin:$PATH"; bash infrastructure/scripts/mac-db.sh
fi
URL=http://localhost:5173
if curl -fs "$URL/api/health" >/dev/null 2>&1; then echo "Already running: $URL"; [ -n "${NO_OPEN:-}" ] || ! command -v open >/dev/null || open "$URL"; exit 0; fi
if command -v lsof >/dev/null; then for p in 4000 5173 8000; do lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1 && { echo "Port $p is used by another program:"; lsof -nP -iTCP:$p -sTCP:LISTEN | tail -1; exit 1; }; done; fi
( for _ in $(seq 90); do curl -fs "$URL/api/health" 2>/dev/null | grep -q '"ok":true' && break; sleep 1; done
  printf '\n  Ready: %s\n  Sign in as %s. The password is ADMIN_PASSWORD in %s/.env\n\n' "$URL" "$(grep '^ADMIN_EMAIL=' .env | cut -d= -f2-)" "$PWD"
  [ -n "${NO_OPEN:-}" ] || ! command -v open >/dev/null || open "$URL" ) &
exec npm run dev
