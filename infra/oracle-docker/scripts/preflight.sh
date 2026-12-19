#!/bin/bash
# Checks the server .env before a deploy: every required name is set, values look sane,
# and nothing is published to the internet. Prints names only, never values.
set -euo pipefail
cd "$(dirname "$0")/.."
env_file="${ENV_FILE:-.env}"
[ -f "$env_file" ] || { echo "preflight: $env_file not found (copy .env.example and fill it in)"; exit 1; }
perm=$(stat -c %a "$env_file")
[ "$perm" = 600 ] || echo "preflight: WARN: $env_file is mode $perm; run: chmod 600 $env_file"

required=(POSTGRES_PASSWORD APP_DB_PASSWORD AUTH_DB_PASSWORD REDIS_PASSWORD
  WALG_S3_PREFIX WALG_S3_ENDPOINT WALG_S3_ACCESS_KEY_ID WALG_S3_SECRET_ACCESS_KEY WALG_LIBSODIUM_KEY)
[ "${REQUIRE_TUNNEL:-1}" = 1 ] && required+=(CLOUDFLARE_TUNNEL_TOKEN COMPOSE_PROFILES)

fail=0
get() { grep -E "^$1=" "$env_file" | tail -n1 | cut -d= -f2-; }
for name in "${required[@]}"; do
  [ -n "$(get "$name")" ] || { echo "preflight: missing $name"; fail=1; }
done
for name in POSTGRES_PASSWORD APP_DB_PASSWORD AUTH_DB_PASSWORD REDIS_PASSWORD; do
  v=$(get "$name"); [[ -z "$v" || "$v" =~ ^[A-Za-z0-9]{32,}$ ]] || { echo "preflight: $name must be 32+ letters/digits (use: openssl rand -hex 32)"; fail=1; }
done
k=$(get WALG_LIBSODIUM_KEY); [[ -z "$k" || "$k" =~ ^[0-9a-f]{64}$ ]] || { echo "preflight: WALG_LIBSODIUM_KEY must be 64 hex chars (openssl rand -hex 32)"; fail=1; }
p=$(get WALG_S3_PREFIX); [[ -z "$p" || "$p" == s3://* ]] || { echo "preflight: WALG_S3_PREFIX must look like s3://<bucket>/<path>"; fail=1; }
if [ "${REQUIRE_TUNNEL:-1}" = 1 ]; then [[ "$(get COMPOSE_PROFILES)" == *tunnel* ]] || { echo "preflight: COMPOSE_PROFILES must include tunnel"; fail=1; }; fi
[ "$fail" = 0 ] || exit 1

docker compose --env-file "$env_file" config -q
python3 "$(dirname "$0")/check-compose.py" <(docker compose --env-file "$env_file" config --format json)
echo "preflight: OK"
