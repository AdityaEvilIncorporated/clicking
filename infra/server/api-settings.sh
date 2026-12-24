#!/usr/bin/env bash
# The API's settings on this server (T-118). Values are never shown.
#   sudo soma-api-settings                 lists the names, and asks for each one that is missing
#   sudo soma-api-settings NAME            asks for one value, hidden (or reads it from a pipe)
#   sudo soma-api-settings --remove NAME
#   sudo soma-api-settings --proxy-key     the sites' key, only into a pipe (proxy-key.sh)
#   sudo soma-api-settings --keys-file     the two keys that a restore needs, locked with the owner's
#                                          public backup key. Only the private key opens it.
# The names are those of .env.example. Changes take effect with: sudo systemctl restart soma-api
set -euo pipefail
{ set +x; } 2>/dev/null
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "$(id -u)" = 0 ] || die 'run this with sudo'
umask 077
file="$SOMA_ETC/api-settings.json"
# The API can't start or can't be used without these.
needed='API_PROXY_KEY CLINIC_DB_ENCRYPTION_KEY BETTER_AUTH_SECRET BETTER_AUTH_URL WEB_ORIGIN PUBLIC_ORIGIN APP_ENV AI_MODE'

good_name() {
  [[ "$1" =~ ^[A-Z][A-Z0-9_]{2,60}$ ]] || die "$1 is not a setting's name"
  # The API gets its database connections from the pool, and must never hold an owner's address.
  [[ ! "$1" =~ DATABASE_URL$ ]] || die "$1 does not belong on this server"
}
# Beside real patients nothing made-up may be switched on again (T-139). The API checks it as well.
fits_real_data() { # fits_real_data <name>: looks at $value
  case "$1" in
    APP_ENV) [ "$value" = production ] ;;
    AI_MODE) [ "$value" = vertex_mumbai ] ;;
    AUTH_OTP_PROVIDER) [ "$value" != test ] ;;
    GEMINI_DEV_SYNTHETIC_API_KEY) false ;;
  esac
}
save() { # save <jq arguments>: writes a complete new file, then swaps it in
  jq "$@" "$file" > "$file.new" && chmod 600 "$file.new" && mv "$file.new" "$file"
}
set_one() {
  good_name "$1"
  if [ -t 0 ]; then
    printf '%s: paste the value and press Enter. Nothing will appear.\n' "$1"
    IFS= read -rs value
  else
    value=$(cat)
  fi
  [ -n "$value" ] || die "no value for $1"
  if [ "$1" = CLINIC_DB_ENCRYPTION_KEY ]; then
    [ "$value" != 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=' ] || die 'that is the development key, which is public'
    [ "$(printf '%s' "$value" | base64 -d 2>/dev/null | wc -c)" = 32 ] || die 'that is not a 32-byte base64 key'
  fi
  if holds_real_data && ! fits_real_data "$1"; then die "this server holds real data: $1 can't have that value"; fi
  # Through a file descriptor: a command line can be read by other programs.
  save --arg n "$1" --rawfile v <(printf '%s' "$value") '.[$n] = $v'
  unset value
  say "ok: $1 is saved"
}

[ -s "$file" ] || echo '{}' > "$file"
case "${1:-}" in
  '')
    for name in $needed; do
      if jq -e --arg n "$name" 'has($n)' "$file" >/dev/null; then say "ok: $name is set"; else set_one "$name"; fi
    done
    jq -r --arg n " $needed " 'keys[] | select(. as $k | $n | contains(" \($k) ") | not) | "ok: \(.) is set"' "$file"
    ;;
  --proxy-key)
    [ ! -t 1 ] || die 'this writes a key, so it does not run on a screen. Use infra/server/proxy-key.sh'
    jq -ej .API_PROXY_KEY "$file"
    ;;
  --keys-file)
    [ -s "$SOMA_ETC/backup-public-key.asc" ] || die 'no backup key: run start.sh again with --backup-key'
    # shellcheck source=../backup/lib.sh
    . "$SOMA_LIB/lib.sh"
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    read -r fpr _ < <(import_public_key "$work/gnupg" "$(cat "$SOMA_ETC/backup-public-key.asc")")
    jq -er '"CLINIC_DB_ENCRYPTION_KEY=\(.CLINIC_DB_ENCRYPTION_KEY // error)\nBETTER_AUTH_SECRET=\(.BETTER_AUTH_SECRET // error)"' "$file" |
      GNUPGHOME="$work/gnupg" gpg --batch --quiet --armor --trust-model always --encrypt --recipient "$fpr"
    ;;
  --remove) good_name "${2:-}" && save --arg n "$2" 'del(.[$n])' && say "ok: $2 is removed" ;;
  *) set_one "$1" ;;
esac
