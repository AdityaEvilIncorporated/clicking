#!/usr/bin/env bash
# Opens or closes the sign-in of the migration owner role (T-063). Runs on the server as root.
#   soma-migration-login open    new random password, valid for 30 minutes, written to stdout
#   soma-migration-login close   no password, no sign-in
#   soma-migration-login key     the API's CLINIC_DB_ENCRYPTION_KEY, or nothing when it has none yet
# migrate.sh on the owner's computer runs them. The role normally can't sign in at all, and it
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
  key)
    [ ! -t 1 ] || die 'this writes a key, so it does not run on a screen. Use migrate.sh'
    if [ -s "$SOMA_ETC/api-settings.json" ]; then setting CLINIC_DB_ENCRYPTION_KEY; fi
    ;;
  no-real-data) if holds_real_data; then die 'this server holds real data. Made-up clinics never go in'; fi ;;
  close) sql <<< "ALTER ROLE $OWNER_ROLE NOLOGIN PASSWORD NULL;" ;;
  *) die 'usage: soma-migration-login open|key|no-real-data|close' ;;
esac
