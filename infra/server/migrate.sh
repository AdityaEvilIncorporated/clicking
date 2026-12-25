#!/usr/bin/env bash
# Runs the database migrations on the server (T-063). The OWNER runs it on their own computer,
# from a clone of this repo where `pnpm install` has run:
#
#   infra/server/migrate.sh           create or update the tables
#   infra/server/migrate.sh --seed    also add the made-up test clinics and medicines (never with real data)
#   infra/server/migrate.sh --load-clinics   also add those and the load test's clinics
#
# GitHub has no route to this database, on purpose, so a deploy can't do this step.
# It opens a private tunnel through Google's sign-in proxy, gives the migration role a password
# for at most 30 minutes, and closes both again at the end, also after an error.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
port="${SOMA_LOCAL_PORT:-15432}"
cd "$(dirname "$0")/../.."
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
seed='' load=''
case "${1:-}" in '') ;; --seed) seed=yes ;; --load-clinics) seed=yes load=yes ;; *) die "unknown option: $1" ;; esac

remote() { gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap "$@"; }
if [ -n "$seed" ]; then
  remote --command='sudo soma-migration-login no-real-data' < /dev/null || die 'nothing was changed. The reason is above'
fi
# With the API on the server, the key is there already: nobody pastes it, and it can't be a wrong one.
# It goes straight into this program and is not shown.
server_key=$(remote --command='sudo soma-migration-login key' < /dev/null) || die 'could not ask the server. Nothing was changed. If the reason above is about its usage, run start.sh first'
if [ -n "$server_key" ]; then
  CLINIC_DB_ENCRYPTION_KEY=$server_key
elif [ -z "${CLINIC_DB_ENCRYPTION_KEY:-}" ]; then
  echo 'Paste CLINIC_DB_ENCRYPTION_KEY, the same value as in GitHub, then press Enter. Nothing will appear.'
  IFS= read -rs CLINIC_DB_ENCRYPTION_KEY < /dev/tty
  echo
fi
unset server_key
export CLINIC_DB_ENCRYPTION_KEY
# The tunnel makes the database look local, and for a local database the migration program would
# silently use the published development key. So the key is checked here.
[ "$CLINIC_DB_ENCRYPTION_KEY" != 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=' ] || die 'that is the development key, which is public'
[ "$(printf '%s' "$CLINIC_DB_ENCRYPTION_KEY" | openssl base64 -d -A 2>/dev/null | wc -c | tr -d ' ')" = 32 ] ||
  die 'that is not a 32-byte base64 key'

work=$(mktemp -d)
finish() {
  trap - EXIT
  exec 9>&- # ends the tunnel, see below
  rm -rf "$work"
  remote --command='sudo soma-migration-login close' < /dev/null ||
    echo 'WARNING: could not close the migration role. Its password stops working within 30 minutes.' >&2
}
trap finish EXIT
if (exec 3<> "/dev/tcp/127.0.0.1/$port") 2>/dev/null; then die "port $port is in use on this computer. Set SOMA_LOCAL_PORT to another number"; fi
echo 'Opening the private tunnel'
# The far end waits for input that never comes. When this script ends, however it ends, the input
# closes and the tunnel with it. (Killing gcloud would leave its ssh process running.)
mkfifo "$work/hold"
remote -- -o ExitOnForwardFailure=yes -L "127.0.0.1:$port:127.0.0.1:5432" 'cat > /dev/null' < "$work/hold" &
tunnel=$!
exec 9> "$work/hold"
tries=0
until (exec 3<> "/dev/tcp/127.0.0.1/$port") 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -gt 60 ] || ! kill -0 "$tunnel" 2>/dev/null; then die 'the tunnel did not open'; fi
  sleep 1
done
password=$(remote --command='sudo soma-migration-login open' < /dev/null | tail -1)
[ "${#password}" = 64 ] || die 'the server did not open the migration role'
export CONTROL_OWNER_DATABASE_URL="postgres://soma_owner:$password@127.0.0.1:$port/soma_control?sslmode=require"
export PATIENT_OWNER_DATABASE_URL="postgres://soma_owner:$password@127.0.0.1:$port/soma_patient?sslmode=require"
unset password
pnpm --filter @clinic-os/db run migrate
if [ -n "$seed" ]; then pnpm --filter @clinic-os/db run seed; fi
# Without medicines nothing can be prescribed. The sample is made up, and the import itself refuses
# to mix it with a list that was uploaded in the admin.
if [ -n "$seed" ] && ! pnpm --filter @clinic-os/drug-import run import > "$work/medicines" 2>&1; then
  grep -q 'a medicine list is live here' "$work/medicines" || { cat "$work/medicines" >&2; die 'the made-up medicines did not go in. The rest did'; }
  echo 'Medicines: a list from the admin is live here, so the made-up sample was left out'
elif [ -n "$seed" ]; then
  echo 'Medicines: the made-up sample is in'
fi
if [ -n "$load" ]; then pnpm exec tsx infra/server/load/data.ts; fi
echo 'Done. Closing the tunnel and the migration role'
