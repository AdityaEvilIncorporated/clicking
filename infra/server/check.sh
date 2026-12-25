#!/usr/bin/env bash
# Lists what works on the database server and what does not (T-063). Changes nothing.
#   sudo soma-check          exits 0 only when nothing failed
# No -e on purpose: one failing check must not hide the others.
set -uo pipefail
{ set +x; } 2>/dev/null
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "$(id -u)" = 0 ] || die 'run this with sudo'

passed=0 failed=0 waiting=0
pass() { passed=$((passed + 1)); printf '  PASS  %s\n' "$1"; }
fail() { failed=$((failed + 1)); printf '  FAIL  %s\n' "$1"; [ -z "${2:-}" ] || printf '        %s\n' "$2"; }
wait_for() { waiting=$((waiting + 1)); printf '  TODO  %s\n' "$1"; }
check() { # check <description> <hint> <command...>
  local text="$1" hint="$2"
  shift 2
  if "$@" >/dev/null 2>&1; then pass "$text"; else fail "$text" "$hint"; fi
}
is() { [ "$(sql "${3:-postgres}" <<< "$1" 2>/dev/null)" = "$2" ]; }

say 'Server'
if [ -f "$SOMA_ETC/test.env" ]; then fail 'this is a test machine, not a real server' "$SOMA_ETC/test.env exists"; fi
# shellcheck source=/dev/null
check 'Ubuntu 24.04' '' test "$(. /etc/os-release && echo "$VERSION_ID")" = 24.04
if [ -z "$TEST_CONTAINER" ]; then
  if ! metadata instance/name >/dev/null; then
    fail 'Google metadata service answers' 'backups cannot sign in without it'
  else
    check 'no external IPv4 address' 'the design uses IPv6 only' test -z "$(metadata instance/network-interfaces/0/access-configs/0/external-ip)"
    check 'project-wide SSH keys are blocked' 'run start.sh again: it sets block-project-ssh-keys' \
      test "$(metadata instance/attributes/block-project-ssh-keys | tr '[:upper:]' '[:lower:]')" = true
    oslogin=$(metadata instance/attributes/enable-oslogin || metadata project/attributes/enable-oslogin)
    check 'Google account sign-in (OS Login) is on' 'set enable-oslogin=TRUE on the server' \
      test "$(tr '[:upper:]' '[:lower:]' <<< "$oslogin")" = true
  fi
  check 'outgoing IPv6 works' 'updates and the tunnel need it' curl -6 -sS -o /dev/null --max-time 15 https://api.cloudflare.com/
  check '2 GB swap file is in use' 'run setup again' grep -q '^/swapfile .*[[:space:]]2097148[[:space:]]' /proc/swaps
fi
# Everything that listens beyond this machine, apart from SSH and address assignment (DHCP), and the
# UDP ports that the tunnel's own cloudflared sends from. It goes by the service's process, not only
# by the name, which any program can take. A TCP port of cloudflared still counts.
tunnel_pid=$(systemctl show -p MainPID --value soma-tunnel)
open=$(ss -H -tulnp | grep -vE "^udp .*users:\(\(\"cloudflared\",pid=${tunnel_pid:-0},fd=[0-9]+\)\)[[:space:]]*$" |
  awk '{print $1, $5}' | grep -vE ' (127\.[0-9.]+|\[::1\])(%[a-z0-9]+)?:[0-9]+$' |
  grep -vE '^tcp .*:22$|^udp .*:(68|546)$' || true)
check 'only SSH listens beyond this machine' "$(tr '\n' ';' <<< "$open")" test -z "$open"
check 'automatic security updates are on' '' systemctl is-active apt-daily-upgrade.timer
check 'disk has room (under 80% used)' 'see: df -h /' test "$(df --output=pcent / | tail -1 | tr -dc 0-9)" -lt 80

say 'Postgres'
check 'Postgres 16 runs' 'see: sudo journalctl -u postgresql@16-main' is "SELECT current_setting('server_version_num')::int / 10000" 16
check 'it listens on 127.0.0.1 only' '' is 'SHOW listen_addresses' 127.0.0.1
check 'it has the memory settings for this server' '' is "SELECT current_setting('shared_buffers') || ' ' || current_setting('max_connections')" '192MB 50'
check 'its log leaves out statements and values' '' is \
  "SELECT concat_ws(' ', current_setting('log_min_error_statement'), current_setting('log_error_verbosity'), current_setting('log_statement'), current_setting('log_min_messages'))" 'panic terse none log'
tls() {
  openssl s_client -starttls postgres -connect 127.0.0.1:5432 -CAfile "$SOMA_ETC/ca/ca.crt" \
    -verify_hostname "$DB_HOSTNAME" -verify_return_error < /dev/null
}
check 'its certificate is valid for the private name' 'run setup again' tls
check 'the certificate lasts at least 90 more days' 'run setup again to renew it' \
  openssl x509 -in "$PG_ETC/soma-server.crt" -noout -checkend 7776000
plain=$(PGPASSWORD=x psql -X "host=127.0.0.1 user=clinic_app dbname=$CONTROL_DB sslmode=disable" -c 'SELECT 1' 2>&1)
check 'it refuses a connection without encryption' '' grep -q 'no encryption' <<< "$plain"
check 'the private name points to this machine' '' test "$(resolvectl query --legend=no "$DB_HOSTNAME" 2>/dev/null | awk '{print $2; exit}')" = 127.0.0.1
# Rights and pg_hba.conf must both say the same: each role reaches only the database it needs.
check 'each role can open only the database it needs' '' is "
  SELECT string_agg(r.rolname || '>' || d.datname, ' ' ORDER BY r.rolname, d.datname)
    FROM pg_roles r CROSS JOIN pg_database d
   WHERE r.rolname IN ('clinic_app','clinic_auth','clinic_storage_sweeper','clinic_sync','clinic_outbox','clinic_security')
     AND d.datname <> 'template0' AND has_database_privilege(r.oid, d.oid, 'CONNECT')" \
  "clinic_app>$CONTROL_DB clinic_app>$PATIENT_DB clinic_auth>$CONTROL_DB clinic_storage_sweeper>$PATIENT_DB"
check 'the access list has no error' 'see: pg_hba_file_rules' is 'SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL' 0
check 'no app role is an administrator or skips row security' '' is "
  SELECT count(*) FROM pg_roles WHERE (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
     AND rolname NOT IN ('postgres', '$OWNER_ROLE', 'backup_reader') AND rolname !~ '^pg_'" 0
check 'the migration role is closed' 'run: sudo soma-migration-login close' is "SELECT rolcanlogin FROM pg_roles WHERE rolname = '$OWNER_ROLE'" f

say 'Cloudflare'
connections=$(tunnel_connections)
# The first connection can take several minutes. Going by the token's age, not the service's: a
# wrong token restarts the service over and over, and must show as a failure in the end.
token_age=$(($(date +%s) - $(stat -c %Y "$SOMA_ETC/tunnel-token" 2>/dev/null || echo 0)))
if [ "$connections" = 0 ] && [ "$token_age" -lt 600 ]; then
  wait_for "the tunnel was set up $((token_age / 60)) minutes ago and is still connecting: run soma-check again in a few minutes"
else
  check "the tunnel is connected ($connections connections)" 'see: sudo journalctl -u soma-tunnel -n 30 --no-pager' test "$connections" -gt 0
fi
check 'only root can read the tunnel token' '' test "$(stat -c '%a %U' "$SOMA_ETC/tunnel-token" 2>/dev/null)" = '600 root'
if [ -e "$SOMA_ETC/with-api" ]; then
  :
elif [ "$(grep -c '=.' "$SOMA_ETC/hyperdrive-ids" 2>/dev/null)" = 4 ]; then
  pass 'four Hyperdrive configurations made, caching off'
else
  wait_for 'Hyperdrive configurations: run setup again with a Cloudflare API token'
fi

if [ -e "$SOMA_ETC/with-api" ]; then
  say 'API'
  if [ ! -e "$API_DIR/current" ]; then
    wait_for 'no version of the API yet: run deploy-api.sh'
  else
    health=$(curl -sS --max-time 15 "http://127.0.0.1:$API_PORT/health" 2>&1)
    check 'the API answers, reaches both databases and cleans up on time' "$health" grep -q '^{"ok":true}$' <<< "$health"
    check 'it refuses callers without the sites'\'' key' '' \
      test "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "http://127.0.0.1:$API_PORT/api/docks")" = 403
    for plane in control patient; do
      check "the $plane database has the tables that this version needs" 'run migrate.sh' \
        test -z "$(missing_tables "$API_DIR/current/release.json" "$plane")"
    done
    check 'it is watched' '' systemctl is-active soma-api-watch.timer
  fi
  if [ -n "$(jq -r '.CLINIC_DB_ENCRYPTION_KEY // empty' "$SOMA_ETC/api-settings.json" 2>/dev/null)" ] &&
    [ "$(sql "$PATIENT_DB" <<< "SELECT to_regclass('app.mirror_key') IS NOT NULL" 2>/dev/null)" = t ]; then
    if jq -j .CLINIC_DB_ENCRYPTION_KEY "$SOMA_ETC/api-settings.json" | key_fits "$PATIENT_DB"; then
      pass 'its CLINIC_DB_ENCRYPTION_KEY belongs to this database'
    else
      fail 'its CLINIC_DB_ENCRYPTION_KEY does not belong to this database: stored files cannot be opened' \
        'enter the key that was in use when the data was saved: sudo soma-api-settings CLINIC_DB_ENCRYPTION_KEY, then sudo systemctl restart soma-api'
    fi
  fi
  check 'only root can read its settings' '' test "$(stat -c '%a %U' "$SOMA_ETC/api-settings.json" 2>/dev/null)" = '600 root'
  # Tried from inside the API's sandbox, with its user and its limits.
  api_can() { systemd-run --quiet --wait --collect --pipe -p "User=soma-api" -p "InaccessiblePaths=$API_HIDDEN" "$@"; }
  check 'it can use the connection pool' 'see: sudo journalctl -u soma-pool -n 30 --no-pager' api_can psql -X -h /run/soma-pool -p 6432 -c 'SELECT 1' patient
  blocked=''
  for f in "$SOMA_ETC/api-settings.json" "$SOMA_ETC/tunnel-token" "$SOMA_ETC/backup-public-key.asc" "$PG_ETC/pg_hba.conf" \
    /var/lib/postgresql/16/main/PG_VERSION /var/lib/soma-backup; do
    if [ -e "$f" ] && api_can ls "$f" >/dev/null 2>&1; then blocked="$blocked $f"; fi
  done
  check 'it cannot see the database files, the backup folder or other secrets' "$blocked" test -z "$blocked"
  direct=''
  for role in postgres "$OWNER_ROLE" backup_reader clinic_app; do
    if runuser -u soma-api -- psql -X -h /run/postgresql -U "$role" -c 'SELECT 1' "$PATIENT_DB" >/dev/null 2>&1; then direct="$direct $role"; fi
  done
  check 'it cannot sign in to the database around the pool' "$direct" test -z "$direct"
fi

# In a shell of their own: these two stop when the database can't be asked, and the check must go on.
mode=$( (if ! has_table "$CONTROL_DB" public.system_settings; then echo no tables; elif holds_real_data; then echo real; else echo made-up; fi) 2>/dev/null)
if [ "$mode" != 'no tables' ]; then
  say 'Real or made-up data'
  if [ -z "$mode" ]; then
    fail 'the database says whether its data is real' 'see: sudo journalctl -u postgresql@16-main'
  elif [ "$mode" = real ]; then
    pass 'this server holds REAL data'
    check 'the database says so too' 'somebody changed system_settings.data_mode. Ask for help. Do not run start-real.sh' \
      is 'SELECT data_mode FROM public.system_settings WHERE id = 1' real "$CONTROL_DB"
    left=$({ sql "$CONTROL_DB" <<< "$MADE_UP_CONTROL" && sql "$PATIENT_DB" <<< "$MADE_UP_PATIENT"; } 2>&1 | tr '\n' ';') || left='it could not be checked'
    check 'nothing made-up is left, and no test service is on' "$left" test -z "$left"
    wrong=''
    [ "$(setting APP_ENV)" = production ] || wrong="$wrong APP_ENV"
    [ "$(setting AI_MODE)" = vertex_mumbai ] || wrong="$wrong AI_MODE"
    [ "$(setting AUTH_OTP_PROVIDER)" != test ] || wrong="$wrong AUTH_OTP_PROVIDER"
    [ -z "$(setting GEMINI_DEV_SYNTHETIC_API_KEY)" ] || wrong="$wrong GEMINI_DEV_SYNTHETIC_API_KEY"
    check 'the API has no test settings' "wrong:$wrong" test -z "$wrong"
    wrong=''
    IFS=, read -r web admin more <<< "$(setting WEB_ORIGIN)"
    for site in "$web" "$admin" "$(setting PUBLIC_ORIGIN)"; do live_origin "$site" || wrong="$wrong ${site:-(none)}"; done
    if [ -n "${more:-}" ] || [ "$(setting BETTER_AUTH_URL)" != "$web" ]; then wrong="$wrong WEB_ORIGIN and BETTER_AUTH_URL differ"; fi
    check 'it serves the three live sites only' "wrong:$wrong" test -z "$wrong"
    check 'the app roles have no password, so no other server can sign in' 'run: sudo soma-start-real close-passwords' is "
      SELECT count(*) FROM pg_authid WHERE rolpassword IS NOT NULL AND rolname IN ('clinic_app', 'clinic_auth', 'clinic_storage_sweeper')" 0
    if [ -e "$SOMA_ETC/real-finish" ]; then fail 'the start with real data is not finished' 'run infra/server/start-real.sh again. It deletes nothing any more'; fi
  else
    check 'it holds made-up data, and the API has test settings' 'APP_ENV is production, but the data is not marked as real' \
      test "$(setting APP_ENV)" != production
    if [ -e "$SOMA_ETC/real-start" ] || [ -e "$SOMA_ETC/real-finish" ]; then fail 'the start with real data is not finished' 'run infra/server/start-real.sh again'; fi
  fi
fi

say 'Recordings'
# Reads "seconds since 1970, tab, key" for every stored piece and marker. Prints how many pieces are
# older than 5 minutes since the last sound or sign of life of their recording. Shows no key.
# Keys: docks/ambient-scribe/api/keys.ts. A marker is not audio, and "swept" is no sign of life.
late_pieces() {
  awk -F '\t' -v now="$(date +%s)" '
    { split($2, k, "/"); id = k[1] == "scribe-audio" && k[4] != "" ? k[2] "/" k[3] : $2
      swept = $2 ~ /\/m-swept-[0-9]+$/; marker = $2 ~ /\/m-(finished|swept|alive)-[0-9]+$/
      if (!swept && $1 > last[id]) last[id] = $1
      if (!marker) pieces[id]++ }
    END { for (id in pieces) if (now - last[id] > 300) late += pieces[id]; print late + 0 }'
}
late_check() { # late_check <where> <number, or nothing when it could not be counted>
  check "recordings in $1: ${2:-?} pieces older than 5 minutes" \
    'they must be gone within 5 minutes. See: sudo journalctl -u soma-api -n 50 --no-pager' test "${2:-x}" = 0
}
if [ "$(sql "$PATIENT_DB" <<< "SELECT to_regclass('public.storage_transient') IS NOT NULL" 2>/dev/null)" = t ]; then
  late=$(sql "$PATIENT_DB" <<< "SELECT extract(epoch FROM greatest(created_at, updated_at))::bigint || chr(9) || key FROM storage_transient" | late_pieces) || late=''
  late_check 'the database' "$late"
fi
# With a files bucket, recordings go there. Asked with the API's own key, which stays off the command line.
bucket_list() {
  local account head claim signed token page='' reply
  b64() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
  account=$(setting GCP_SA_KEY_JSON)
  head=$(printf '{"alg":"RS256","typ":"JWT"}' | b64)
  claim=$(jq -c '{iss: .client_email, aud: (.token_uri // "https://oauth2.googleapis.com/token"),
    scope: "https://www.googleapis.com/auth/devstorage.read_only", iat: (now | floor), exp: (now + 300 | floor)}' <<< "$account" | b64)
  signed=$(printf '%s.%s' "$head" "$claim" | openssl dgst -sha256 -sign <(jq -r .private_key <<< "$account") | b64)
  token=$(curl -fsS --max-time 20 --data-urlencode grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer \
    --data-urlencode assertion@<(printf '%s.%s.%s' "$head" "$claim" "$signed") \
    "$(jq -r '.token_uri // "https://oauth2.googleapis.com/token"' <<< "$account")" | jq -er .access_token) || return 1
  while :; do
    reply=$(curl -fsS --max-time 20 -H @<(printf 'Authorization: Bearer %s\n' "$token") \
      "$GCS_API/storage/v1/b/$(setting GCS_BUCKET)/o?prefix=scribe-audio/&fields=items(name,timeCreated),nextPageToken&pageToken=$page") || return 1
    jq -r '.items[]? | "\(.timeCreated | sub("\\.[0-9]+"; "") | fromdate)\t\(.name)"' <<< "$reply" || return 1
    page=$(jq -r '.nextPageToken // empty | @uri' <<< "$reply")
    [ -n "$page" ] || return 0
  done
}
if [ -n "$(setting GCS_BUCKET)" ]; then
  late=$(set -o pipefail; bucket_list 2>/dev/null | late_pieces) || late=''
  late_check 'the files bucket' "$late"
fi
# The programs that handle recordings: nothing of their memory or temporary files may stay on the disk.
for unit in soma-api soma-tunnel; do
  systemctl cat "$unit" >/dev/null 2>&1 || continue
  check "$unit keeps its memory off the disk (no swap, no crash file)" 'run setup again' \
    test "$(systemctl show -p MemorySwapMax -p LimitCORE --value "$unit" | tr '\n' ' ')" = '0 0 '
  left=$(find /tmp /var/tmp -path "*/systemd-private-*-$unit.service-*/tmp/*" 2>/dev/null | wc -l)
  check "$unit has left no temporary file" "$left found" test "$left" = 0
done
if [ -z "$TEST_CONTAINER" ]; then
  check 'crashed programs leave no copy of their memory' 'run setup again' test "$(cat /proc/sys/kernel/core_pattern)" = '|/bin/false'
fi

say 'Backup'
check 'the 6-hour timer is on' '' systemctl is-active soma-backup.timer
if [ -s "$SOMA_ETC/backup-public-key.asc" ]; then pass 'the owner'\''s public key is here'; else fail 'the owner'\''s public key is here' 'run start.sh again with --backup-key'; fi
for db in "$CONTROL_DB" "$PATIENT_DB"; do
  short=${db#soma_}
  if [ "$(sql "$db" <<< "SELECT to_regclass('public.schema_migrations') IS NOT NULL")" != t ]; then
    wait_for "$short database has no tables yet: run migrate.sh"
  elif [ ! -e "/var/lib/soma-backup/last-$short" ]; then
    wait_for "$short database: no backup yet. Start one with: sudo systemctl start soma-backup"
  else
    age=$((($(date +%s) - $(stat -c %Y "/var/lib/soma-backup/last-$short")) / 3600))
    check "$short database was backed up in the last 7 hours ($age h ago)" 'see: sudo journalctl -u soma-backup -n 30 --no-pager' test "$age" -le 7
    # What the backup job read back from the newest backup itself, while making it.
    contents="/var/lib/soma-backup/contents-$short"
    if [ "$db" != "$PATIENT_DB" ]; then
      :
    elif [ ! -s "$contents" ]; then
      wait_for 'no list of what the newest backup holds yet. Make a new one: sudo systemctl start soma-backup'
    elif grep -q ' TABLE public storage_transient ' "$contents" && ! grep -q ' TABLE DATA public storage_transient ' "$contents"; then
      pass 'the newest patient backup holds no recordings'
    else
      fail 'the newest patient backup may hold recordings' "see: sudo grep storage_transient $contents"
    fi
  fi
done

printf '\n%s passed, %s failed, %s still to do\n' "$passed" "$failed" "$waiting"
[ "$failed" = 0 ]
