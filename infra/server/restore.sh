#!/usr/bin/env bash
# Puts a backup on a NEW, EMPTY server (T-064). The OWNER runs it on their own computer, after
# start.sh has set the server up. docs/BACKUPS.md, "The server is gone, what now", has every step.
#
#   infra/server/restore.sh <clinic-os-control-….dump.gpg> <clinic-os-patient-….dump.gpg>
#   infra/server/restore.sh --keys <soma-keys-….gpg> …      reads the key from the file keys-file.sh saved
#   infra/server/restore.sh --without-key …    when CLINIC_DB_ENCRYPTION_KEY is lost for good
#
# The files are decrypted here, with your private key. gpg asks for its passphrase itself. The
# decrypted copy goes straight to the server through Google's sign-in proxy and is never a file.
# A server that already holds clinics is refused. Until the last step nothing on it changes.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../backup/lib.sh
. "$here/../backup/lib.sh"
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
without_key='' keys=''
if [ "${1:-}" = --without-key ]; then without_key=yes; shift; fi
if [ "${1:-}" = --keys ]; then
  keys="${2:-}"
  [ -f "$keys" ] || die '--keys needs the file that keys-file.sh saved'
  shift 2
fi
[ $# = 2 ] || die 'usage: restore.sh <control backup> <patient backup>'
control="$1" patient="$2"
stamp_of() { basename "$1" | sed -nE "s/^clinic-os-$2-([0-9]{6})([0-9]{2})T([0-9]{2})([0-9]{2})[0-9]{2}Z\.dump\.gpg$/\1 \2 \3 \4/p"; }
from=$(stamp_of "$control" control)
[ -n "$from" ] || die "the first file must be a control backup, named clinic-os-control-….dump.gpg"
to=$(stamp_of "$patient" patient)
[ -n "$to" ] || die "the second file must be a patient backup, named clinic-os-patient-….dump.gpg"
# One run makes control first and patient within minutes. From different runs, clinics and patients
# may not fit. Midnight at the end of a month is the one case that is let through unchecked.
echo "$from $to" | awk '{ m = ($6 * 1440 + $7 * 60 + $8) - ($2 * 1440 + $3 * 60 + $4)
  exit !($1 == $5 ? m >= 0 && m <= 60 : $5 > $1 && $6 == 1 && $7 == 0 && $3 == 23) }' ||
  die 'the two files are not from the same backup run: the times in their names must be minutes apart'
from=$(echo "$from" | sed -E 's/^(....)(..) (..) (..) (..)$/\1-\2-\3 \4:\5/')
command -v gcloud >/dev/null || die 'the Google Cloud program "gcloud" is not installed. https://cloud.google.com/sdk/docs/install'
command -v gpg >/dev/null || die 'gpg is not installed. On a Mac: brew install gnupg'

if [ -n "$keys" ]; then
  CLINIC_DB_ENCRYPTION_KEY=$(gpg --quiet --decrypt "$keys" | sed -n 's/^CLINIC_DB_ENCRYPTION_KEY=//p') || die "$keys cannot be opened with the private keys on this computer"
elif [ -z "$without_key" ] && [ -z "${CLINIC_DB_ENCRYPTION_KEY:-}" ]; then
  echo 'Paste CLINIC_DB_ENCRYPTION_KEY, the one that was in use on the old server, then press Enter. Nothing will appear.'
  IFS= read -rs CLINIC_DB_ENCRYPTION_KEY < /dev/tty
  echo
fi

echo '1. Checking both files (gpg may ask for the passphrase of your private key)'
for file in "$control" "$patient"; do
  [ -f "$file" ] || die "no file at $file"
  [ -f "$file.sha256" ] || die "$(basename "$file").sha256 is missing. Download it into the same folder"
  [ "$(sha256_of "$file")" = "$(tr -d ' \n' < "$file.sha256")" ] || die "$(basename "$file") is damaged. Download it again"
  # To the end, before anything is sent: gpg notices a changed file only there.
  gpg --quiet --decrypt "$file" > /dev/null || die "$(basename "$file") cannot be opened with the private keys on this computer"
done

remote() { gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap --command="cd / && $1"; }
echo "2. Checking that the server $vm is empty"
remote 'sudo soma-restore-db start' < /dev/null || die 'nothing was changed. The reason is above. If the command was not found, run start.sh first'
work=$(mktemp -d)
finish() {
  rm -rf "$work"
  remote 'sudo soma-restore-db cancel' < /dev/null || echo 'WARNING: could not clean up on the server. Running this command again does it.' >&2
}
trap finish EXIT

for short in control patient; do
  if [ "$short" = control ]; then file="$control"; else file="$patient"; fi
  echo "3. Sending the $short backup"
  gpg --quiet --decrypt "$file" | remote "sudo soma-restore-db load $short" || die 'the backup was not restored. Nothing was changed'
  remote "sudo soma-restore-db rows $short" < /dev/null > "$work/$short.rows"
  tables=$(wc -l < "$work/$short.rows" | tr -d ' ')
  if [ ! -f "$file.rows" ]; then
    echo "   $tables tables. Not compared: $(basename "$file").rows is not in the folder"
  elif diff "$file.rows" "$work/$short.rows"; then
    echo "   ok: the same number of rows as in the backup, in all $tables tables"
  else
    die 'the number of rows differs from the backup (lines above). Nothing was changed'
  fi
done

if [ -z "$without_key" ]; then
  echo '4. Checking CLINIC_DB_ENCRYPTION_KEY'
  printf '%s' "$CLINIC_DB_ENCRYPTION_KEY" | remote 'sudo soma-restore-db key' || die 'nothing was changed. The reason is above'
else
  echo '4. Not checking CLINIC_DB_ENCRYPTION_KEY: stored prescriptions and files will not open'
fi

echo '5. Switching to the restored databases'
remote 'sudo soma-restore-db finish' < /dev/null || die 'the reason is above'
trap - EXIT
rm -rf "$work"
echo
echo "Restored: both databases as they were at $from UTC. Work saved after that is not in it."
echo 'What the server says now:'
remote 'sudo soma-check' < /dev/null || true
