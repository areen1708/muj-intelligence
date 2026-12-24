#!/usr/bin/env bash
# Runs in the `backup` container: database dump plus uploaded files at start and then once a day. The newest $KEEP are kept.
# `once` as argument makes a single backup. They hold private student files, so only root can read them.
set -euo pipefail
umask 077; mkdir -p /backups
one() {
  local out; out="/backups/$(date -u +%Y%m%d-%H%M%S)"; rm -rf /backups/*.part; mkdir "$out.part"
  pg_dump --format=custom --file "$out.part/db.dump" && tar czf "$out.part/storage.tgz" -C /files . && mv "$out.part" "$out" && echo "Backup written to $out" || { echo "BACKUP FAILED"; return 1; }
  find /backups -mindepth 1 -maxdepth 1 -type d -name '20*-*[0-9]' | sort -r | tail -n +$((KEEP + 1)) | xargs -r rm -rf
}
if [ "${1:-}" = once ]; then one; exit; fi
trap 'exit 0' TERM INT
while true; do one || true; sleep 86400 & wait $!; done
