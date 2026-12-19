#!/bin/bash
# Local/CI check of the production stack, no cloud: render + static checks, bring the stack up
# with a throwaway S3 server, check health, network isolation and roles, take a WAL-G base
# backup, then run the restore drill. Throwaway secrets are generated per run and deleted.
#   infra/oracle-docker/scripts/ci-check.sh      (needs docker + compose v2, python3, openssl)
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
env_file="$tmp/ci.env"
rnd() { openssl rand -hex 32; }
cat >"$env_file" <<ENV
POSTGRES_PASSWORD=$(rnd)
APP_DB_PASSWORD=$(rnd)
AUTH_DB_PASSWORD=$(rnd)
REDIS_PASSWORD=$(rnd)
WALG_S3_PREFIX=s3://walg-ci/pg
WALG_S3_ENDPOINT=http://s3:8080
WALG_S3_ACCESS_KEY_ID=ci$(openssl rand -hex 8)
WALG_S3_SECRET_ACCESS_KEY=$(rnd)
WALG_LIBSODIUM_KEY=$(rnd)
CLOUDFLARE_TUNNEL_TOKEN=ci-placeholder-not-a-token
API_IMAGE_TAG=ci
ENV
chmod 600 "$env_file"
export COMPOSE_ARGS="--env-file $env_file -f docker-compose.yml -f docker-compose.ci.yml -p clinic-os-ci"
read -r -a args <<<"$COMPOSE_ARGS"
dc() { docker compose "${args[@]}" "$@"; }
step() { echo; echo "== $*"; }
cleanup() {
  if [ "${KEEP_STACK:-0}" = 1 ]; then
    echo "KEEP_STACK=1: stack left running. COMPOSE_ARGS=\"$COMPOSE_ARGS\" (delete $tmp when done)"
    return
  fi
  dc --profile drill down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

step "render: production file alone, with the tunnel profile (as on the server)"
COMPOSE_PROFILES=tunnel docker compose --env-file "$env_file" -f docker-compose.yml config -q
COMPOSE_PROFILES=tunnel docker compose --env-file "$env_file" -f docker-compose.yml config --format json >"$tmp/prod.json"
python3 scripts/check-compose.py "$tmp/prod.json"
step "render: CI override"
dc config --format json >"$tmp/ci.json"
python3 scripts/check-compose.py "$tmp/ci.json"
step "preflight script on a filled env"
ENV_FILE="$env_file" REQUIRE_TUNNEL=0 scripts/preflight.sh

step "build + up (waits for every healthcheck)"
build_flag=--build; [ "${SKIP_BUILD:-0}" = 1 ] && build_flag=--no-build
dc up -d "$build_flag" --wait --wait-timeout 300

step "health"
for svc in postgres pgbouncer redis api walg-backup s3; do
  state=$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q "$svc")")
  echo "$svc: $state"; [ "$state" = healthy ]
done
dc exec -T api node -e "fetch('http://127.0.0.1:8787/health').then(r=>r.json()).then(j=>{if(!j.ok)process.exit(1);console.log('api /health', JSON.stringify(j))})"

step "nothing published on the host"
for svc in postgres pgbouncer redis api; do
  [ -z "$(docker port "$(dc ps -q "$svc")")" ] || { echo "$svc publishes a port"; exit 1; }
done
echo "no published ports"

step "Postgres 16"
dc exec -T postgres sh -c 'psql -U postgres -d "$POSTGRES_DB" -Atc "select version()"' | grep 'PostgreSQL 16'

step "migrations (packages/db) as the superuser, then role logins"
scripts/migrate.sh
scripts/migrate.sh | grep -q 'migrations applied: none'
echo "second run applies nothing (idempotent)"
scripts/sync-roles.sh
dc exec -T postgres sh -c 'psql -U postgres -d "$POSTGRES_DB" -Atc "select string_agg(rolname || '"'"'='"'"'|| rolsuper || rolbypassrls, '"'"','"'"' order by rolname) from pg_roles where rolname in ('"'"'clinic_app'"'"','"'"'clinic_auth'"'"')"' | grep -x 'clinic_app=falsefalse,clinic_auth=falsefalse'
echo "clinic_app, clinic_auth: no superuser, no BYPASSRLS"

pgb() { dc exec -T -e Q="$2" pgbouncer sh -c "PGPASSWORD=\"\$$1\" psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 6432 -U $3 -d \"\$DB_NAME\" -Atc \"\$Q\""; }
step "app roles through PgBouncer (transaction mode); RLS applies"
pgb APP_DB_PASSWORD "begin; set local app.clinic_id = '00000000-0000-0000-0000-000000000000'; select current_setting('app.clinic_id'); commit;" clinic_app | grep -q 00000000-
echo "SET LOCAL inside a transaction works through PgBouncer"
[ "$(pgb APP_DB_PASSWORD 'select count(*) from patients' clinic_app)" = 0 ] && echo "clinic_app queries patients under RLS (0 rows without clinic context)"
pgb AUTH_DB_PASSWORD 'select 1' clinic_auth | grep -qx 1 && echo "clinic_auth logs in"
if pgb AUTH_DB_PASSWORD 'select count(*) from patients' clinic_auth >/dev/null 2>&1; then
  echo "clinic_auth could read patients"; exit 1
fi
echo "clinic_auth cannot read clinic data"
if dc exec -T pgbouncer sh -c 'PGPASSWORD=wrong psql -h 127.0.0.1 -p 6432 -U clinic_app -d "$DB_NAME" -Atc "select 1"' >/dev/null 2>&1; then
  echo "PgBouncer accepted a wrong password"; exit 1
fi
echo "wrong password rejected"

step "Redis needs its password"
dc exec -T redis redis-cli ping | grep -q PONG
dc exec -T -e REDISCLI_AUTH= redis redis-cli ping 2>&1 | grep -q NOAUTH
echo "auth on; unauthenticated client refused"

step "backend tier has no internet route"
if dc exec -T redis sh -c 'wget -q -T 3 -O /dev/null http://1.1.1.1/' >/dev/null 2>&1; then
  echo "redis reached the internet"; exit 1
fi
echo "redis: no egress"

step "first WAL-G base backup (taken by walg-backup on start)"
for _ in $(seq 1 120); do
  dc exec -T walg-backup wal-g backup-list 2>/dev/null | grep -q base_ && break
  sleep 2
done
dc exec -T walg-backup wal-g backup-list | tee /dev/stderr | grep -q base_
step "backups are encrypted at rest"
n=$(dc exec -T s3 sh -c 'find /data/walg-ci -type f | wc -l')
[ "$n" -gt 0 ] || { echo "bucket is empty"; exit 1; }
if dc exec -T s3 sh -c 'find /data/walg-ci -type f -path "*basebackups*" ! -name "*.json" | xargs cat' | grep -aq 'PG_VERSION'; then
  echo "plaintext found in the bucket"; exit 1
fi
echo "$n objects in the bucket; no plaintext in base backup archives"

step "restore drill"
scripts/restore-drill.sh

echo; echo "ci-check: PASS"
