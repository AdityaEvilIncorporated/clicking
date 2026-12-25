#!/usr/bin/env bash
# Turns the server from made-up to real data, once (T-139). The OWNER runs it on their own computer,
# from a clone of this repo that stands on the released version the server runs:
#
#   infra/server/start-real.sh
#
# It shows what is on the server, backs it up, and asks for a typed sentence. Then every made-up
# clinic, person, medicine and login is gone, and all keys are new. docs/DEPLOY.md has the order.
#   --web, --admin, --public <address>   other addresses than the ones below
#   --made-up <clinic>                   a clinic made while testing, by its short name in brackets.
#                                        Everything of that clinic is deleted. Only for one that you
#                                        made yourself as a test: look at it in the admin first
# If it stops halfway, run it again. Once the data is real, it refuses for good.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
cd "$(dirname "$0")/../.."
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
web=https://app.soma.anatomlabs.in admin=https://admin.soma.anatomlabs.in public=https://soma.anatomlabs.in more=''
while [ $# -gt 0 ]; do
  # Nothing that passes here has a meaning in a shell.
  [[ "${2:-}" =~ ^[a-z0-9:/.-]+$ ]] || die "$1 needs a value: small letters, numbers and - . : / only"
  case "$1" in
    --web) web=$2 ;;
    --admin) admin=$2 ;;
    --public) public=$2 ;;
    --made-up) more="$more --made-up $2" ;;
    *) die "unknown option: $1" ;;
  esac
  shift 2
done
command -v gcloud >/dev/null || die 'the Google Cloud program "gcloud" is not installed. https://cloud.google.com/sdk/docs/install'
remote() { gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap "$@"; }

[ -z "$(git status --porcelain)" ] || die 'this clone has changes that are not committed'
tag=$(git tag --points-at HEAD --list 'v*' | tail -1)
[ -n "$tag" ] || die 'this clone does not stand on a released version. Run: git fetch --tags && git checkout v…'
running=$(remote --command='cat /opt/soma-api/current/release.json' < /dev/null | sed -nE 's/^.*"commit": *"([0-9a-f]{40})".*$/\1/p') || running=''
[ "$running" = "$(git rev-parse HEAD)" ] || die "the server does not run $tag. Run infra/server/migrate.sh and infra/server/deploy-api.sh first"

echo "1. The server $vm, which runs $tag"
# -t: a real terminal, for the typed sentence.
remote -- -t "sudo soma-start-real prepare --web $web --admin $admin --public $public$more" ||
  die 'the reason is above. If the command was not found, run start.sh --with-api first'
echo '2. New tables'
infra/server/migrate.sh || die 'the tables are not in. The API is off. Run this command again'
echo '3. Starting with real data'
remote --command='cd / && sudo soma-start-real finish' < /dev/null || die 'the reason is above. Then run this command again'
infra/server/keys-file.sh || echo 'WARNING: the keys file was not saved. Run infra/server/keys-file.sh before the first patient.' >&2
echo 'What the server says now:'
remote --command='sudo soma-check' < /dev/null || true
cat << EOF

This server now holds REAL data. Next, in this order (docs/DEPLOY.md):
  infra/server/first-admin.sh     your own admin login
  infra/server/proxy-key.sh       the sites' new key, for GitHub
  then the workflow "Deploy production" with $tag
EOF
