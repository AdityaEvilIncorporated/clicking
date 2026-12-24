#!/usr/bin/env bash
# Opens or closes the sign-in of the migration owner role (T-063). Runs on the server as root.
#   soma-migration-login open    new random password, valid for 30 minutes, written to stdout
#   soma-migration-login close   no password, no sign-in
# migrate.sh on the owner's computer runs both. The role normally can't sign in at all, and it
# never gets a Hyperdrive configuration.
set -euo pipefail
{ set +x; } 2>/dev/null
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "$(id -u)" = 0 ] || die 'run this with sudo'
case "${1:-}" in
  open)
    [ ! -t 1 ] || die 'this writes a password, so it does not run on a screen. Use migrate.sh'
    password=$(openssl rand -hex 32)
    sql <<< "SET log_min_error_statement = panic; ALTER ROLE $OWNER_ROLE LOGIN PASSWORD '$password' VALID UNTIL '$(date -u -d '+30 minutes' '+%F %T+00')';"
    printf '%s\n' "$password"
    ;;
  close) sql <<< "ALTER ROLE $OWNER_ROLE NOLOGIN PASSWORD NULL;" ;;
  *) die 'usage: soma-migration-login open|close' ;;
esac
