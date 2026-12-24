# shellcheck shell=bash
# Shared settings and helpers for the database server's scripts (T-063). Sourced, not run.
# shellcheck disable=SC2034 # variables are used by the sourcing scripts

SOMA_ETC=/etc/soma
SOMA_LIB=/usr/local/lib/soma
PG_ETC=/etc/postgresql/16/main

DB_HOSTNAME=db.soma.internal # only this server knows the name; /etc/hosts maps it to 127.0.0.1
CONTROL_DB=soma_control
PATIENT_DB=soma_patient
OWNER_ROLE=soma_owner
METRICS_ADDR=127.0.0.1:20241
API_DIR=/opt/soma-api
API_PORT=8787      # the tunnel sends the API's own address here
API_TRIAL_PORT=8799 # a new version is tried here before it takes over
NODE_DIST=https://nodejs.org/dist
# What the API must not even see. "-": skip a path that does not exist yet.
API_HIDDEN="-$SOMA_ETC -/etc/postgresql -/etc/ssl/private -/var/lib/postgresql -/var/lib/soma-backup -/var/log -/run/postgresql -/home -/root"

CF_API=https://api.cloudflare.com/client/v4
GCS_API=https://storage.googleapis.com
METADATA=http://169.254.169.254/computeMetadata/v1
TEST_CONTAINER=

# Only the container test (test/run.sh) creates this file: it points the scripts at stand-in
# servers. soma-check fails when it exists, so it can't go unnoticed on a real server.
if [ -f "$SOMA_ETC/test.env" ]; then
  # shellcheck source=/dev/null
  . "$SOMA_ETC/test.env"
fi

say() { printf '%s\n' "$*"; }
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}

# Runs SQL from stdin as the Postgres superuser, over the local socket. SQL never goes on the
# command line, where other processes could read it.
sql() { (cd / && runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -qtA -d "${1:-postgres}"); }

metadata() { curl -fsS --max-time 5 -H 'Metadata-Flavor: Google' "$METADATA/$1" 2>/dev/null; }

# Number of live tunnel connections (cloudflared's own readiness page).
tunnel_connections() {
  curl -sS --max-time 5 "http://$METRICS_ADDR/ready" 2>/dev/null | jq -r '.readyConnections // 0' 2>/dev/null || echo 0
}
