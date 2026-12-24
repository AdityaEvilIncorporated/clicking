#!/usr/bin/env bash
# Turns a fresh Ubuntu 24.04 server into Soma's database server (T-063, docs/HOSTING.md).
# Runs ON the server, as root. The owner starts it from their own computer with start.sh.
#
#   sudo bash setup.sh [--new-tunnel-token] [--rotate-passwords] [--no-cloudflare] [--with-api]
#
# --with-api: also run the API here (T-118). Then the database needs no Hyperdrive. Remembered.
#
# Safe to run again: each step looks first and changes only what is missing or different.
# Secrets are typed at a hidden prompt. They are never printed, put on a command line or logged.
# Database passwords are made here, sent straight to Cloudflare and kept nowhere else.
set -euo pipefail
{ set +x; } 2>/dev/null
umask 022
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=common.sh
. "$here/common.sh"

new_token='' rotate='' cloudflare=yes with_api=''
for arg in "$@"; do
  case "$arg" in
    --new-tunnel-token) new_token=yes ;;
    --rotate-passwords) rotate=--rotate-passwords ;;
    --no-cloudflare) cloudflare='' ;;
    --with-api) with_api=yes ;;
    *) die "unknown option: $arg" ;;
  esac
done

step='starting'
trap 'printf "\nSTOPPED while: %s\nNothing is lost. Fix the cause above, then run the same command again.\n" "$step" >&2' ERR
begin() {
  step="$1"
  printf '\n== %s\n' "$1"
}

# Writes stdin to a file only if it differs. Returns 0 when it changed.
put() { # put <mode> <owner:group> <path>
  local tmp
  tmp=$(mktemp)
  cat > "$tmp"
  if [ -f "$3" ] && cmp -s "$tmp" "$3"; then
    rm -f "$tmp"
    chmod "$1" "$3"
    chown "$2" "$3"
    return 1
  fi
  install -D -m "$1" -o "${2%%:*}" -g "${2##*:}" "$tmp" "$3"
  rm -f "$tmp"
}

[ "$(id -u)" = 0 ] || die 'run this with sudo'
# shellcheck source=/dev/null
[ "$(. /etc/os-release && echo "$ID $VERSION_ID")" = 'ubuntu 24.04' ] || die 'this server is not Ubuntu 24.04'
install -d -m 755 "$SOMA_ETC" "$SOMA_LIB"
if [ -n "$with_api" ]; then touch "$SOMA_ETC/with-api"; fi
if [ -e "$SOMA_ETC/with-api" ]; then with_api=yes cloudflare=''; fi

begin 'Checking outgoing internet access'
if [ -z "$TEST_CONTAINER" ]; then
  curl_ok() { curl -6 -sS -o /dev/null --max-time 15 "$1" 2>/dev/null; }
  command -v curl >/dev/null || die 'curl is missing from this image. Run: sudo apt-get update && sudo apt-get install -y curl'
  curl_ok http://archive.ubuntu.com/ubuntu/ || die 'the server has no working outgoing IPv6 (archive.ubuntu.com did not answer). Check that the subnet has external IPv6 and the server has an external IPv6 address.'
  say 'ok: outgoing IPv6 works'
  for url in http://security.ubuntu.com/ubuntu/ https://pkg.cloudflare.com/ https://api.cloudflare.com/; do
    curl_ok "$url" || die "$url did not answer over IPv6"
  done
  say 'ok: Ubuntu and Cloudflare answer over IPv6'
  # Without an external IPv4 address, IPv4 downloads only hang.
  if [ -z "$(metadata instance/network-interfaces/0/access-configs/0/external-ip || true)" ]; then
    echo 'Acquire::ForceIPv6 "true";' | put 644 root:root /etc/apt/apt.conf.d/99soma-ipv6 || true
    # Google's regional Ubuntu mirror may have no IPv6 address. The main Ubuntu servers do.
    for f in /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list; do
      [ -f "$f" ] || continue
      for host in $(grep -oE '[a-z0-9.-]+\.gce\.archive\.ubuntu\.com' "$f" | sort -u); do
        getent ahostsv6 "$host" | grep -qv '^::ffff:' || sed -i "s#$host#archive.ubuntu.com#g" "$f"
      done
    done
  else
    rm -f /etc/apt/apt.conf.d/99soma-ipv6
  fi
fi

begin 'Memory: 2 GB swap file'
if [ -z "$TEST_CONTAINER" ]; then
  if ! swapon --show=NAME --noheadings | grep -qx /swapfile; then
    if [ "$(stat -c %s /swapfile 2>/dev/null || echo 0)" != 2147483648 ]; then
      rm -f /swapfile
      fallocate -l 2G /swapfile
    fi
    chmod 600 /swapfile
    mkswap -q /swapfile
    swapon /swapfile
  fi
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  # A crashed program must leave no copy of its memory on the disk: it could hold a recording.
  # Ubuntu's crash reporter would set its own pattern again.
  systemctl mask -q --now apport.service 2>/dev/null || true
  printf 'vm.swappiness = 10\nkernel.core_pattern = |/bin/false\nfs.suid_dumpable = 0\n' |
    put 644 root:root /etc/sysctl.d/60-soma.conf || true
  sysctl -q -p /etc/sysctl.d/60-soma.conf
fi

begin 'Installing Postgres 16, the tunnel program and security updates'
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
apt-get update -qq
# Never let the package create a cluster that listens or has other settings before ours are in.
apt-get install -y -qq --no-install-recommends ca-certificates curl gnupg jq openssl iproute2 \
  unattended-upgrades postgresql-16 >/dev/null
if [ -z "$TEST_CONTAINER" ]; then
  curl -fsS --max-time 30 https://pkg.cloudflare.com/cloudflare-main.gpg |
    put 644 root:root /usr/share/keyrings/cloudflare-main.gpg || true
  [ -s /usr/share/keyrings/cloudflare-main.gpg ] || die "could not download Cloudflare's package key"
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared noble main' |
    put 644 root:root /etc/apt/sources.list.d/cloudflared.list || true
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends cloudflared >/dev/null
fi
command -v cloudflared >/dev/null || die 'cloudflared is not installed'

put 644 root:root /etc/apt/apt.conf.d/52soma-updates <<'EOF' || true
// Security updates every day, for Ubuntu and for the Cloudflare tunnel program.
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Origins-Pattern { "site=pkg.cloudflare.com"; };
// Restart when an update needs it, at 03:00 in India (21:30 UTC).
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "21:30";
EOF
systemctl enable -q --now unattended-upgrades apt-daily.timer apt-daily-upgrade.timer

# Nothing but SSH may listen beyond this machine, and logs may not fill the disk.
printf '[Resolve]\nLLMNR=no\nMulticastDNS=no\n' |
  put 644 root:root /etc/systemd/resolved.conf.d/soma.conf && systemctl restart systemd-resolved
printf '[Journal]\nSystemMaxUse=200M\n' |
  put 644 root:root /etc/systemd/journald.conf.d/soma.conf && systemctl restart systemd-journald
sed -i "/[[:space:]]$DB_HOSTNAME\$/d" /etc/hosts 2>/dev/null ||
  { hosts=$(grep -v "[[:space:]]$DB_HOSTNAME\$" /etc/hosts) && printf '%s\n' "$hosts" > /etc/hosts; } # container bind mount
echo "127.0.0.1 $DB_HOSTNAME" >> /etc/hosts

begin 'Certificate for the database connection'
ca="$SOMA_ETC/ca"
install -d -m 700 "$ca"
if [ ! -s "$ca/ca.key" ] || [ ! -s "$ca/ca.crt" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj '/CN=Soma database authority' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$ca/ca.key" -out "$ca/ca.crt" 2>/dev/null
fi
cert_ok() {
  [ -s "$PG_ETC/soma-server.key" ] &&
    openssl x509 -in "$PG_ETC/soma-server.crt" -noout -checkend 7776000 >/dev/null 2>&1 &&
    openssl verify -CAfile "$ca/ca.crt" -verify_hostname "$DB_HOSTNAME" "$PG_ETC/soma-server.crt" >/dev/null 2>&1
}
if ! cert_ok; then
  work=$(mktemp -d)
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=$DB_HOSTNAME" \
    -keyout "$work/server.key" -out "$work/server.csr" 2>/dev/null
  openssl x509 -req -in "$work/server.csr" -CA "$ca/ca.crt" -CAkey "$ca/ca.key" -CAcreateserial \
    -days 3640 -out "$work/server.crt" -extfile <(
      printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s,DNS:localhost,IP:127.0.0.1\n' "$DB_HOSTNAME"
    ) 2>/dev/null
  install -m 600 -o postgres -g postgres "$work/server.key" "$PG_ETC/soma-server.key"
  install -m 644 -o postgres -g postgres "$work/server.crt" "$PG_ETC/soma-server.crt"
  rm -rf "$work"
fi
say "ok: valid until $(openssl x509 -in "$PG_ETC/soma-server.crt" -noout -enddate | cut -d= -f2)"

begin 'Postgres settings'
restart=''
put 644 postgres:postgres "$PG_ETC/conf.d/soma.conf" <<EOF && restart=yes
# Written by infra/server/setup.sh. Changes made here are overwritten.
listen_addresses = '127.0.0.1'
port = 5432
ssl = on
ssl_cert_file = '$PG_ETC/soma-server.crt'
ssl_key_file = '$PG_ETC/soma-server.key'
ssl_min_protocol_version = 'TLSv1.2'
password_encryption = 'scram-sha-256'

# 1 GB of memory, shared with the tunnel and the backup.
shared_buffers = 192MB
max_connections = 50
effective_cache_size = 400MB
work_mem = 4MB
maintenance_work_mem = 48MB
max_parallel_workers_per_gather = 0
jit = off
max_wal_size = 512MB
random_page_cost = 1.1
idle_in_transaction_session_timeout = '60s'
timezone = 'UTC'

# Patient data must not reach the log: no statements, no values, no failed-query text.
log_min_messages = log
log_min_error_statement = panic
log_error_verbosity = terse
log_statement = 'none'
log_min_duration_statement = -1
log_parameter_max_length = 0
log_parameter_max_length_on_error = 0
EOF
# Each role may sign in only to the database it needs. Anything not listed is refused.
pool_hba='' pool_ident=''
if [ -n "$with_api" ]; then
  # The API's connection pool, from its own system user, without a password (api.sh).
  pool_hba="local   $CONTROL_DB               clinic_app,clinic_auth                          peer map=soma
local   $PATIENT_DB               clinic_app,clinic_storage_sweeper               peer map=soma"
  pool_ident='soma  soma-pool    clinic_app
soma  soma-pool    clinic_auth
soma  soma-pool    clinic_storage_sweeper'
fi
put 640 postgres:postgres "$PG_ETC/pg_hba.conf" <<EOF && restart=yes
# Written by infra/server/setup.sh. Changes made here are overwritten.
local   all                        postgres                                        peer
local   $CONTROL_DB,$PATIENT_DB  backup_reader                                   peer map=soma
hostssl $CONTROL_DB               clinic_app,clinic_auth,$OWNER_ROLE   127.0.0.1/32  scram-sha-256
hostssl $PATIENT_DB               clinic_app,clinic_storage_sweeper,$OWNER_ROLE  127.0.0.1/32  scram-sha-256
$pool_hba
EOF
put 640 postgres:postgres "$PG_ETC/pg_ident.conf" <<EOF && restart=yes
# The backup job's system user signs in as the read-only backup role, without a password.
soma  soma-backup  backup_reader
$pool_ident
EOF
systemctl enable -q postgresql
if [ -n "$restart" ] || ! systemctl is-active -q postgresql@16-main; then
  systemctl restart postgresql@16-main
fi

begin 'Databases and roles'
for db in "$CONTROL_DB" "$PATIENT_DB"; do
  [ "$(echo "SELECT 1 FROM pg_roles WHERE rolname = '$OWNER_ROLE'" | sql)" = 1 ] ||
    echo "CREATE ROLE $OWNER_ROLE NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE NOCREATEDB NOREPLICATION" | sql
  [ "$(echo "SELECT 1 FROM pg_database WHERE datname = '$db'" | sql)" = 1 ] ||
    make_database "$db"
done
sql <<EOF
SET client_min_messages = warning;
-- The same attributes as packages/db/migrations/*/0001*.sql. They can't sign in until they
-- get a password (cloudflare.sh); clinic_security, clinic_sync and clinic_outbox never do.
DO \$\$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['clinic_app','clinic_auth','clinic_security','clinic_sync','clinic_outbox','clinic_storage_sweeper'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION', r);
    END IF;
    -- The migrations run as $OWNER_ROLE and manage these roles.
    IF NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = r::regrole AND member = '$OWNER_ROLE'::regrole AND admin_option) THEN
      EXECUTE format('GRANT %I TO $OWNER_ROLE WITH ADMIN TRUE, INHERIT FALSE, SET FALSE', r);
    END IF;
  END LOOP;
  -- D-030: read-only, sees every row, used only by the backup job on this server.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_reader') THEN
    CREATE ROLE backup_reader LOGIN INHERIT BYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;
ALTER ROLE backup_reader SET default_transaction_read_only = on;
GRANT pg_read_all_data TO backup_reader;

REVOKE ALL ON DATABASE postgres, template1 FROM PUBLIC;
$(grant_connect "$CONTROL_DB" "$CONTROL_DB")
$(grant_connect "$PATIENT_DB" "$PATIENT_DB")
EOF

begin 'Backup every 6 hours'
id soma-backup >/dev/null 2>&1 || useradd --system --home-dir /var/lib/soma-backup --shell /usr/sbin/nologin soma-backup
for f in common.sh check.sh cloudflare.sh backup.sh restore-db.sh start-real-db.sh migration-login.sh api-release.sh api-settings.sh api-watch.sh lib.sh verify-backup.sh; do
  src="$here/$f"
  [ -f "$src" ] || src="$here/../backup/$f" # running from a clone of the repo
  put 755 root:root "$SOMA_LIB/$f" < "$src" || true
done
ln -sf "$SOMA_LIB/check.sh" /usr/local/sbin/soma-check
ln -sf "$SOMA_LIB/migration-login.sh" /usr/local/sbin/soma-migration-login
ln -sf "$SOMA_LIB/restore-db.sh" /usr/local/sbin/soma-restore-db
ln -sf "$SOMA_LIB/start-real-db.sh" /usr/local/sbin/soma-start-real
if [ -f "$here/backup-public-key.asc" ]; then
  # Accept it only if it is exactly one public key and holds no private key (D-025).
  (
    # shellcheck source=../backup/lib.sh
    . "$SOMA_LIB/lib.sh"
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    read -r fpr _ < <(import_public_key "$work/gnupg" "$(cat "$here/backup-public-key.asc")")
    # Some keys can only sign. Find out now, not at the first backup.
    echo test | GNUPGHOME="$work/gnupg" gpg --batch --quiet --trust-model always --encrypt --recipient "$fpr" >/dev/null
  ) || die 'the backup key file must hold exactly one GPG public key, and one that can encrypt'
  put 644 root:root "$SOMA_ETC/backup-public-key.asc" < "$here/backup-public-key.asc" || true
fi
put 644 root:root /etc/systemd/system/soma-backup.service <<EOF || true
[Unit]
Description=Encrypted backup of the Soma databases
After=postgresql@16-main.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=soma-backup
ExecStart=$SOMA_LIB/backup.sh
StateDirectory=soma-backup
StateDirectoryMode=0700
UMask=0077
Nice=10
IOSchedulingClass=idle
TimeoutStartSec=2h
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
NoNewPrivileges=yes
EOF
put 644 root:root /etc/systemd/system/soma-backup.timer <<'EOF' || true
[Unit]
Description=Back up the Soma databases every 6 hours

[Timer]
OnCalendar=*-*-* 00/6:17:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
EOF

if [ -n "$with_api" ]; then
  begin 'The API on this server'
  # shellcheck source=api.sh
  . "$here/api.sh"
fi

begin 'Cloudflare tunnel'
token_file="$SOMA_ETC/tunnel-token"
# A tunnel token is base64 JSON: account id (a), tunnel id (t) and its secret (s).
token_part() { base64 -d 2>/dev/null < "$token_file" | jq -er ".$1" 2>/dev/null; }
if [ -n "$new_token" ] || [ ! -s "$token_file" ]; then
  say 'Paste the tunnel token for "soma-db" from Cloudflare, then press Enter.'
  say 'Nothing will appear while you paste. That is normal.'
  IFS= read -rs token < /dev/tty || die 'no token was typed'
  say ''
  # The dashboard shows it inside an install command: keep only the token.
  token=$(printf '%s' "$token" | grep -oE 'ey[A-Za-z0-9+/=_-]{60,}' | tail -1 || true)
  [ -n "$token" ] || die 'that does not look like a tunnel token (it starts with "ey")'
  old=$(cat "$token_file" 2>/dev/null || true)
  (umask 077 && printf '%s' "$token" > "$token_file")
  unset token
  if ! token_part a >/dev/null || ! token_part t >/dev/null; then
    if [ -n "$old" ]; then printf '%s' "$old" > "$token_file"; else rm -f "$token_file"; fi
    die 'that token is incomplete. Copy it again from Cloudflare'
  fi
  unset old
  new_token=yes
fi
chmod 600 "$token_file"
unit_changed=''
put 644 root:root /etc/systemd/system/soma-tunnel.service <<EOF && unit_changed=yes
[Unit]
Description=Cloudflare tunnel to the Soma database
After=network-online.target systemd-resolved.service
Wants=network-online.target

[Service]
# Workers VPC only works over QUIC, and this server has no external IPv4 address.
ExecStart=/usr/bin/env cloudflared tunnel --no-autoupdate --edge-ip-version ${TUNNEL_IP_VERSION:-6} --protocol quic --metrics $METRICS_ADDR --loglevel info --management-diagnostics=false run --token-file \${CREDENTIALS_DIRECTORY}/token
LoadCredential=token:$token_file
DynamicUser=yes
# Without a home, cloudflared looks this user up with getent, which hung for minutes at each start:
# Google's login module can't reach the metadata service, blocked below.
Environment=HOME=/nonexistent
Restart=always
RestartSec=5
MemoryMax=200M
# Recordings pass through this program: its memory must never be written to the disk.
MemorySwapMax=0
LimitCORE=0
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateDevices=yes
CapabilityBoundingSet=
# The tunnel must not reach Google's metadata service, which hands out this server's credentials.
# Names still resolve, through systemd-resolved on 127.0.0.53.
IPAddressDeny=169.254.0.0/16 fd20:ce::254

[Install]
WantedBy=multi-user.target
EOF
# Automatic updates replace the program: restart it so that the new version runs.
put 644 root:root /etc/systemd/system/soma-tunnel-update.path <<'EOF' || true
[Path]
PathChanged=/usr/bin/cloudflared

[Install]
WantedBy=multi-user.target
EOF
put 644 root:root /etc/systemd/system/soma-tunnel-update.service <<'EOF' || true
[Service]
Type=oneshot
ExecStart=/usr/bin/systemctl try-restart soma-tunnel.service
EOF
systemctl daemon-reload
systemctl enable -q --now soma-backup.timer soma-tunnel-update.path
systemctl enable -q soma-tunnel
if [ -n "$new_token$unit_changed" ] || ! systemctl is-active -q soma-tunnel; then systemctl restart soma-tunnel; fi
connected=0
for _ in $(seq 1 "${TUNNEL_WAIT_TRIES:-30}"); do
  connected=$(tunnel_connections)
  [ "$connected" -gt 0 ] && break
  sleep 1
done
if [ "$connected" -gt 0 ]; then
  say "ok: the tunnel is connected ($connected connections)"
else
  say 'PROBLEM: the tunnel did not connect. See the last lines with:'
  say '  sudo journalctl -u soma-tunnel -n 30 --no-pager'
  say 'It needs outgoing UDP on port 7844 over IPv6. If the log says "Unauthorized", the token is'
  say 'wrong: run this script again with --new-tunnel-token.'
  if [ -z "$TEST_CONTAINER" ]; then cloudflare=''; fi
fi

if [ -n "$cloudflare" ]; then
  begin 'Connecting Cloudflare to the databases'
  bash "$SOMA_LIB/cloudflare.sh" ${rotate:+"$rotate"}
fi

begin 'Final check'
trap - ERR
bash "$SOMA_LIB/check.sh"
