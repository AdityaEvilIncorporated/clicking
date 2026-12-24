#!/usr/bin/env bash
# Encrypted logical backup of one Clinic OS database (T-015, D-025, D-030).
#
#   BACKUP_DATABASE_URL=… BACKUP_GPG_PUBLIC_KEY="$(cat owner.pub.asc)" \
#     infra/backup/pg-backup.sh <out.dump.gpg>
#
# - pg_dump (custom format) of the app schemas `public` and `app` plus their extensions, run in
#   the pinned Postgres 16 client image. Rows of BACKUP_EXCLUDE_TABLE_DATA (lib.sh: the raw-audio
#   table storage_transient, T-029) are left out; their schema is kept.
# - Encrypted to the owner's PUBLIC key only (imported into a throwaway GNUPGHOME). The private
#   key stays offline with the owner; CI never holds a private key or passphrase (D-025).
# - The plaintext stream is tee'd into `pg_restore --list` (it must contain table data), and the
#   output is checked with verify-backup.sh (recipient = that key, sha256 sidecar).
# - D-030: Backup role exception to D-014. pg_dump under FORCE RLS needs BYPASSRLS. A dedicated
#   LOGIN role backup_reader (pg_read_all_data, BYPASSRLS, no writes, NOSUPERUSER, no other
#   memberships) is used only for backups. On the server, setup.sh makes it without a password.
#   Create it elsewhere with infra/backup/create-backup-role.sql.
# - Since T-064 only CI's round trip runs this script. The server's own infra/server/backup.sh
#   makes the same file without Docker.
# Secrets come from the environment only. Prints sizes and counts, never data.
set -euo pipefail

out="${1:?usage: pg-backup.sh <out.dump.gpg>}"
: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is not set}"
: "${BACKUP_GPG_PUBLIC_KEY:?BACKUP_GPG_PUBLIC_KEY is not set}"
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work" "$out.tmp"' EXIT

read -r fpr _ < <(import_public_key "$work/gnupg" "$BACKUP_GPG_PUBLIC_KEY")

mkfifo "$work/plain"
pg pg_restore --list < "$work/plain" > "$work/list" &
lister=$!

excludes=()
for t in $BACKUP_EXCLUDE_TABLE_DATA; do excludes+=("--exclude-table-data=$t"); done
# shellcheck disable=SC2016 # expanded inside the container
PG_ENV=BACKUP_DATABASE_URL pg sh -c 'exec pg_dump --format=custom --compress=6 \
    --schema=public --schema=app --extension=plpgsql --extension=pg_trgm --extension=fuzzystrmatch \
    --extension=pgcrypto "$@" \
    --dbname="$BACKUP_DATABASE_URL"' -- "${excludes[@]}" \
  | tee "$work/plain" \
  | GNUPGHOME="$work/gnupg" gpg --batch --yes --quiet --trust-model always \
      --encrypt --recipient "$fpr" --output "$out.tmp"
wait "$lister"

entries=$(grep -c ' TABLE DATA ' "$work/list" || true)
if [ "${entries:-0}" -lt 1 ]; then
  echo "backup check failed: no table data in the archive" >&2
  exit 1
fi

mv "$out.tmp" "$out"
sha256_of "$out" > "$out.sha256"
"$here/verify-backup.sh" "$out"
echo "backup ok: $(basename "$out") $(wc -c < "$out" | tr -d ' ') bytes, $entries tables with data"
