# shellcheck shell=bash
# The API on this server (T-118): its users, its database connections and its services.
# Sourced by setup.sh --with-api. The program itself arrives with deploy-api.sh.
#
#   browser > site (Cloudflare Pages) > tunnel > soma-api (127.0.0.1) > soma-pool > Postgres
#
# soma-api holds no database password. It may only use the connection pool's socket, and the pool
# signs in as the app's three roles by its system user. So the API can never be the owner role.
# shellcheck disable=SC2154 # here and SOMA_* come from setup.sh and common.sh

for user in soma-api soma-pool; do
  id "$user" >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
done
install -d -m 755 "$API_DIR" "$API_DIR/releases" "$API_DIR/node"

# The package would start its own service, on a network port.
systemctl mask -q pgbouncer.service
apt-get install -y -qq --no-install-recommends pgbouncer xz-utils >/dev/null
pool_changed='' api_changed=''
put 640 root:soma-pool "$SOMA_ETC/pool/pgbouncer.ini" <<EOF && pool_changed=yes
; Written by infra/server/api.sh. A small set of open connections that all requests share.
; A connection belongs to one transaction at a time, and the clinic is set inside it.
[databases]
control = host=/run/postgresql dbname=$CONTROL_DB user=clinic_app pool_size=8
patient = host=/run/postgresql dbname=$PATIENT_DB user=clinic_app pool_size=8
auth = host=/run/postgresql dbname=$CONTROL_DB user=clinic_auth pool_size=4
sweeper = host=/run/postgresql dbname=$PATIENT_DB user=clinic_storage_sweeper pool_size=2

[pgbouncer]
; No network port. Only the group soma-api may open the socket, so no password is needed.
listen_addr =
unix_socket_dir = /run/soma-pool
unix_socket_mode = 0660
auth_type = any
pool_mode = transaction
max_client_conn = 300
; A request that waits longer than this for a connection fails instead of piling up.
query_wait_timeout = 15
ignore_startup_parameters = extra_float_digits
log_connections = 0
log_disconnections = 0
log_stats = 0
EOF
chown root:soma-pool "$SOMA_ETC/pool" && chmod 750 "$SOMA_ETC/pool"
sql <<< "ALTER ROLE clinic_app LOGIN; ALTER ROLE clinic_auth LOGIN; ALTER ROLE clinic_storage_sweeper LOGIN;"

put 644 root:root /etc/systemd/system/soma-pool.service <<EOF && pool_changed=yes
[Unit]
Description=Database connections for the Soma API
After=postgresql@16-main.service

[Service]
Type=notify
ExecStart=/usr/sbin/pgbouncer $SOMA_ETC/pool/pgbouncer.ini
User=soma-pool
Group=soma-api
SupplementaryGroups=soma-pool
RuntimeDirectory=soma-pool
RuntimeDirectoryMode=0750
Restart=always
RestartSec=2
LimitNOFILE=2048
MemoryMax=50M
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateNetwork=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_UNIX

[Install]
WantedBy=multi-user.target
EOF

[ -s "$SOMA_ETC/api-settings.json" ] || (umask 077 && echo '{}' > "$SOMA_ETC/api-settings.json")
chmod 600 "$SOMA_ETC/api-settings.json"

api_unit() { # api_unit <current|trial> <first lines of [Service]>
  cat <<EOF
[Unit]
Description=Soma API ($1)
After=soma-pool.service network-online.target
Wants=soma-pool.service network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=$API_DIR/$1/node --max-old-space-size=192 --max-semi-space-size=16 --disable-warning=ExperimentalWarning --enable-source-maps=false $API_DIR/$1/server.mjs
Environment=NODE_ENV=production PGHOST=/run/soma-pool PGPORT=6432 PGUSER=soma-api
LoadCredential=settings:$SOMA_ETC/api-settings.json
$2
User=soma-api
TimeoutStopSec=20
MemoryHigh=300M
MemoryMax=380M
# Recordings are unencrypted in this program's memory, which must never be written to the disk.
MemorySwapMax=0
LimitCORE=0
TasksMax=64
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
InaccessiblePaths=$API_HIDDEN
PrivateTmp=yes
PrivateDevices=yes
ProtectProc=invisible
ProcSubset=pid
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
CapabilityBoundingSet=
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallFilter=~@privileged @resources
SystemCallErrorNumber=EPERM
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
# Google's metadata service hands out this server's own credentials. The API must not reach it.
IPAddressDeny=169.254.0.0/16 fd20:ce::254
EOF
}
# systemd holds the port, so requests wait while the API restarts instead of failing.
put 644 root:root /etc/systemd/system/soma-api.socket <<EOF || true
[Socket]
ListenStream=127.0.0.1:$API_PORT
Backlog=512

[Install]
WantedBy=sockets.target
EOF
{
  api_unit current 'Restart=always
RestartSec=1'
  printf '\n[Install]\nWantedBy=multi-user.target\n'
} | put 644 root:root /etc/systemd/system/soma-api.service && api_changed=yes
api_unit trial "Environment=SOMA_PORT=$API_TRIAL_PORT SOMA_SCHEDULER=off" |
  put 644 root:root /etc/systemd/system/soma-api-trial.service || true

put 644 root:root /etc/systemd/system/soma-api-watch.service <<EOF || true
[Service]
Type=oneshot
ExecStart=$SOMA_LIB/api-watch.sh
EOF
put 644 root:root /etc/systemd/system/soma-api-watch.timer <<'EOF' || true
[Unit]
Description=Restart the Soma API when it stops answering

[Timer]
OnActiveSec=30s
OnUnitActiveSec=30s
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF
ln -sf "$SOMA_LIB/api-release.sh" /usr/local/sbin/soma-api-release
ln -sf "$SOMA_LIB/api-settings.sh" /usr/local/sbin/soma-api-settings
systemctl daemon-reload
systemctl enable -q soma-pool
if [ -n "$pool_changed" ] || ! systemctl is-active -q soma-pool; then systemctl restart soma-pool; fi
if [ -e "$API_DIR/current" ]; then
  systemctl enable -q --now soma-api.socket soma-api.service soma-api-watch.timer
  if [ -n "$api_changed" ]; then systemctl restart soma-api; fi
fi
