# shellcheck shell=bash
# Shared settings and helpers for the database server's scripts (T-063). Sourced, not run.
# shellcheck disable=SC2034 # variables are used by the sourcing scripts

SOMA_ETC=/etc/soma
SOMA_LIB=/usr/local/lib/soma
# The API can't start or can't be used without these settings (api-settings.sh, api-release.sh).
# shellcheck disable=SC2034 # used by those two
API_NEEDED='API_PROXY_KEY CLINIC_DB_ENCRYPTION_KEY BETTER_AUTH_SECRET BETTER_AUTH_URL WEB_ORIGIN PUBLIC_ORIGIN APP_ENV AI_MODE'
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

# Who may open a database. Used by setup.sh, and by restore-db.sh for a database it made itself.
grant_connect() { # grant_connect <database> <$CONTROL_DB|$PATIENT_DB: which of the two it is>
  local app=clinic_auth
  if [ "$2" = "$PATIENT_DB" ]; then app=clinic_storage_sweeper; fi
  printf 'REVOKE ALL ON DATABASE %s FROM PUBLIC;\nGRANT CONNECT ON DATABASE %s TO clinic_app, %s, backup_reader;\n' "$1" "$1" "$app"
}

# One line per table: name, tab, number of rows. One statement, so all counts are of one moment.
# The same form as infra/backup/count-rows.sh. The raw-audio table is never in a backup (lib.sh).
ROWS_SQL="SELECT n.nspname || '.' || c.relname || chr(9) || CASE
    WHEN n.nspname || '.' || c.relname = 'public.storage_transient' THEN 'excluded'
    ELSE (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text END
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'app') AND c.relkind IN ('r', 'p')
  ORDER BY (n.nspname || '.' || c.relname) COLLATE \"C\";"

# Does CLINIC_DB_ENCRYPTION_KEY (stdin) belong to this patient database? The app stores a value
# derived from it (packages/db/src/crypto.ts, app.mirror_key). Shows and keeps nothing.
key_fits() { # key_fits <database>
  local want got
  want=$(sql "$1" <<< "SELECT encode(key, 'hex') FROM app.mirror_key WHERE id = 1" 2>/dev/null) || return 1
  got=$(python3 -c '
import base64, hashlib, hmac, sys
key = base64.b64decode(sys.stdin.read().strip(), validate=True)
first = hmac.new(bytes(32), key, hashlib.sha256).digest()
print(hmac.new(first, b"clinic-os/mirror-hmac/v1\x01", hashlib.sha256).hexdigest())' 2>/dev/null) || return 1
  [ -n "$want" ] && [ "$want" = "$got" ]
}

# A new, empty database, as setup.sh and start-real-db.sh make it.
make_database() { echo "CREATE DATABASE $1 OWNER $OWNER_ROLE TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C.UTF-8'" | sql; }
# "No" only when Postgres itself says so. Without a clear answer the script stops: a guess could cost
# real data. In $(…) that stop is an exit code, which the caller must look at.
has_table() { # has_table <database> <schema.table>
  local answer
  answer=$(sql <<< "SELECT count(*) FROM pg_database WHERE datname = '$1'") || answer='?'
  if [ "$answer" = 0 ]; then return 1; fi
  if [ "$answer" = 1 ]; then answer=$(sql "$1" <<< "SELECT to_regclass('$2') IS NOT NULL") || answer='?'; fi
  case "$answer" in t) return 0 ;; f) return 1 ;; *) die "Postgres did not say what is in $1. Nothing was changed" ;; esac
}

# Does this server hold real data (T-139)? Its own mark says so once start-real-db.sh has finished,
# whatever the database says later (T-141). Without the mark the database decides, so a restored
# server knows it too: it counts as real once anyone ever confirmed it. Stops when the database can't
# be asked.
REAL_MARK=$SOMA_ETC/holds-real-data
holds_real_data() {
  local mode
  if [ -e "$REAL_MARK" ]; then return 0; fi
  has_table "$CONTROL_DB" public.system_settings || return 1
  mode=$(sql "$CONTROL_DB" <<< "SELECT CASE WHEN real_mode_confirmed_at IS NULL THEN data_mode ELSE 'real' END FROM public.system_settings WHERE id = 1") || mode='?'
  case "$mode" in real) return 0 ;; synthetic) return 1 ;; *) die 'the database did not say whether its data is real. Nothing was changed' ;; esac
}

# What the made-up data looks like: packages/db/src/seed.ts, infra/server/load/data.ts and
# tools/drug-import/sample. Each query gives one line per kind that is there, with a number, no names.
MADE_UP_CLINIC="(id::text LIKE '00000000-0000-4000-8000-%' OR slug ~ '^(load-[0-9a-f]{8}|test-clinic-(alpha|beta))$')"
MADE_UP_CONTROL="SELECT count(*) || ' made-up clinics' FROM clinics WHERE $MADE_UP_CLINIC HAVING count(*) > 0
  UNION ALL SELECT count(*) || ' made-up logins' FROM users
    WHERE id::text LIKE '00000000-0000-4000-8000-%' OR email ~ '(\.|@)(test|example|invalid|example\.(com|net|org))$' HAVING count(*) > 0
  UNION ALL SELECT count(*) || ' made-up doctors' FROM clinic_memberships WHERE doctor_profile ->> 'registration_number' LIKE 'TEST-%' HAVING count(*) > 0
  UNION ALL SELECT count(*) || ' made-up plans' FROM plans WHERE id::text LIKE '00000000-0000-4000-8000-%' HAVING count(*) > 0
  UNION ALL SELECT count(*) || ' test services (' || string_agg(kind || ' ' || provider_id, ', ') || ')' FROM provider_configs
    WHERE enabled AND kind || ' ' || provider_id IN ('ai mock', 'ai gemini_dev', 'storage memory', 'realtime memory',
      'whatsapp fake', 'email dev_display', 'payments fake') HAVING count(*) > 0;"
MADE_UP_PATIENT="SELECT count(*) || ' made-up patients' FROM patients
    WHERE clinic_id::text LIKE '00000000-0000-4000-8000-%' OR full_name ~ '^(Test Patient [0-9]+$|Madeup[0-9a-f]{8} )' HAVING count(*) > 0;"

# https:// and a real name only: not a test site's address (apps/api/src/env.ts has the same rule).
live_origin() {
  [[ "$1" =~ ^https://[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$ ]] &&
    [[ ! "$1" =~ [./](pages\.dev|workers\.dev|localhost|test|example|invalid)$ ]]
}
setting() { jq -r --arg n "$1" '.[$n] // empty' "$SOMA_ETC/api-settings.json" 2>/dev/null; }

# Table changes that a version of the API needs and a database lacks. One name per line.
missing_tables() { # missing_tables <release.json> <control|patient>
  comm -23 <(jq -er ".migrations.$2[]" "$1" | sort) \
    <(sql "soma_$2" <<< "SELECT regexp_replace(name, '^.*/', '') FROM public.schema_migrations" 2>/dev/null | sort)
}

metadata() { curl -fsS --max-time 5 -H 'Metadata-Flavor: Google' "$METADATA/$1" 2>/dev/null; }

# Number of live tunnel connections (cloudflared's own readiness page).
tunnel_connections() {
  curl -sS --max-time 5 "http://$METRICS_ADDR/ready" 2>/dev/null | jq -r '.readyConnections // 0' 2>/dev/null || echo 0
}
