#!/usr/bin/env bash
# Sets up this app on a fresh Ubuntu server (x86 or ARM): Docker, firewall, settings, HTTPS. Run inside the cloned repository:
#   sudo bash infrastructure/scripts/server-setup.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
ask() { local v; read -r ${3:+-s} -p "$2: " v </dev/tty; [ -z "${3:-}" ] || echo >&2; printf -v "$1" '%s' "$v"; }
r() { openssl rand -hex "$1"; }
have() { grep -q "^$1=." .env 2>/dev/null; }
set_env() { sed -i "/^$1=/d" .env; printf '%s=%s\n' "$1" "$2" >> .env; }

if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
# Oracle's Ubuntu images refuse everything but SSH until told otherwise.
if command -v iptables >/dev/null; then iptables -C INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT; command -v netfilter-persistent >/dev/null && netfilter-persistent save >/dev/null || true; fi

[ -f .env ] || { cp .env.example .env; chmod 600 .env; }
if ! have DOMAIN; then
  ask DOMAIN "Your address, for example mujprep.duckdns.org"; set_env DOMAIN "$DOMAIN"
  if [[ "$DOMAIN" == *.duckdns.org ]]; then ask TOKEN "DuckDNS token (hidden, Enter to skip)" hide; [ -z "$TOKEN" ] || echo "DuckDNS: $(curl -fsS "https://www.duckdns.org/update?domains=${DOMAIN%.duckdns.org}&token=$TOKEN&ip=")"; fi
  ask ADMIN_ID "Administrator email or numeric ID"; set_env ADMIN_EMAIL "$ADMIN_ID"
  while :; do ask PW "Administrator password, at least 12 characters (hidden)" hide; [ "${#PW}" -ge 12 ] && break; echo "Too short."; done; set_env ADMIN_PASSWORD "'$PW'"
  ask INVITE "Invite code to keep (Enter makes a new one)"; set_env SIGNUP_CODE "${INVITE:-$(r 6)}"
  ask GEMINI "Gemini API key (hidden, Enter for no AI)" hide
  if [ -n "$GEMINI" ]; then set_env GEMINI_API_KEY "$GEMINI"; set_env LLM_PROVIDER gemini; set_env LLM_MODEL gemini-3.5-flash-lite; set_env LLM_INPUT_USD_PER_MTOK 0.3; set_env LLM_OUTPUT_USD_PER_MTOK 2.5; set_env LLM_MONTHLY_BUDGET_USD 10; fi
fi
have POSTGRES_PASSWORD || set_env POSTGRES_PASSWORD "$(r 24)"
grep -q "^AI_SERVICE_TOKEN=change-me" .env && set_env AI_SERVICE_TOKEN "$(r 32)"

docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --wait
echo
echo "Running at https://$(grep '^DOMAIN=' .env | cut -d= -f2)"
echo "Invite code: $(grep '^SIGNUP_CODE=' .env | cut -d= -f2)"
echo "In Oracle's console, ports 80 and 443 must also be allowed (Networking > security list). Backups are in ./backups: copy them elsewhere now and then."
