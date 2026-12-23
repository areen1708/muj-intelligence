#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
set -a; [ -f .env ] && . ./.env; set +a
cd services/ai
exec .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port "${AI_PORT:-8000}"
