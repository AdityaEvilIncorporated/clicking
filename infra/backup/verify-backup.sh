#!/usr/bin/env bash
# Checks an encrypted backup without decrypting it (T-015, D-025):
#   - <file>.sha256 exists and matches;
#   - every recipient in the OpenPGP packets is the key in BACKUP_GPG_PUBLIC_KEY (primary or
#     subkey id), and there is at least one. Nothing else can decrypt it.
#
#   BACKUP_GPG_PUBLIC_KEY=… infra/backup/verify-backup.sh <file.dump.gpg>
set -euo pipefail

file="${1:?usage: verify-backup.sh <file.dump.gpg>}"
: "${BACKUP_GPG_PUBLIC_KEY:?BACKUP_GPG_PUBLIC_KEY is not set}"
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

[ -f "$file.sha256" ] || { echo "verify failed: $(basename "$file").sha256 missing" >&2; exit 1; }
[ "$(sha256_of "$file")" = "$(tr -d ' \n' < "$file.sha256")" ] \
  || { echo "verify failed: sha256 mismatch" >&2; exit 1; }

read -r _ ids < <(import_public_key "$work/gnupg" "$BACKUP_GPG_PUBLIC_KEY")
# --list-packets needs no secret key; it exits non-zero when it can't decrypt, so ignore status.
recipients=$(GNUPGHOME="$work/gnupg" gpg --batch --list-packets "$file" 2>/dev/null \
  | sed -nE 's/.*pubkey enc packet:.*keyid ([0-9A-F]+).*/\1/p' | sort -u || true)
[ -n "$recipients" ] || { echo "verify failed: no public-key recipient (not GPG public-key encrypted?)" >&2; exit 1; }
for r in $recipients; do
  case " $ids " in
    *" $r "*) ;;
    *) echo "verify failed: encrypted to $r, not to BACKUP_GPG_PUBLIC_KEY" >&2; exit 1 ;;
  esac
done
echo "verify ok: $(basename "$file") sha256 matches, recipient $recipients"
