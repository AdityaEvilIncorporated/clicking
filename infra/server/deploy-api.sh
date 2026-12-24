#!/usr/bin/env bash
# Puts the API's current version on our server (T-118). The OWNER runs it on their own computer,
# from a clone of this repo where `pnpm install` has run:
#
#   infra/server/deploy-api.sh              build, send, check, switch
#   infra/server/deploy-api.sh --rollback   back to the version before
#
# If the version changes tables, run migrate.sh first: the server refuses it otherwise.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
cd "$(dirname "$0")/../.."
remote() { gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap --command="$1"; }
case "${1:-}" in
  '') ;;
  --rollback) remote 'sudo soma-api-release rollback' < /dev/null; exit ;;
  *) echo "unknown option: $1" >&2; exit 2 ;;
esac
if [ -n "$(git status --porcelain)" ]; then
  echo 'STOPPED: this clone has changes that are not committed' >&2
  exit 1
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo 'Building'
node infra/server/build-api.mjs "$work/api.tgz"
echo 'Sending and checking'
remote 'umask 077; f=$(mktemp); cat > "$f"; sudo soma-api-release install "$f"; r=$?; rm -f "$f"; exit $r' < "$work/api.tgz"
