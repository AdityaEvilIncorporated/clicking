#!/usr/bin/env bash
# Live backup round trip with a THROWAWAY key pair generated here (T-015, D-025):
# dump SOURCE_URL with pg-backup.sh (public key only), verify, decrypt with the throwaway
# private key, restore into the scratch server and run the restore checks. Also proves a
# different key can neither decrypt nor pass verification. The owner's key is never involved.
#
#   SOURCE_URL=<backup_reader URL> RESTORE_ADMIN_URL=<loopback scratch superuser URL> \
#     [COUNT_URL=<URL to count source rows; exact match required>] infra/backup/ci-roundtrip.sh
set -euo pipefail
: "${SOURCE_URL:?SOURCE_URL is not set}"
: "${RESTORE_ADMIN_URL:?RESTORE_ADMIN_URL is not set}"
here=$(cd "$(dirname "$0")" && pwd)

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gen() {
  mkdir -p "$1" && chmod 700 "$1"
  GNUPGHOME="$1" gpg --batch --quiet --passphrase '' \
    --quick-gen-key "Clinic OS CI throwaway <ci@example.invalid>" future-default default 1d 2>/dev/null
  GNUPGHOME="$1" gpg --batch --armor --export
}
ci_pub=$(gen "$work/ci")
other_pub=$(gen "$work/other")

BACKUP_DATABASE_URL="$SOURCE_URL" BACKUP_GPG_PUBLIC_KEY="$ci_pub" "$here/pg-backup.sh" "$work/rt.dump.gpg"
expected=""
if [ -n "${COUNT_URL:-}" ]; then
  "$here/count-rows.sh" COUNT_URL > "$work/src-counts.tsv"
  expected="$work/src-counts.tsv"
fi
GNUPGHOME="$work/ci" "$here/pg-restore-check.sh" "$work/rt.dump.gpg" ${expected:+"$expected"}

# Negative checks: another key can't decrypt, and verification against it fails.
if GNUPGHOME="$work/other" "$here/pg-restore-check.sh" "$work/rt.dump.gpg" > /dev/null 2>&1; then
  echo "round trip failed: a different key decrypted the backup" >&2; exit 1
fi
if BACKUP_GPG_PUBLIC_KEY="$other_pub" "$here/verify-backup.sh" "$work/rt.dump.gpg" > /dev/null 2>&1; then
  echo "round trip failed: verification passed for the wrong recipient" >&2; exit 1
fi
echo "round trip ok (wrong key rejected, wrong recipient rejected)"
