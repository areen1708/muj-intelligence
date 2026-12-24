#!/usr/bin/env bash
# Starts the production stack from nothing with throw-away secrets, checks it, restarts it, and restores a backup into an empty database.
# Needs Docker, and beta.localhost pointing to this machine. Uses the Compose project "muj-check" and removes it, with its volumes, at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
T=$(mktemp -d); export BACKUP_DIR="$T/backups"; r() { openssl rand -hex 16; }
export DOMAIN=beta.localhost ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="$(r)" SIGNUP_CODE="$(r)" POSTGRES_PASSWORD="$(r)" AI_SERVICE_TOKEN="$(r)"
[ -f .env ] && { echo "This check writes its own .env; run it in a checkout without one."; exit 1; }
{ cat .env.example; for v in DOMAIN ADMIN_EMAIL ADMIN_PASSWORD SIGNUP_CODE POSTGRES_PASSWORD AI_SERVICE_TOKEN; do echo "$v=${!v}"; done; } > .env
dc() { docker compose -p muj-check -f docker-compose.yml -f docker-compose.prod.yml ${CHECK_OVERRIDE:+-f "$CHECK_OVERRIDE"} "$@"; }
trap 'c=$?; [ $c = 0 ] || dc logs --tail 60; dc down -v >/dev/null 2>&1 || true; rm -f .env; rm -rf "$T" 2>/dev/null || true; exit $c' EXIT
wait_up() { for _ in $(seq 60); do curl -fsS --cacert "$T/ca.crt" "https://$DOMAIN/api/health" 2>/dev/null | grep -q '"ok":true' && return; sleep 2; done; echo "The app did not answer"; return 1; }

# On shared CI machines something else holds port 80 or 443 now and then: say what it is and give it up to two minutes.
held() { ss -Hltn '( sport = :80 or sport = :443 )' | grep -q .; }
for i in $(seq 24); do held || break; [ "$i" = 1 ] && { echo "Port 80 or 443 is in use, waiting:"; { sudo -n ss -ltnp 2>/dev/null || ss -ltnp; } | grep -E ':(80|443) ' || true; }; sleep 5; done
dc up -d --wait ${CHECK_BUILD---build} || { echo "Trying once more"; { sudo -n ss -tanp 2>/dev/null || ss -tanp; } | grep -E ':(80|443) ' | head -8 || true; sleep 20; dc up -d --wait; }
for _ in $(seq 30); do dc cp proxy:/data/caddy/pki/authorities/local/root.crt "$T/ca.crt" >/dev/null 2>&1 && break; sleep 1; done
wait_up; CHECK_URL="https://$DOMAIN" NODE_EXTRA_CA_CERTS="$T/ca.crt" node tests/deploy/check.mjs

! dc exec -T ai python -c 'import socket; socket.create_connection(("1.1.1.1", 443), 3)' 2>/dev/null || { echo "The document service can reach the internet"; exit 1; }
open=$(docker ps --filter label=com.docker.compose.project=muj-check --format '{{.Ports}}' | grep -oE '(0\.0\.0\.0|\[::\]):[0-9]+' | grep -vE ':(80|443)$' || true); [ -z "$open" ] || { echo "Reachable from outside: $open"; exit 1; }
echo "ok  the document service has no way out, and only ports 80 and 443 are open"

count() { dc exec -T db psql -U muj -d "$1" -Atc 'SELECT (SELECT count(*) FROM "Question"), (SELECT count(*) FROM "User"), (SELECT count(*) FROM "ResourceVersion")'; }
before=$(count muj); files=$(dc exec -T app sh -c 'cd storage && find . -type f | sort | xargs sha256sum | sha256sum')
dc exec -T backup bash /backup.sh once
B=$(dc exec -T backup sh -c 'ls -d /backups/20*-* | sort | tail -1' | tr -d '\r')
dc exec -T db createdb -U muj restored; dc exec -T backup cat "$B/db.dump" | dc exec -T db pg_restore -U muj --no-owner --exit-on-error -d restored
[ "$(count restored)" = "$before" ]; [ "$(dc exec -T backup sh -c "mkdir -p /tmp/r && tar xzf $B/storage.tgz -C /tmp/r && cd /tmp/r && find . -type f | sort | xargs sha256sum | sha256sum")" = "$files" ]
echo "ok  a backup restores completely ($before)"

dc down >/dev/null 2>&1; dc up -d --wait >/dev/null 2>&1; wait_up; [ "$(count muj)" = "$before" ] && [ "$(dc exec -T app sh -c 'cd storage && find . -type f | sort | xargs sha256sum | sha256sum')" = "$files" ]
echo "ok  data and files survive replacing every container"
pw=$(dc exec -T app npm run -s account -w @muj/api -- reset "$ADMIN_EMAIL" | sed -n "s/^New password.*: //p"); [ -n "$pw" ]
[ "$(curl -s --cacert "$T/ca.crt" -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$pw\"}" "https://$DOMAIN/api/v1/auth/login")" = 200 ]
echo "ok  an account can be recovered on the server"
SIGNUP_CODE="" dc config >/dev/null 2>&1 && { echo "Compose accepted an open sign-up"; exit 1; }
out=$(timeout 30 docker compose -p muj-check -f docker-compose.yml -f docker-compose.prod.yml ${CHECK_OVERRIDE:+-f "$CHECK_OVERRIDE"} run --rm -T --no-deps -e SIGNUP_CODE= --entrypoint "" app npm start -w @muj/api 2>&1 || true)
grep -q "Not starting on a public address" <<<"$out" || { echo "$out"; exit 1; }
echo "ok  the app refuses to start publicly without an invite code"
echo "Deployment check passed."
