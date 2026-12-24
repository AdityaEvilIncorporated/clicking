#!/usr/bin/env bash
# Copies the key that the live sites show the API to the clipboard, without showing it (T-139):
#
#   infra/server/proxy-key.sh
#
# Paste it on GitHub as the secret PROD_API_PROXY_KEY. The clipboard is emptied after that.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
command -v pbcopy >/dev/null || { echo 'STOPPED: this needs a Mac (pbcopy)' >&2; exit 1; }
gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap \
  --command='cd / && sudo soma-api-settings --proxy-key' < /dev/null | pbcopy ||
  { pbcopy < /dev/null; echo 'STOPPED: the key was not copied. The reason is above' >&2; exit 1; }
trap 'pbcopy < /dev/null' EXIT
echo 'The key is on your clipboard. On GitHub: Settings > Secrets and variables > Actions >'
echo 'Secrets > PROD_API_PROXY_KEY. Paste it and save. Then press Enter here.'
IFS= read -r _ < /dev/tty
echo 'The clipboard is empty again.'
