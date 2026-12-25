#!/usr/bin/env bash
# Encrypted backup of both databases into the backups bucket (T-063, D-025, D-030).
# Runs on the server as the system user soma-backup, from soma-backup.timer. By hand:
#   sudo systemctl start soma-backup && soma-check
#
# The dump has the same content, name and checks as infra/backup/pg-backup.sh, which needs Docker;
# this server is too small for that. Rows of the raw-audio table are left out (T-029).
# Unencrypted data only ever passes through a pipe, never a file. The server's Google account can
# add files to the bucket and nothing else, so it cannot read, change or delete older backups.
set -euo pipefail
{ set +x; } 2>/dev/null
umask 077
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
# shellcheck source=common.sh
. "$here/common.sh"
# shellcheck source=../backup/lib.sh
. "$here/lib.sh"

bucket="${BACKUP_GCS_BUCKET:-soma-518619-backups}"
state="${STATE_DIRECTORY:-/var/lib/soma-backup}"
[ -s "$SOMA_ETC/backup-public-key.asc" ] || die 'no backup key: run start.sh again with --backup-key'
BACKUP_GPG_PUBLIC_KEY=$(cat "$SOMA_ETC/backup-public-key.asc")
export BACKUP_GPG_PUBLIC_KEY
export PGHOST=/var/run/postgresql PGUSER=backup_reader

work=$(mktemp -d "$state/run.XXXXXX")
trap 'rm -rf "$work"' EXIT
read -r fpr _ < <(import_public_key "$work/gnupg" "$BACKUP_GPG_PUBLIC_KEY")
excludes=()
for t in $BACKUP_EXCLUDE_TABLE_DATA; do excludes+=("--exclude-table-data=$t"); done

upload() { # upload <file> <object name>
  local token reply
  token=$(metadata instance/service-accounts/default/token | jq -er .access_token) || die 'the server has no Google access token'
  # ifGenerationMatch=0: add a new file, never replace one.
  reply=$(curl -sS --max-time 1800 -X POST -H @<(printf 'Authorization: Bearer %s\n' "$token") \
    -H 'Content-Type: application/octet-stream' -T "$1" \
    "$GCS_API/upload/storage/v1/b/$bucket/o?uploadType=media&ifGenerationMatch=0&name=$(jq -rn --arg n "$2" '$n | @uri')") ||
    die 'Google Storage did not answer'
  [ "$(jq -r '.md5Hash // empty' <<< "$reply" 2>/dev/null)" = "$(openssl md5 -binary "$1" | base64)" ] ||
    die "upload refused or damaged: $(jq -r '.error.message // "unreadable answer"' <<< "$reply" 2>/dev/null)"
}

for db in "$CONTROL_DB" "$PATIENT_DB"; do
  short=${db#soma_}
  if [ "$(psql -X -qtA -d "$db" -c "SELECT to_regclass('public.schema_migrations') IS NOT NULL")" != t ]; then
    say "$short: no tables yet, nothing to back up"
    continue
  fi
  file="$work/clinic-os-$short-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
  # One moment for both the dump and the row counts: this session holds it until the dump is done.
  coproc COUNT { psql -X -v ON_ERROR_STOP=1 -qtA -d "$db"; }
  counter=$COUNT_PID
  echo 'SET idle_in_transaction_session_timeout = 0; BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT pg_export_snapshot();' >&"${COUNT[1]}"
  IFS= read -r -t 60 moment <&"${COUNT[0]}" || die "$short: the database did not answer"
  mkfifo "$work/plain"
  pg_restore --list < "$work/plain" > "$work/list" &
  lister=$!
  pg_dump --format=custom --compress=6 --schema=public --schema=app --extension=plpgsql \
    --extension=pg_trgm --extension=fuzzystrmatch --extension=pgcrypto "${excludes[@]}" --snapshot="$moment" -d "$db" |
    tee "$work/plain" |
    GNUPGHOME="$work/gnupg" gpg --batch --yes --quiet --trust-model always --encrypt --recipient "$fpr" --output "$file"
  wait "$lister"
  rm -f "$work/plain"
  entries=$(grep -c ' TABLE DATA ' "$work/list" || true)
  [ "${entries:-0}" -gt 0 ] || die "$short: the backup holds no tables"
  for t in $BACKUP_EXCLUDE_TABLE_DATA; do
    if grep -q " TABLE DATA ${t/./ } " "$work/list"; then die "$short: the backup holds rows of $t, which must never be backed up"; fi
  done
  printf '\\o %s\n%s\n' "$file.rows" "$ROWS_SQL" >&"${COUNT[1]}"
  # shellcheck disable=SC1083,SC2093 # closes that session's input, so that it ends
  exec {COUNT[1]}>&-
  wait "$counter" || die "$short: could not count the rows"
  [ -s "$file.rows" ] || die "$short: could not count the rows"
  sha256_of "$file" > "$file.sha256"
  "$here/verify-backup.sh" "$file"
  upload "$file" "backups/$short/$(basename "$file")"
  upload "$file.sha256" "backups/$short/$(basename "$file").sha256"
  # Numbers of rows only: a restore compares itself with them.
  upload "$file.rows" "backups/$short/$(basename "$file").rows"
  say "$short: uploaded $(stat -c %s "$file") bytes, $entries tables with data"
  rm -f "$file" "$file.sha256" "$file.rows"
  mv "$work/list" "$state/contents-$short" # names of tables only, for soma-check
  touch "$state/last-$short"
done
