#!/usr/bin/env bash
# The one command that sets up Soma's database server (T-063). The OWNER runs it on their own
# computer (Mac, Linux or Google Cloud Shell), from a clone of this repo:
#
#   infra/server/start.sh --backup-key ~/path/to/backup-public-key.asc
#
# It checks Google's side, blocks project-wide SSH keys on the server, copies the scripts there
# and starts setup.sh, which asks for the secrets at hidden prompts. Safe to run again.
# Extra options go to setup.sh: --new-tunnel-token, --rotate-passwords, --no-cloudflare, --with-api.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
here=$(cd "$(dirname "$0")" && pwd)
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
key='' pass_on=''
while [ $# -gt 0 ]; do
  case "$1" in
    --backup-key) key="${2:-}"; shift 2 || die '--backup-key needs a file' ;;
    --new-tunnel-token | --rotate-passwords | --no-cloudflare | --with-api) pass_on="$pass_on $1"; shift ;;
    *) die "unknown option: $1" ;;
  esac
done
if [ -n "$key" ]; then
  [ -f "$key" ] || die "no file at $key"
  if grep -q 'PRIVATE KEY' "$key"; then die 'that file holds a PRIVATE key. It must never leave your computer. Export the public key instead (README.md)'; fi
  grep -q 'BEGIN PGP PUBLIC KEY BLOCK' "$key" || die 'that file is not a GPG public key in text form'
fi

command -v gcloud >/dev/null || die 'the Google Cloud program "gcloud" is not installed. https://cloud.google.com/sdk/docs/install'
gc() { gcloud --project "$project" --quiet "$@"; }
[ -n "$(gcloud auth list --filter=status:ACTIVE --format='value(account)' 2>/dev/null)" ] || die 'not signed in to Google. Run: gcloud auth login'

echo "1. Checking the server $vm"
[ "$(gc services list --enabled --filter=config.name=iap.googleapis.com --format='value(config.name)')" = iap.googleapis.com ] ||
  die "Google's sign-in proxy is off. Open https://console.cloud.google.com/apis/library/iap.googleapis.com?project=$project, click Enable, wait a minute and run this again"
status=$(gc compute instances describe "$vm" --zone "$zone" --format='value(status)') || die "cannot see the server $vm in $project"
[ "$status" = RUNNING ] || die "the server is $status, not RUNNING"

echo '2. Blocking project-wide SSH keys on it'
gc compute instances add-metadata "$vm" --zone "$zone" --metadata=block-project-ssh-keys=true >/dev/null
gc compute instances describe "$vm" --zone "$zone" --flatten='metadata.items[]' \
  --format='csv[no-heading](metadata.items.key,metadata.items.value)' | grep -qi '^block-project-ssh-keys,true$' ||
  die 'Google did not keep the setting block-project-ssh-keys=true'

echo '3. Copying the setup scripts (the first sign-in can take a minute and may ask for a new SSH key passphrase)'
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/soma-setup"
for f in setup common check cloudflare backup restore-db start-real-db migration-login api api-release api-settings api-watch; do cp "$here/$f.sh" "$work/soma-setup/"; done
cp "$here/../backup/lib.sh" "$here/../backup/verify-backup.sh" "$work/soma-setup/"
[ -z "$key" ] || cp "$key" "$work/soma-setup/backup-public-key.asc"
COPYFILE_DISABLE=1 tar -C "$work" -czf "$work/setup.tgz" soma-setup
gc compute ssh "$vm" --zone "$zone" --tunnel-through-iap \
  --command='rm -rf ~/soma-setup && tar -xzf - -C ~' < "$work/setup.tgz" ||
  die 'could not sign in to the server. If you just clicked Enable for IAP, wait two minutes and try again'

echo '4. Starting the setup on the server'
# -t: a real terminal, so that the hidden prompts work.
gc compute ssh "$vm" --zone "$zone" --tunnel-through-iap -- -t "sudo bash ~/soma-setup/setup.sh$pass_on"
