#!/usr/bin/env bash
# Installs and starts everything on a Mac (Apple Silicon or Intel). Safe to run again; it skips what is already there.
#   bash infrastructure/scripts/mac.sh             install, start, open the browser
#   bash infrastructure/scripts/mac.sh --no-start  install only
# Run outside a copy of the project, it first downloads the project to ~/muj-intelligence.
set -euo pipefail
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] || die "This script is for macOS. On Linux, install the tools listed in README.md and use: npm run setup"
START=1; [ "${1:-}" = --no-start ] && START=0

if ! command -v brew >/dev/null; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)"; done
fi
if ! command -v brew >/dev/null; then
  say "Installing Homebrew (it will ask for your Mac password)"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)"; done
fi

say "1/5  Tools"
export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1
for f in git node@22 python@3.12 pgvector tesseract; do brew list --formula "$f" >/dev/null 2>&1 || brew install "$f"; done
[ -x /Applications/LibreOffice.app/Contents/MacOS/soffice ] || command -v soffice >/dev/null || brew install --cask libreoffice
P="$(brew --prefix)"; export PATH="$P/opt/node@22/bin:$P/opt/python@3.12/bin:$PATH"

say "2/5  Project"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [ -f "$HERE/../../docker-compose.yml" ]; then cd "$HERE/../.."; else
  DIR="${MUJ_DIR:-$HOME/muj-intelligence}"
  if [ -d "$DIR/.git" ]; then echo "Using the copy in $DIR"; else git clone --branch "${MUJ_BRANCH:-main}" https://github.com/areen1708/muj-intelligence.git "$DIR"; fi
  cd "$DIR"
fi
echo "$PWD"; mkdir -p import

say "3/5  Database"
bash infrastructure/scripts/mac-db.sh
export PATH="$P/opt/$(bash infrastructure/scripts/mac-db.sh --version)/bin:$PATH"

say "4/5  Dependencies, language model, tables and the official syllabus"
npm run setup

if [ "$START" = 0 ]; then say "Installed. Start it with: bash infrastructure/scripts/start.sh"; exit 0; fi
say "5/5  Starting"
exec bash infrastructure/scripts/start.sh
