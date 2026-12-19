#!/bin/bash
# Restore drill, inside the scratch `restore-drill` container (see scripts/restore-drill.sh).
# Fetches the latest encrypted base backup from R2, replays archived WAL to the end, promotes,
# and checks the restored database. It uses its own volume and never touches the live data.
# max_connections etc. stay at the defaults, which must be >= the live server's values
# (Postgres refuses to replay WAL otherwise; L-024).
# WAL archiving is forced OFF here so the scratch copy can never write into the backup bucket.
set -euo pipefail

if [ "$(id -u)" = 0 ]; then
  mkdir -p /var/lib/postgresql/drill
  chown -R postgres:postgres /var/lib/postgresql/drill
  exec gosu postgres "$0" "$@"
fi

: "${WALG_S3_PREFIX:?WALG_S3_PREFIX is not set}"
: "${WALG_LIBSODIUM_KEY:?WALG_LIBSODIUM_KEY is not set}"
DB="${POSTGRES_DB:-clinic_os}"
export PGDATA=/var/lib/postgresql/drill/pgdata
export PGHOST=/tmp PGPORT=5432 PGUSER=postgres

log() { echo "$(date -u +%FT%TZ) restore-drill: $*"; }
cleanup() {
  pg_ctl -D "$PGDATA" -m immediate stop >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5; do rm -rf "$PGDATA" 2>/dev/null && break; sleep 1; done
}
trap cleanup EXIT

rm -rf "$PGDATA"; mkdir "$PGDATA"; chmod 0700 "$PGDATA"

log "backups in the bucket:"
wal-g backup-list
log "fetching LATEST base backup"
wal-g backup-fetch "$PGDATA" LATEST
touch "$PGDATA/recovery.signal"

log "replaying archived WAL (this can take a while)"
pg_ctl -D "$PGDATA" -w -t 3600 -l /tmp/drill-postgres.log start -o "\
 -c listen_addresses='' -c unix_socket_directories=/tmp -c port=5432 \
 -c archive_mode=off -c archive_command='' \
 -c restore_command='wal-g wal-fetch %f %p' -c recovery_target_timeline=latest \
 -c shared_buffers=256MB" \
  || { log "FAIL: Postgres did not start"; tail -n 50 /tmp/drill-postgres.log; exit 1; }

for _ in $(seq 1 1800); do
  [ "$(psql -d postgres -Atc 'select pg_is_in_recovery()')" = f ] && break
  sleep 1
done
[ "$(psql -d postgres -Atc 'select pg_is_in_recovery()')" = f ] || { log "FAIL: still in recovery"; tail -n 50 /tmp/drill-postgres.log; exit 1; }
log "recovery finished and promoted"

[ "$(psql -d postgres -Atc "select count(*) from pg_database where datname = '$DB'")" = 1 ] \
  || { log "FAIL: database $DB missing"; exit 1; }
tables=$(psql -d "$DB" -Atc "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")
log "database $DB restored; $tables tables"
psql -d "$DB" -Atc 'select 1' >/dev/null

if [ -n "${DRILL_MARKER:-}" ]; then
  found=$(psql -d "$DB" -Atc "select count(*) from ops.restore_drill where token = '${DRILL_MARKER//[^0-9a-f]/}'")
  [ "$found" = 1 ] || { log "FAIL: marker row written after the base backup is missing (WAL replay incomplete)"; exit 1; }
  log "marker row found: WAL written after the base backup was replayed (point-in-time recovery works)"
fi

if [ -n "${DRILL_EXPECT_TABLES_MIN:-}" ] && [ "$tables" -lt "$DRILL_EXPECT_TABLES_MIN" ]; then
  log "FAIL: expected at least $DRILL_EXPECT_TABLES_MIN tables"; exit 1
fi

log "PASS"
