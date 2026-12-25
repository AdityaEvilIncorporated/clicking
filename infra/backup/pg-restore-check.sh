#!/usr/bin/env bash
# Restores a backup into a scratch database and checks it (T-015).
#
#   RESTORE_ADMIN_URL=postgres://…@127.0.0.1:5433/postgres \
#     infra/backup/pg-restore-check.sh <file.dump.gpg | file.dump> [expected-counts.tsv]
#
# A .gpg file is decrypted with whatever secret key the current GNUPGHOME holds: a throwaway key
# pair in CI, the owner's offline key in owner-restore.sh. Never the owner's key in CI (D-025).
# RESTORE_ADMIN_URL: a superuser on a throwaway, loopback-only Postgres 16. With
# PG_EXEC_CONTAINER set, client tools run inside that container (see lib.sh).
# Creates the roles the dump needs (NOLOGIN; roles are cluster objects, not in pg_dump), restores
# with owners kept (SECURITY DEFINER helpers must stay owned by clinic_security), then checks:
#   - schema_migrations has rows; every public table except it has RLS enabled and forced;
#   - tables in BACKUP_EXCLUDE_TABLE_DATA (raw audio, T-029) restored with no rows;
#   - per-table row counts (printed as "table<TAB>count", no data). If expected-counts.tsv is
#     given (from count-rows.sh on the source, or the .rows file next to a stored backup), the counts must match exactly.
# KEEP_RESTORED=1 leaves the restored database in place (owner-restore.sh).
set -euo pipefail

file="${1:?usage: pg-restore-check.sh <file.dump.gpg|file.dump> [expected-counts.tsv]}"
expected="${2:-}"
: "${RESTORE_ADMIN_URL:?RESTORE_ADMIN_URL is not set}"
DB="${RESTORE_DB:-clinic_os_restore_check}"
[[ "$DB" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "bad RESTORE_DB" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

case "$RESTORE_ADMIN_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "refusing: RESTORE_ADMIN_URL must point at a loopback scratch server" >&2; exit 1 ;;
esac

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export RESTORE_ADMIN_URL TARGET_URL=""

case "$file" in
  *.gpg) gpg --batch --quiet --decrypt --output "$work/db.dump" "$file" ;;
  *) cp "$file" "$work/db.dump" ;;
esac

# Make the dump visible to the client tools.
if [ -n "${PG_EXEC_CONTAINER:-}" ]; then
  docker cp "$work/db.dump" "$PG_EXEC_CONTAINER:/tmp/clinic-os-restore.dump" >/dev/null
  dump=/tmp/clinic-os-restore.dump
else
  PG_MOUNT="$work:/work"
  dump=/work/db.dump
fi
export PG_ENV="RESTORE_ADMIN_URL TARGET_URL"

admin_psql() { pg psql -v ON_ERROR_STOP=1 -qtA --dbname="$RESTORE_ADMIN_URL" "$@" < /dev/null; }
# shellcheck disable=SC2016 # expanded inside the container
tq() { pg sh -c 'exec psql -v ON_ERROR_STOP=1 -qtA --dbname="$TARGET_URL" -c "$1"' -- "$1" < /dev/null; }

# Roles to pre-create: object owners from the archive's TOC (an entry with no owner ends in a
# space, e.g. extensions), plus every role the migrations create (policies and grants name them).
# Read from the repo so a new role (e.g. clinic_outbox, T-006) can't drift. A missing one fails
# the restore.
pg pg_restore --list "$dump" < /dev/null | awk -F'; ' '/^[0-9]+;/ && $2 !~ / $/ { n=split($2, f, " "); print f[n] }' > "$work/owners"
root="$here/../.."
grep -rhoE 'CREATE ROLE [a-z_][a-z0-9_]*' "$root/packages/db/migrations" "$root"/docks/*/db/migrations 2>/dev/null \
  | awk '{print $3}' >> "$work/owners" || true
grep -qx clinic_app "$work/owners" || { echo "restore check: no roles found in migrations" >&2; exit 1; }
sort -u "$work/owners" | grep -vE '^(postgres|-|pg_.*)$' > "$work/roles" || true

admin_psql -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"
while read -r role; do
  [[ "$role" =~ ^[a-z_][a-z0-9_]*$ ]] || continue
  admin_psql -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$role') THEN CREATE ROLE $role NOLOGIN; END IF; END \$\$"
done < "$work/roles"

TARGET_URL=$(printf '%s' "$RESTORE_ADMIN_URL" | sed -E "s#/[^/?]*(\\?|$)#/$DB\\1#")
# The archive recreates schema public itself (pg_dump --schema=public), so start without it.
tq "DROP SCHEMA public"
# shellcheck disable=SC2016 # expanded inside the container
pg sh -c 'exec pg_restore --exit-on-error --single-transaction --dbname="$TARGET_URL" "$1"' -- "$dump" < /dev/null

migrations=$(tq "SELECT count(*) FROM public.schema_migrations")
[ "$migrations" -ge 1 ] || { echo "restore check failed: no schema_migrations rows" >&2; exit 1; }
unforced=$(tq "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity)")
[ "$unforced" -eq 0 ] || { echo "restore check failed: $unforced tables lost forced RLS" >&2; exit 1; }

# Raw audio never leaves the patient DB (T-029): excluded tables must restore with no rows.
for t in $BACKUP_EXCLUDE_TABLE_DATA; do
  [[ "$t" =~ ^[a-z_]+\.[a-z_]+$ ]] || { echo "bad BACKUP_EXCLUDE_TABLE_DATA entry" >&2; exit 1; }
  if [ "$(tq "SELECT to_regclass('$t') IS NOT NULL")" = t ]; then
    leaked=$(tq "SELECT count(*) FROM $t")
    [ "$leaked" -eq 0 ] || { echo "restore check failed: $t has $leaked rows in the backup" >&2; exit 1; }
  fi
done

PG_ENV=TARGET_URL "$here/count-rows.sh" TARGET_URL > "$work/counts.tsv"
tables=$(wc -l < "$work/counts.tsv" | tr -d ' ')
if [ -n "$expected" ]; then
  # Sorted the same way: the two lists may come from computers with different languages.
  if ! diff -u <(LC_ALL=C sort "$expected") <(LC_ALL=C sort "$work/counts.tsv"); then
    echo "restore check failed: row counts differ from the source" >&2
    exit 1
  fi
  echo "row counts match the source for all $tables tables"
fi
if [ -n "${PG_EXEC_CONTAINER:-}" ]; then
  docker exec "$PG_EXEC_CONTAINER" rm -f /tmp/clinic-os-restore.dump
fi
if [ "${KEEP_RESTORED:-0}" != 1 ]; then admin_psql -c "DROP DATABASE $DB WITH (FORCE)"; fi
echo "restore check ok: $migrations migrations, $tables tables, RLS forced on all"
