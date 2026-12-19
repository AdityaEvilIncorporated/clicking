#!/bin/bash
# Apply packages/db migrations (T-005) to the live database as the postgres superuser, which is
# the migration owner. Runs Node in a throwaway container on the pg_egress network (it reaches
# Postgres and the npm registry), never through PgBouncer and never from the API image.
# The password is passed on stdin: not in argv, env or docker inspect.
#   scripts/migrate.sh          (deploy.sh runs it on every deploy; migrations are idempotent)
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -a extra <<<"${COMPOSE_ARGS:-}"
dc() { docker compose "${extra[@]}" "$@"; }
project=$(dc config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
repo=$(cd ../.. && pwd)
read -r -a run_args <<<"${MIGRATE_DOCKER_ARGS:-}"

{ dc exec -T postgres printenv POSTGRES_PASSWORD; dc exec -T postgres printenv POSTGRES_DB; } |
docker run --rm -i --network "${project}_pg_egress" --user "$(id -u):$(id -g)" \
  -e HOME=/tmp -e COREPACK_HOME=/tmp/corepack -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -e CI=1 \
  -v "$repo:/repo" -w /repo "${run_args[@]}" node:22.23.5-bookworm-slim sh -euc '
    read -r PW; read -r DB
    if [ ! -x packages/db/node_modules/.bin/tsx ]; then
      corepack pnpm install --frozen-lockfile --filter "@clinic-os/db..."
    fi
    cd packages/db
    DATABASE_URL="postgres://postgres:${PW}@postgres:5432/${DB}" ./node_modules/.bin/tsx src/cli.ts migrate'
