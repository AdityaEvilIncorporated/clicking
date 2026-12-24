#!/usr/bin/env bash
# OWNER ONLY, on your own Mac/PC: decrypt a backup with your offline GPG private key and restore
# it into a local, throwaway Docker Postgres 16 for inspection or as a restore drill (T-015).
# To rebuild the real server, use infra/server/restore.sh instead.
# Nothing here uploads anything. See docs/BACKUPS.md.
#
#   infra/backup/owner-restore.sh ~/Downloads/clinic-os-patient-20270101T001700Z.dump.gpg
#
# Needs: Docker Desktop, gpg (brew install gnupg) with your backup private key imported.
# gpg asks for your key's passphrase itself (pinentry); this script never sees it.
# Result: database `clinic_os_restored` in container `clinic-os-restore`, port 127.0.0.1:5434.
# It holds real data once real backups exist: stop it with `docker rm -f clinic-os-restore`.
set -euo pipefail

file="${1:?usage: owner-restore.sh <file.dump.gpg>}"
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"
name=clinic-os-restore
port="${RESTORE_PORT:-5434}"

if [ -f "$file.sha256" ]; then
  [ "$(sha256_of "$file")" = "$(tr -d ' \n' < "$file.sha256")" ] \
    || { echo "sha256 mismatch: the file is damaged or not the uploaded one" >&2; exit 1; }
  echo "sha256 ok"
else
  echo "note: no $(basename "$file").sha256 next to the file, skipping the checksum"
fi

# Row counts of the same moment, stored with every backup since T-064.
rows=''
if [ -f "$file.rows" ]; then rows="$file.rows"; else echo "note: no $(basename "$file").rows next to the file, so the row counts are not compared"; fi

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Decrypt with your own keyring (prompts for the passphrase via pinentry).
gpg --decrypt --output "$work/db.dump" "$file"

# Random local-only superuser password for the scratch container (never printed).
pw=$(openssl rand -hex 16)
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -e POSTGRES_PASSWORD="$pw" -p "127.0.0.1:$port:5432" \
  --health-cmd 'pg_isready -U postgres' --health-interval 1s "$PG_CLIENT_IMAGE" >/dev/null
until [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ]; do sleep 1; done

PG_EXEC_CONTAINER="$name" RESTORE_DB=clinic_os_restored KEEP_RESTORED=1 \
  RESTORE_ADMIN_URL="postgres://postgres:$pw@127.0.0.1:5432/postgres" \
  "$here/pg-restore-check.sh" "$work/db.dump" ${rows:+"$rows"}

echo
echo "Restored into database clinic_os_restored (container $name)."
echo "Open a shell:   docker exec -it $name psql -U postgres -d clinic_os_restored"
echo "Remove it:      docker rm -f $name"
