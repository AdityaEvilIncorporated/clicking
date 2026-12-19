#!/bin/bash
# One-time (and re-runnable) hardening + Docker install for the Oracle Cloud A1 VM.
# Target: Canonical Ubuntu 24.04 (aarch64) platform image, default user `ubuntu`.
#   sudo bash ~/clicking/infra/oracle-docker/bootstrap.sh
# Idempotent (L-013): every step checks state first, so running it twice changes nothing.
#
# Firewall: Oracle's Ubuntu images ship iptables rules (netfilter-persistent) that already
# REJECT all inbound traffic except SSH, and they protect the boot-volume iSCSI endpoints.
# Oracle says not to use UFW on these images (it can stop the VM from booting), so by
# default this script KEEPS and VERIFIES those rules instead of enabling UFW.
# USE_UFW=1 opts in to UFW anyway (only on a non-Oracle image, or if you know the risk).
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] || { echo "expects Ubuntu, found ${ID:-unknown}"; exit 1; }
DEPLOY_USER="${DEPLOY_USER:-${SUDO_USER:-ubuntu}}"
SSH_PORT=22
export DEBIAN_FRONTEND=noninteractive
say() { echo; echo "== $*"; }

say "safety: $DEPLOY_USER must already log in with an SSH key"
keys="/home/$DEPLOY_USER/.ssh/authorized_keys"
if ! grep -qE '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-|sk-)' "$keys" 2>/dev/null; then
  echo "No SSH public key in $keys. Refusing to turn password login off (you'd be locked out)."
  exit 1
fi
echo "ok: key found"

say "packages + security updates"
apt-get update -q
apt-get -y -q upgrade
apt-get install -y -q --no-install-recommends \
  ca-certificates curl gnupg git fail2ban unattended-upgrades python3 openssl

say "unattended-upgrades (automatic security patches)"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
cat >/etc/apt/apt.conf.d/52clinic-os-unattended <<'EOF'
// Security updates only; reboot at 03:30 IST (22:00 UTC) when a kernel update needs it.
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "22:00";
EOF
systemctl enable --now unattended-upgrades >/dev/null

say "SSH: key-only, no root, no passwords"
cat >/etc/ssh/sshd_config.d/00-clinic-os.conf <<EOF
# Clinic OS hardening (bootstrap.sh). 00- so it wins over cloud-init's 50- file.
Port $SSH_PORT
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PubkeyAuthentication yes
AuthenticationMethods publickey
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowAgentForwarding no
AllowUsers $DEPLOY_USER
EOF
sshd -t
systemctl reload ssh 2>/dev/null || systemctl reload sshd
passwd -l root >/dev/null
echo "ok: $(sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) ' | tr '\n' ' ')"

say "fail2ban for sshd"
cat >/etc/fail2ban/jail.d/clinic-os.local <<EOF
[sshd]
enabled = true
port = $SSH_PORT
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable fail2ban >/dev/null
systemctl restart fail2ban

say "firewall: deny all inbound except SSH"
if [ "${USE_UFW:-0}" = 1 ]; then
  apt-get install -y -q ufw
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw limit "$SSH_PORT/tcp" >/dev/null
  ufw --force enable >/dev/null
  ufw status verbose
else
  # Oracle image rules: INPUT accepts established, loopback, ICMP and tcp/22, then REJECTs the rest.
  if ! iptables -S INPUT | grep -q -- '-j REJECT'; then
    echo "WARN: INPUT has no final REJECT rule. This is not the stock Oracle image."
    echo "      Re-run with USE_UFW=1 on non-Oracle images, or restore Oracle's rules."
    exit 1
  fi
  open=$(iptables -S INPUT | grep -- '-j ACCEPT' | grep -oE -- '--dport [0-9]+' | awk '{print $2}' | sort -u | tr '\n' ' ')
  for p in $open; do
    [ "$p" = "$SSH_PORT" ] || { echo "WARN: port $p is open in iptables INPUT; only $SSH_PORT should be"; exit 1; }
  done
  echo "ok: inbound open ports: ${open:-none}; everything else REJECTed (Oracle iptables rules kept)"
fi

say "Docker Engine + compose plugin (official apt repo)"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
mkdir -p /etc/docker
if [ ! -f /etc/docker/daemon.json ]; then
  cat >/etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": true
}
EOF
  systemctl restart docker
fi
systemctl enable --now docker >/dev/null
# Note: membership of the docker group is root-equivalent. Only the deploy user gets it.
id -nG "$DEPLOY_USER" | grep -qw docker || usermod -aG docker "$DEPLOY_USER"
docker --version
docker compose version

say "done"
echo "Log out and back in (docker group), then follow RUNBOOK.md step 5."
