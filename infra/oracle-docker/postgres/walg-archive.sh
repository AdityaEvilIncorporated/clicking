#!/bin/sh
# archive_command for Postgres: ship one WAL segment to R2 with WAL-G.
# Fails (non-zero) when backups aren't configured, so Postgres keeps the WAL and retries:
# a missing backup target must never look like a successful archive.
set -eu
if [ -z "${WALG_S3_PREFIX:-}" ]; then
  echo "walg-archive: WALG_S3_PREFIX is not set; WAL kept locally" >&2
  exit 1
fi
exec wal-g wal-push "$1"
