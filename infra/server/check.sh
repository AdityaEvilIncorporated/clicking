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
# Everything that listens beyond this machine, apart from SSH and address assignment (DHCP).
open=$(ss -H -tuln | awk '{print $1, $5}' | grep -vE ' (127\.[0-9.]+|\[::1\])(%[a-z0-9]+)?:[0-9]+$' |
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
    check 'it is watched' '' systemctl is-active soma-api-watch.timer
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
  fi
done

printf '\n%s passed, %s failed, %s still to do\n' "$passed" "$failed" "$waiting"
[ "$failed" = 0 ]
