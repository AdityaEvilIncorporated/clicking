#!/usr/bin/env bash
# The server's part of a restore (T-064). restore.sh on the owner's computer runs these in order:
#   soma-restore-db start             refuses unless both databases hold no clinic
#   soma-restore-db load control      reads the decrypted backup from stdin into a new database
#   soma-restore-db load patient      (it never becomes a file)
#   soma-restore-db rows control      prints how many rows each table has
#   soma-restore-db key               reads CLINIC_DB_ENCRYPTION_KEY from stdin: does it fit?
#   soma-restore-db finish            both new databases take over, in one step
#   soma-restore-db cancel            removes the new databases
# Until "finish", the databases in use are not touched.
set -euo pipefail
{ set +x; } 2>/dev/null
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "$(id -u)" = 0 ] || die 'run this with sudo'
exec 8> /run/soma-restore.lock
flock -n 8 || die 'another restore is running'

exists() { [ "$(sql <<< "SELECT 1 FROM pg_database WHERE datname = '$1'")" = 1 ]; }
drop_new() { sql <<< "DROP DATABASE IF EXISTS ${CONTROL_DB}_new WITH (FORCE); DROP DATABASE IF EXISTS ${PATIENT_DB}_new WITH (FORCE);" 2>&1 | grep -v NOTICE || true; }
must_be_empty() {
  local db table
  for db in "$CONTROL_DB:clinics" "$PATIENT_DB:clinic_mirror" "$PATIENT_DB:patients"; do
    table=${db#*:} db=${db%%:*}
    exists "$db" || die "there is no database $db. Run start.sh first"
    if [ "$(sql "$db" <<< "SELECT to_regclass('public.$table') IS NOT NULL")" = t ] &&
      [ "$(sql "$db" <<< "SELECT EXISTS (SELECT 1 FROM public.$table)")" = t ]; then
      die 'the databases on this server already hold clinics. A backup is only put on a new, empty server. Nothing was changed'
    fi
  done
}
which_db() {
  case "$1" in control) db=$CONTROL_DB ;; patient) db=$PATIENT_DB ;; *) die 'control or patient?' ;; esac
  new="${db}_new"
}

case "${1:-}" in
  start)
    must_be_empty
    drop_new
    ;;
  load)
    which_db "${2:-}"
    [ ! -t 0 ] || die 'this reads a backup from restore.sh'
    drop="DROP DATABASE IF EXISTS $new WITH (FORCE);"
    sql <<< "SET client_min_messages = warning; $drop"
    sql <<< "CREATE DATABASE $new OWNER $OWNER_ROLE TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C.UTF-8'"
    grant_connect "$new" "$db" | sql
    # The backup brings the schema public itself.
    sql "$new" <<< 'DROP SCHEMA public'
    # Owners and rights come from the backup; setup.sh has made the roles. One transaction: a broken
    # connection leaves nothing half done. Errors could quote a row, so only their kind is shown.
    if ! (cd / && runuser -u postgres -- pg_restore --exit-on-error --single-transaction -d "$new") 2> >(sed -nE 's/^(pg_restore: error: [^:]*).*/\1/p' >&2); then
      sql <<< "$drop"
      die "the $2 backup could not be read in"
    fi
    # pg_dump leaves out what Postgres gives a fresh "public" by default. If a migration ever takes
    # this right away, container_test.py's comparison of both servers fails.
    sql "$new" <<< 'GRANT USAGE ON SCHEMA public TO PUBLIC'
    # Rights between roles are not in a backup: what migration 0001 gave the migration role.
    sql <<< "SET ROLE $OWNER_ROLE; GRANT clinic_security TO $OWNER_ROLE WITH SET TRUE;"
    # Nor are rights on the database itself: what patient migration 0024 gave clinic_security.
    if [ "$db" = "$PATIENT_DB" ]; then sql <<< "SET ROLE $OWNER_ROLE; GRANT TEMPORARY ON DATABASE $new TO clinic_security;"; fi
    # Raw audio is never in a backup, and every clinic table keeps its row security.
    [ "$(sql "$new" <<< "SELECT count(*) > 0 FROM public.schema_migrations")" = t ] || die "the $2 backup holds no migrations"
    open=$(sql "$new" <<< "SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      AND c.relkind = 'r' AND c.relname <> 'schema_migrations' AND NOT (c.relrowsecurity AND c.relforcerowsecurity)")
    [ "$open" = 0 ] || die "$open tables came back without row security"
    if [ "$db" = "$PATIENT_DB" ]; then
      [ "$(sql "$new" <<< 'SELECT count(*) FROM public.storage_transient')" = 0 ] || die 'the backup holds recordings'
    fi
    sql "$new" <<< 'ANALYZE'
    ;;
  rows)
    which_db "${2:-}"
    sql "$new" <<< "$ROWS_SQL"
    ;;
  key)
    which_db patient
    key_fits "$new" || die 'this CLINIC_DB_ENCRYPTION_KEY does not belong to this backup. With it, stored prescriptions and files could not be opened. Use the key that was in use when the backup was made'
    say 'ok: the key belongs to this backup'
    ;;
  finish)
    for short in control patient; do
      which_db "$short"
      exists "$new" || die "the $short backup is not loaded"
    done
    must_be_empty
    trap 'sql <<< "ALTER DATABASE $CONTROL_DB ALLOW_CONNECTIONS true; ALTER DATABASE $PATIENT_DB ALLOW_CONNECTIONS true;"; die "the change-over did not work. Nothing was changed"' ERR
    # The API may hold connections and open new ones at once, so the empty databases first close.
    sql << EOF
ALTER DATABASE $CONTROL_DB ALLOW_CONNECTIONS false;
ALTER DATABASE $PATIENT_DB ALLOW_CONNECTIONS false;
SELECT count(pg_terminate_backend(pid, 5000)) FROM pg_stat_activity WHERE datname LIKE 'soma\_%' \g /dev/null
BEGIN;
ALTER DATABASE $CONTROL_DB RENAME TO ${CONTROL_DB}_old;
ALTER DATABASE $PATIENT_DB RENAME TO ${PATIENT_DB}_old;
ALTER DATABASE ${CONTROL_DB}_new RENAME TO $CONTROL_DB;
ALTER DATABASE ${PATIENT_DB}_new RENAME TO $PATIENT_DB;
COMMIT;
EOF
    trap - ERR
    sql <<< "DROP DATABASE ${CONTROL_DB}_old; DROP DATABASE ${PATIENT_DB}_old;"
    systemctl try-restart soma-pool soma-api 2>/dev/null || true
    ;;
  cancel) drop_new ;;
  *) die 'usage: soma-restore-db start|load|rows|key|finish|cancel' ;;
esac
