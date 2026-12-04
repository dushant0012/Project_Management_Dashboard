#!/usr/bin/env bash
# Daily SQLite backup for the TDO OS server.
# Safe while the app is running (uses SQLite's online .backup, not a file copy).
#
#   DB_DIR       folder holding the .db files        (default: the backend folder)
#   BACKUP_DIR   where dated copies are written      (default: /var/backups/tdo-os)
#   KEEP_DAYS    how long to keep local copies       (default: 14)
#   OFFSITE_DEST optional rsync target, e.g. user@backup-host:/backups/tdo-os
#                (copy must leave this server; a backup on the same disk is not enough)
#
# Cron example (daily 03:15):  15 3 * * * bash /path/to/backend/scripts/backup_databases.sh >> /var/log/tdo-backup.log 2>&1
set -euo pipefail

DB_DIR="${DB_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/tdo-os}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$BACKUP_DIR/$STAMP"

command -v sqlite3 >/dev/null || { echo "sqlite3 is not installed"; exit 1; }
case "$BACKUP_DIR" in ""|"/") echo "Refusing to use '$BACKUP_DIR' as BACKUP_DIR"; exit 1;; esac
case "$KEEP_DAYS" in ''|*[!0-9]*) echo "KEEP_DAYS must be a whole number"; exit 1;; esac

mkdir -p "$DEST"
# A half-written backup folder is worse than none: remove it if anything below fails.
trap 'rc=$?; [ "$rc" -eq 0 ] || { echo "Backup failed; removing partial $DEST"; rm -rf "$DEST"; }' EXIT

count=0
for db in "$DB_DIR"/*.db; do
  [ -e "$db" ] || continue
  name="$(basename "$db")"
  sqlite3 "$db" ".backup '$DEST/$name'"
  # Verify the copy is readable before trusting it.
  [ "$(sqlite3 "$DEST/$name" 'PRAGMA integrity_check;')" = "ok" ] || { echo "INTEGRITY CHECK FAILED: $name"; exit 1; }
  gzip -f "$DEST/$name"
  count=$((count + 1))
done

if [ "$count" -eq 0 ]; then
  echo "No .db files found in $DB_DIR - nothing was backed up."
  exit 1
fi
echo "$(date -Is) backed up $count database(s) to $DEST"

if [ -n "${OFFSITE_DEST:-}" ]; then
  rsync -a "$DEST" "$OFFSITE_DEST/"
  echo "$(date -Is) copied to $OFFSITE_DEST"
else
  echo "WARNING: OFFSITE_DEST not set - backups exist only on this server."
fi

# Only prune folders this script made (YYYYMMDD-HHMMSS), never anything else in BACKUP_DIR.
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*-[0-9]*' -mtime +"$KEEP_DAYS" -exec rm -rf {} +
