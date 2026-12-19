#!/bin/bash
# Deploy or update on the server (as the deploy user, from the repo clone):
#   ~/clicking/infra/oracle-docker/scripts/deploy.sh
# Pulls dev (or $DEPLOY_REF), checks .env, builds the images natively on arm64, syncs the
# app role passwords, applies migrations, then restarts only what changed. Idempotent: safe to run again.
set -euo pipefail
cd "$(dirname "$0")/.."
ref="${DEPLOY_REF:-dev}"
git -C ../.. fetch --quiet origin "$ref"
git -C ../.. checkout --quiet "$ref"
git -C ../.. pull --quiet --ff-only origin "$ref"
sha=$(git -C ../.. rev-parse --short HEAD)
echo "deploy: $ref at $sha"
scripts/preflight.sh
export API_IMAGE_TAG="$sha"
docker compose build
docker compose up -d --wait --wait-timeout 300 postgres pgbouncer redis
scripts/sync-roles.sh
scripts/migrate.sh
docker compose up -d --wait --wait-timeout 300 --remove-orphans
docker compose ps
docker image prune -f >/dev/null
echo "deploy: OK ($sha)"
