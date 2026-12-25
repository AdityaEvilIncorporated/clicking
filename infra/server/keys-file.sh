#!/usr/bin/env bash
# Saves the two keys that a restore needs, CLINIC_DB_ENCRYPTION_KEY and BETTER_AUTH_SECRET, in one
# encrypted file on the owner's computer (T-139). Without them a backup is of little use:
#
#   infra/server/keys-file.sh [folder]      default: your home folder
#
# The server locks the file with your public backup key, so only your private key opens it, and the
# keys are never shown. Keep it where you keep the private key, on two devices. start-real.sh runs
# this too. restore.sh --keys <file> reads it.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
umask 077
file="${1:-$HOME}/soma-keys-$(date -u +%Y%m%dT%H%M%SZ).gpg"
gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap \
  --command='cd / && sudo soma-api-settings --keys-file' < /dev/null > "$file.new" || { rm -f "$file.new"; echo 'STOPPED: nothing was saved. The reason is above' >&2; exit 1; }
grep -q 'BEGIN PGP MESSAGE' "$file.new" || { rm -f "$file.new"; echo 'STOPPED: the server sent no encrypted file. Nothing was saved' >&2; exit 1; }
mv "$file.new" "$file"
echo "Saved: $file"
echo 'It is locked with your backup key. Copy it to the two places where you keep your private key.'
