#!/usr/bin/env bash
# Restores an encrypted backup into a scratch database and checks it (T-015).
#
#   BACKUP_ENCRYPTION_KEY=… RESTORE_ADMIN_URL=postgres://…@127.0.0.1:5433/postgres \
#     infra/backup/pg-restore-check.sh <file.dump.gpg> [expected-counts.tsv]
#
# RESTORE_ADMIN_URL: a superuser on a throwaway, loopback-only Postgres 16 (CI container).
# Creates the roles the dump needs (NOLOGIN; roles are cluster objects, not in pg_dump), restores
# with owners kept (SECURITY DEFINER helpers must stay owned by clinic_security), then checks:
#   - schema_migrations has rows; every public table except it has RLS enabled and forced;
#   - per-table row counts (printed as "table<TAB>count", no data). If expected-counts.tsv is
#     given (from count-rows.sh on the source), the counts must match exactly.
set -euo pipefail

file="${1:?usage: pg-restore-check.sh <file.dump.gpg> [expected-counts.tsv]}"
expected="${2:-}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY is not set}"
: "${RESTORE_ADMIN_URL:?RESTORE_ADMIN_URL is not set}"
PG_CLIENT_IMAGE="${PG_CLIENT_IMAGE:-postgres:16.11-alpine}"
DB=clinic_os_restore_check

case "$RESTORE_ADMIN_URL" in
  *@127.0.0.1:*|*@localhost:*) ;;
  *) echo "refusing: RESTORE_ADMIN_URL must point at a loopback scratch server" >&2; exit 1 ;;
esac

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
here=$(cd "$(dirname "$0")" && pwd)

pg() { docker run --rm -i --network host -e RESTORE_ADMIN_URL -e TARGET_URL -v "$work:/work" "$PG_CLIENT_IMAGE" "$@"; }
admin_psql() { pg psql -v ON_ERROR_STOP=1 -qtA --dbname="$RESTORE_ADMIN_URL" "$@"; }

if [ -f "$file.sha256" ]; then
  [ "$(sha256sum "$file" | awk '{print $1}')" = "$(cat "$file.sha256")" ] \
    || { echo "restore check failed: sha256 mismatch" >&2; exit 1; }
fi
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt --output "$work/db.dump" "$file" 3<<<"$BACKUP_ENCRYPTION_KEY"

# Roles to pre-create: object owners from the archive's TOC (an entry with no owner ends in a
# space, e.g. extensions), plus every role the migrations create (policies and grants name them).
# Read from the repo so a new role (e.g. clinic_outbox, T-006) can't drift. A missing one fails
# the restore.
pg pg_restore --list /work/db.dump | awk -F'; ' '/^[0-9]+;/ && $2 !~ / $/ { n=split($2, f, " "); print f[n] }' > "$work/owners"
root="$here/../.."
grep -rhoE 'CREATE ROLE [a-z_][a-z0-9_]*' "$root/packages/db/migrations" "$root"/docks/*/migrations 2>/dev/null \
  | awk '{print $3}' >> "$work/owners" || true
grep -qx clinic_app "$work/owners" || { echo "restore check: no roles found in migrations" >&2; exit 1; }
sort -u "$work/owners" | grep -vE '^(postgres|-|pg_.*)$' > "$work/roles" || true

admin_psql -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB"
while read -r role; do
  [[ "$role" =~ ^[a-z_][a-z0-9_]*$ ]] || continue
  admin_psql -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$role') THEN CREATE ROLE $role NOLOGIN; END IF; END \$\$" < /dev/null
done < "$work/roles"

TARGET_URL=$(printf '%s' "$RESTORE_ADMIN_URL" | sed -E "s#/[^/?]*(\\?|$)#/$DB\\1#")
export TARGET_URL
# The archive recreates schema public itself (pg_dump --schema=public), so start without it.
# shellcheck disable=SC2016 # expanded inside the container
pg sh -c 'exec psql -v ON_ERROR_STOP=1 -qtA --dbname="$TARGET_URL" -c "DROP SCHEMA public"' < /dev/null
# shellcheck disable=SC2016 # expanded inside the container
pg sh -c 'exec pg_restore --exit-on-error --single-transaction --dbname="$TARGET_URL" /work/db.dump'

# shellcheck disable=SC2016
tq() { pg sh -c 'exec psql -v ON_ERROR_STOP=1 -qtA --dbname="$TARGET_URL" -c "$1"' -- "$1"; }

migrations=$(tq "SELECT count(*) FROM public.schema_migrations")
[ "$migrations" -ge 1 ] || { echo "restore check failed: no schema_migrations rows" >&2; exit 1; }
unforced=$(tq "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity)")
[ "$unforced" -eq 0 ] || { echo "restore check failed: $unforced tables lost forced RLS" >&2; exit 1; }

TARGET_URL="$TARGET_URL" PG_CLIENT_IMAGE="$PG_CLIENT_IMAGE" "$here/count-rows.sh" TARGET_URL > "$work/counts.tsv"
tables=$(wc -l < "$work/counts.tsv")
if [ -n "$expected" ]; then
  if ! diff -u "$expected" "$work/counts.tsv"; then
    echo "restore check failed: row counts differ from the source" >&2
    exit 1
  fi
  echo "row counts match the source for all $tables tables"
fi
admin_psql -c "DROP DATABASE $DB WITH (FORCE)"
echo "restore check ok: $migrations migrations, $tables tables, RLS forced on all"
