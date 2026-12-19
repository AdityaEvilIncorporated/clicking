#!/bin/bash
# Monthly restore drill (MASTER-PLAN §7.4). Run on the server from anywhere:
#   ~/clicking/infra/oracle-docker/scripts/restore-drill.sh
# 1. Writes a random marker row into ops.restore_drill on the live database (no patient data)
#    and forces a WAL switch, then waits until WAL-G has shipped that WAL to R2.
# 2. Restores the latest base backup + WAL from R2 into a scratch container with its own volume.
# 3. Passes only if the restored copy is promoted and contains the marker row.
# Exit code 0 = PASS. COMPOSE_ARGS lets CI add its override file.
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -a extra <<<"${COMPOSE_ARGS:-}"
compose() { docker compose "${extra[@]}" "$@"; }
psql_live() { compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U postgres -d "$POSTGRES_DB" -Atq "$@"' -- "$@"; }

token=$(head -c 8 /dev/urandom | od -An -tx1 | tr -d ' \n')
echo "restore-drill: writing marker $token"
psql_live -c "create schema if not exists ops;
  create table if not exists ops.restore_drill (token text primary key, at timestamptz not null default now());
  insert into ops.restore_drill (token) values ('$token');"
seg=$(psql_live -c "select pg_walfile_name(pg_switch_wal())")
echo "restore-drill: waiting for WAL $seg to reach the bucket"
for _ in $(seq 1 120); do
  last=$(psql_live -c "select coalesce(last_archived_wal, '') from pg_stat_archiver")
  if [ -n "$last" ] && [[ ! "$last" < "$seg" ]]; then break; fi
  sleep 1
done
last=$(psql_live -c "select coalesce(last_archived_wal, '') from pg_stat_archiver")
if [ -z "$last" ] || [[ "$last" < "$seg" ]]; then
  echo "restore-drill: FAIL: WAL archiving is behind (last archived: ${last:-none}). Check 'docker compose logs postgres'." >&2
  exit 1
fi

compose run --rm -e DRILL_MARKER="$token" restore-drill
docker volume rm -f "$(compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')_drilldata" >/dev/null 2>&1 || true
echo "restore-drill: PASS $(date -u +%FT%TZ)"
