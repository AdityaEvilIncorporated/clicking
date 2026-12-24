#!/usr/bin/env bash
# Downloads the newest backup of one database, with its checksum and row counts (T-064).
#
#   infra/backup/fetch-newest.sh <control|patient> <folder>      prints the file's path
#
# Needs gcloud, signed in with an account that may read the bucket (the owner, or GitHub's daily
# check). BACKUP_GCS_BUCKET names another bucket. Works with the old bash 3.2 that macOS ships.
set -euo pipefail
db="${1:-}" folder="${2:-}"
case "$db" in control | patient) ;; *) echo 'usage: fetch-newest.sh <control|patient> <folder>' >&2; exit 2 ;; esac
[ -d "$folder" ] || { echo "no folder at $folder" >&2; exit 2; }
from="gs://${BACKUP_GCS_BUCKET:-soma-518619-backups}/backups/$db"
# The name holds the time, so the last name is the newest.
names=$(gcloud storage ls "$from/") || { echo "could not list $from/" >&2; exit 1; }
newest=$(printf '%s\n' "$names" | sed -nE "s#^.*/(clinic-os-$db-[0-9]{8}T[0-9]{6}Z\.dump\.gpg)\$#\1#p" | LC_ALL=C sort | tail -1)
[ -n "$newest" ] || { echo "no backup in $from/" >&2; exit 1; }
gcloud storage cp "$from/$newest" "$from/$newest.sha256" "$folder/" >&2
# Backups made before T-064 have no row counts.
if printf '%s\n' "$names" | grep -q "/$newest\.rows\$"; then gcloud storage cp "$from/$newest.rows" "$folder/" >&2; fi
printf '%s\n' "${folder%/}/$newest"
