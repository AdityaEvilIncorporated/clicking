#!/usr/bin/env bash
# Encrypted logical backup of the Clinic OS database (T-015, D-018).
#
#   BACKUP_DATABASE_URL=… BACKUP_ENCRYPTION_KEY=… infra/backup/pg-backup.sh <out.dump.gpg>
#
# - pg_dump (custom format) of the app schemas `public` and `app` plus their extensions, run in
#   the pinned Postgres client image (same major as the server, D-018: Postgres 16).
# - Encrypted with gpg symmetric AES-256; the passphrase goes in on a file descriptor, never argv.
# - Writes <out>.sha256 and checks the encrypted file decrypts to a readable archive.
# - BACKUP_DATABASE_URL needs a role that can read past RLS: every table has FORCE ROW LEVEL
#   SECURITY, so even the table owner gets 'query would be affected by row-level security policy'.
#   Use a dedicated read-only role with BYPASSRLS + pg_read_all_data (e.g. Supabase's documented
#   `backup_reader`), never clinic_app. HQ decision pending (T-015 report).
# Secrets come from the environment only. Prints sizes and table counts, never data.
set -euo pipefail

out="${1:?usage: pg-backup.sh <out.dump.gpg>}"
: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is not set}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY is not set}"
PG_CLIENT_IMAGE="${PG_CLIENT_IMAGE:-postgres:16.11-alpine}"

umask 077
trap 'rm -f "$out.tmp"' EXIT

pg() { docker run --rm -i --network host -e BACKUP_DATABASE_URL "$PG_CLIENT_IMAGE" "$@"; }

# shellcheck disable=SC2016 # expanded inside the container
pg sh -c 'exec pg_dump --format=custom --compress=6 \
    --schema=public --schema=app --extension=pg_trgm --extension=fuzzystrmatch \
    --dbname="$BACKUP_DATABASE_URL"' \
  | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
      --symmetric --cipher-algo AES256 --output "$out.tmp" 3<<<"$BACKUP_ENCRYPTION_KEY"

# The archive must decrypt and list (catches truncated dumps or a wrong key before upload).
entries=$(gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$out.tmp" 3<<<"$BACKUP_ENCRYPTION_KEY" \
  | pg pg_restore --list | grep -c ' TABLE DATA ' || true)
if [ "${entries:-0}" -lt 1 ]; then
  echo "backup check failed: no table data in the archive" >&2
  exit 1
fi

mv "$out.tmp" "$out"
sha256sum "$out" | awk '{print $1}' > "$out.sha256"
echo "backup ok: $(basename "$out") $(stat -c %s "$out") bytes, $entries tables with data"
