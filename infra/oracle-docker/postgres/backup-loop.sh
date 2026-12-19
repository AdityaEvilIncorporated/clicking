#!/bin/bash
# Daily WAL-G base backup + retention, run by the `walg-backup` sidecar.
# Continuous WAL goes up from Postgres itself (archive_command). This adds a full base
# backup once a day so a restore never has to replay more than ~24h of WAL.
#   BACKUP_HOUR_UTC, BACKUP_MINUTE_UTC  time to run (default 21:00 UTC = 02:30 IST)
#   BACKUP_RETAIN_FULL  how many full backups to keep (default 7)
# No patient data is printed: WAL-G logs only file names and sizes.
set -euo pipefail

: "${WALG_S3_PREFIX:?WALG_S3_PREFIX is not set}"
: "${PGDATA:?PGDATA is not set}"
HOUR="${BACKUP_HOUR_UTC:-21}"
MINUTE="${BACKUP_MINUTE_UTC:-0}"
RETAIN="${BACKUP_RETAIN_FULL:-7}"

log() { echo "$(date -u +%FT%TZ) walg-backup: $*"; }

wait_for_postgres() {
  until pg_isready -q; do sleep 2; done
}

backup_now() {
  wait_for_postgres
  log "base backup starting"
  wal-g backup-push "$PGDATA"
  log "base backup done; keeping the newest $RETAIN full backups"
  wal-g delete retain FULL "$RETAIN" --confirm
}

if [ "${1:-}" = "--once" ]; then
  backup_now
  exit 0
fi

# First start: take a base backup straight away if the bucket has none yet.
wait_for_postgres
if ! wal-g backup-list 2>/dev/null | grep -q base_; then
  log "no base backup found in $WALG_S3_PREFIX; taking the first one now"
  backup_now
fi

while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${HOUR}:${MINUTE}" +%s)
  [ "$next" -le "$now" ] && next=$(date -u -d "tomorrow ${HOUR}:${MINUTE}" +%s)
  log "next base backup at $(date -u -d "@$next" +%FT%TZ)"
  sleep $((next - now))
  backup_now || log "base backup FAILED (will retry next day; check R2 credentials and disk)"
done
