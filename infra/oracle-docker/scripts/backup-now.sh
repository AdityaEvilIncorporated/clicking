#!/bin/bash
# Take a WAL-G base backup right now (for example before an upgrade), then list backups.
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -a extra <<<"${COMPOSE_ARGS:-}"
docker compose "${extra[@]}" exec -T walg-backup /usr/local/bin/backup-loop.sh --once
docker compose "${extra[@]}" exec -T walg-backup wal-g backup-list
