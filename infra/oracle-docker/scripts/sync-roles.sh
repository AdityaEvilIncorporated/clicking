#!/bin/bash
# Set clinic_app / clinic_auth logins + passwords from .env (after a password change or a restore).
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -a extra <<<"${COMPOSE_ARGS:-}"
docker compose "${extra[@]}" exec -T postgres /usr/local/bin/sync-roles.sh
