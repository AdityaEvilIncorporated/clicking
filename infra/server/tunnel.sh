# shellcheck shell=bash
# The owner's way into the live database from their own computer (T-063). Sourced by migrate.sh and
# record-eval.sh, not run. The database takes no connection from outside, so this opens a private
# tunnel through Google's sign-in proxy and gives the migration role a password for at most 30
# minutes. Nobody types or sees that password. Both are closed again when the script ends, also
# after an error. Works with the old bash 3.2 that macOS ships.
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
port="${SOMA_LOCAL_PORT:-15432}"
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
remote() { gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap "$@"; }

close_database() {
  trap - EXIT
  exec 9>&- # ends the tunnel, see below
  rm -rf "$work"
  remote --command='sudo soma-migration-login close' < /dev/null ||
    echo 'WARNING: could not close the migration role. Its password stops working within 30 minutes.' >&2
}
# Sets CONTROL_OWNER_DATABASE_URL and PATIENT_OWNER_DATABASE_URL for the programs that follow, and
# $work, a folder that is deleted at the end.
open_database() {
  work=$(mktemp -d)
  trap close_database EXIT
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
}
