#!/bin/bash
# DISASTER RECOVERY ONLY: rebuild the live database from the R2 backup on a NEW server
# (or after the data volume was lost). Refuses to run if the live data volume has data.
#   scripts/restore-to-live.sh            restores the latest state (all archived WAL)
#   RECOVERY_TARGET_TIME='2027-01-05 10:30:00+05:30' scripts/restore-to-live.sh   point in time
# Needs the SAME WALG_* values (incl. WALG_LIBSODIUM_KEY) in .env as the old server.
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -a extra <<<"${COMPOSE_ARGS:-}"
dc() { docker compose "${extra[@]}" "$@"; }

if [ "${CONFIRM:-}" != restore ]; then
  read -r -p "Type 'restore' to rebuild the live database from R2: " answer
  [ "$answer" = restore ] || { echo "aborted"; exit 1; }
fi

dc stop api pgbouncer walg-backup postgres >/dev/null 2>&1 || true
target="${RECOVERY_TARGET_TIME:-}"
dc run --rm --no-deps -T --entrypoint bash -e RECOVERY_TARGET_TIME="$target" postgres -euo pipefail -c '
  if [ -s "$PGDATA/PG_VERSION" ]; then
    echo "restore-to-live: $PGDATA already has a database. Refusing (this is for an empty volume)."; exit 1
  fi
  mkdir -p "$PGDATA"; chown postgres:postgres "$PGDATA"; chmod 0700 "$PGDATA"
  gosu postgres wal-g backup-fetch "$PGDATA" LATEST
  {
    echo "restore_command = '"'"'wal-g wal-fetch %f %p'"'"'"
    echo "recovery_target_timeline = '"'"'latest'"'"'"
    if [ -n "$RECOVERY_TARGET_TIME" ]; then
      echo "recovery_target_time = '"'"'$RECOVERY_TARGET_TIME'"'"'"
      echo "recovery_target_action = '"'"'promote'"'"'"
    fi
  } | gosu postgres tee -a "$PGDATA/postgresql.auto.conf" >/dev/null
  gosu postgres touch "$PGDATA/recovery.signal"
  echo "restore-to-live: base backup fetched; WAL replays when Postgres starts"
'
dc up -d --wait --wait-timeout 1800 postgres
until [ "$(dc exec -T postgres psql -U postgres -Atc 'select pg_is_in_recovery()')" = f ]; do sleep 2; done
# Recovery settings are only read during recovery; strip them so a later restart is clean.
dc exec -T postgres sh -c 'sed -i "/^restore_command\|^recovery_target/d" "$PGDATA/postgresql.auto.conf"'
scripts/sync-roles.sh   # passwords from this server's .env
dc up -d --wait --wait-timeout 300
echo "restore-to-live: done. Postgres promoted on a new timeline. Taking a fresh base backup:"
scripts/backup-now.sh
