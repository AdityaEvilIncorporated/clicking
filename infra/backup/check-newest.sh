#!/usr/bin/env bash
# The daily check of the stored backups (T-064), run by .github/workflows/backup-check.yml.
# For each database: the newest backup is at most 13 hours old (two runs), undamaged, and locked
# with the owner's key only. It cannot be opened here: the private key is with the owner alone.
#
#   BACKUP_GPG_PUBLIC_KEY=… infra/backup/check-newest.sh
set -euo pipefail
: "${BACKUP_GPG_PUBLIC_KEY:?BACKUP_GPG_PUBLIC_KEY is not set}"
max="${MAX_BACKUP_AGE_HOURS:-13}"
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
bad=0
problem() { echo "::error title=Backup problem::$1. What to do: docs/BACKUPS.md"; bad=1; }
for db in control patient; do
  file=$("$here/fetch-newest.sh" "$db" "$work") || { problem "$db: no backup could be read"; continue; }
  t=$(basename "$file" | sed -E 's/.*-(....)(..)(..)T(..)(..)(..)Z.*/\1-\2-\3 \4:\5:\6/')
  minutes=$((($(date -u +%s) - $(date -u -d "$t" +%s)) / 60))
  echo "$db: the newest backup is from $t UTC, $((minutes / 60)) hours old"
  if [ "$minutes" -gt $((max * 60)) ]; then problem "$db: the newest backup is $((minutes / 60)) hours old, more than $max"; fi
  if [ "$minutes" -lt -10 ]; then problem "$db: the newest backup claims to be from the future"; fi
  "$here/verify-backup.sh" "$file" || problem "$db: the newest backup is damaged or not locked with the owner's key"
done
exit "$bad"
