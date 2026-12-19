# Runbook: Clinic OS on Oracle Cloud India (T-013)

One Oracle Cloud **Always Free A1** VM (2 OCPU, 12 GB, arm64) in **Mumbai `ap-mumbai-1`** (or Hyderabad `ap-hyderabad-1`) runs Postgres 16 + PgBouncer + Redis + the API in Docker. WAL-G ships encrypted backups to Cloudflare R2. The only way in from the internet is a Cloudflare Tunnel (outbound from the VM). No database port is ever public.

```
internet ──► Cloudflare (WAF, TLS) ◄── tunnel (outbound) ── cloudflared ──► api:8787
                                                                              │ backend network (internal, no internet)
                                                              pgbouncer:6432 ─┼─ redis:6379
                                                                     │
                                                               postgres:5432 ──► R2 (WAL-G: WAL every ≤60 s + daily base backup, encrypted)
```

**Who does what.** Steps marked **OWNER** need you (accounts, payment, secrets). Everything else is a command you paste. Commands marked **Mac (adi)** run in Terminal on your Mac; **server** commands run over SSH on the VM.

**Secrets rule.** Secrets go only into `infra/oracle-docker/.env` (and optionally `api.env`) on the server, typed by you, mode `600`. Never in git, chat, or screenshots. Keep `WALG_LIBSODIUM_KEY` in your password manager too: **without it the backups cannot be decrypted**.

---

## 1. OWNER: Oracle account

1. Sign up at Oracle Cloud with **home region India West (Mumbai)** (or India South (Hyderabad)). The home region can't be changed later.
2. Upgrade the account to **Pay As You Go** (Billing → Upgrade). Always Free resources stay ₹0, and PAYG stops Oracle reclaiming an idle VM.
3. Billing → Budgets → create a budget of **₹100/month** with an email alert at 100%.

## 2. Mac (adi): create the SSH key

```bash
ssh-keygen -t ed25519 -a 100 -f ~/.ssh/clinicos_oracle -C "adi clinicos-oracle"
# choose a passphrase when asked (store it in your password manager)
pbcopy < ~/.ssh/clinicos_oracle.pub      # public key is now on the clipboard
```

The private key `~/.ssh/clinicos_oracle` never leaves your Mac.

## 3. OWNER: create the VM (Oracle console)

Compute → Instances → **Create instance**:

| Field | Value |
|---|---|
| Name | `clinicos-1` |
| Image | **Canonical Ubuntu 24.04** (not "Minimal"), aarch64 |
| Shape | **VM.Standard.A1.Flex**, 2 OCPU, 12 GB memory |
| Networking | create a new VCN + public subnet, **assign a public IPv4 address** |
| SSH keys | **Paste public keys** → paste the clipboard from step 2 |
| Boot volume | 100 GB (Always Free allows 200 GB total) |

If Mumbai says "Out of capacity" for A1, retry later or try another availability domain.

Then lock the cloud firewall: Networking → Virtual cloud networks → your VCN → Security Lists → Default → **Ingress rules**: keep only **TCP 22** (better: source = your home IP `/32` instead of `0.0.0.0/0`). Delete any other ingress rule. No 80/443 is needed: the tunnel is outbound.

Copy the instance's **public IP**.

## 4. Mac (adi): first login

```bash
cat >> ~/.ssh/config <<'EOF'

Host clinicos
  HostName <PUBLIC_IP>
  User ubuntu
  IdentityFile ~/.ssh/clinicos_oracle
  IdentitiesOnly yes
EOF
nano ~/.ssh/config        # replace <PUBLIC_IP> with the real IP, save
ssh clinicos              # type "yes" to trust the host the first time
```

## 5. Server: get the code (read-only deploy key)

```bash
ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N "" -C "clinicos-1 deploy (read-only)"
cat ~/.ssh/github_deploy.pub
```

**OWNER:** GitHub → the `clicking` repo → Settings → Deploy keys → **Add deploy key**, title `clinicos-1`, paste the line, leave **Allow write access unchecked**.

```bash
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/github_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config
git clone --branch dev git@github.com:AdityaEvilIncorporated/clicking.git ~/clicking
```

## 6. Server: harden the OS + install Docker

```bash
sudo bash ~/clicking/infra/oracle-docker/bootstrap.sh
exit                      # log out so the docker group applies
```

`bootstrap.sh` is safe to run again. It: applies updates and turns on **unattended-upgrades** (security patches, reboot at 03:30 IST if needed); makes SSH **key-only** with root and password login off (it refuses if your key isn't installed, so you can't lock yourself out); enables **fail2ban** for SSH; checks the firewall denies all inbound except SSH; installs Docker Engine + compose.

**Firewall note.** Oracle says not to use UFW on its Ubuntu images: UFW can stop the VM booting, because the image's own iptables rules protect the boot-volume connection. The Oracle image already rejects all inbound except SSH, so `bootstrap.sh` keeps and verifies those rules instead of enabling UFW. Defence in depth comes from the VCN security list (step 3) and from publishing no container ports. (`USE_UFW=1` exists only for non-Oracle images.)

Check from the Mac that passwords are refused:

```bash
ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password ubuntu@<PUBLIC_IP>
# expected: "Permission denied (publickey)."
```

## 7. OWNER: Cloudflare (R2 for backups + Tunnel)

**R2 backup bucket**
1. Cloudflare dashboard → R2 → **Create bucket** `clinicos-pg-backups`, location hint **Asia-Pacific**. (Separate from the app's file bucket.)
2. R2 → **Manage API tokens** → Create → permission **Object Read & Write**, **apply to the `clinicos-pg-backups` bucket only**. Copy the **Access Key ID**, **Secret Access Key** and the **S3 endpoint** (`https://<account-id>.r2.cloudflarestorage.com`) straight into the server `.env` in step 8, nowhere else.
3. (Recommended) Bucket → Settings → Object lifecycle: none needed (WAL-G deletes old backups itself, keeping 7 days of full backups).

**Tunnel**
1. Zero Trust → Networks → **Tunnels** → Create a tunnel → **Cloudflared** → name `clinicos-1`.
2. On "Install and run connector" choose **Docker** and copy **only the token** (the long string after `--token`) into `.env` as `CLOUDFLARE_TUNNEL_TOKEN`. Don't run the command it shows.
3. **Public hostname**: subdomain `api`, your domain, service **HTTP** → `api:8787`. Save.
4. (Recommended) Security → WAF: add a rate-limiting rule for `api.<domain>`.

## 8. Server: write the secrets file

```bash
cd ~/clicking/infra/oracle-docker
cp .env.example .env && chmod 600 .env
for n in POSTGRES_PASSWORD APP_DB_PASSWORD AUTH_DB_PASSWORD REDIS_PASSWORD WALG_LIBSODIUM_KEY; do echo "$n=$(openssl rand -hex 32)"; done
nano .env
```

Paste the five generated lines into `.env` (and copy `WALG_LIBSODIUM_KEY`'s value into your password manager **now**). Then fill:

```
COMPOSE_PROFILES=tunnel
WALG_S3_PREFIX=s3://clinicos-pg-backups/pg
WALG_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
WALG_S3_ACCESS_KEY_ID=<from step 7>
WALG_S3_SECRET_ACCESS_KEY=<from step 7>
CLOUDFLARE_TUNNEL_TOKEN=<from step 7>
```

Clear the terminal afterwards (`clear`). Check it (prints names only):

```bash
scripts/preflight.sh
```

Other API settings (`BETTER_AUTH_SECRET`, `S3_*` for the app's file bucket, `GCP_*`, `WA_*`) go in `infra/oracle-docker/api.env` (same format, `chmod 600`) when those features land. Names are in the repo-root `.env.example`.

## 9. Server: deploy

```bash
~/clicking/infra/oracle-docker/scripts/deploy.sh
```

It pulls `dev`, runs preflight, builds the images natively on arm64 (first build ≈5–10 min), starts Postgres/PgBouncer/Redis, sets the `clinic_app` / `clinic_auth` passwords from `.env` (`scripts/sync-roles.sh`), applies the `packages/db` migrations as the `postgres` superuser (`scripts/migrate.sh`, a throwaway Node container; never through PgBouncer), then starts the rest and waits for every healthcheck. Then:

```bash
cd ~/clicking/infra/oracle-docker
docker compose ps                                  # all "healthy"
docker compose logs --tail 20 cloudflared          # "Registered tunnel connection"
docker compose exec walg-backup wal-g backup-list  # first base backup appears within a minute
```

From the Mac: `curl https://api.<your-domain>/health` → `{"ok":true}`.

Prove nothing is exposed (server): `sudo ss -tlnp` shows only `:22` (and `127.0.0.53` DNS) on the host.

**Roles.** The API connects as `clinic_app` (`DATABASE_URL`) and Better Auth as `clinic_auth` (`AUTH_DATABASE_URL`), both through PgBouncer, both without superuser or BYPASSRLS (roles defined by `packages/db` migration 0001). To rotate one, change it in `.env` and run `scripts/deploy.sh` again.

## 10. Update / roll back

```bash
~/clicking/infra/oracle-docker/scripts/deploy.sh                    # latest dev (later: main)
DEPLOY_REF=<commit-sha> ~/clicking/infra/oracle-docker/scripts/deploy.sh   # roll back to a commit
```

Before a risky change take a backup: `~/clicking/infra/oracle-docker/scripts/backup-now.sh`.

Upgrading an image (Postgres patch, Redis, PgBouncer, cloudflared, WAL-G): change the exact version in `docker-compose.yml` (and the WAL-G URLs + sha256 sums in `postgres/Dockerfile`) in a PR, let CI pass, then deploy. **Never** change the Postgres major version (16) this way.

## 11. Backups and the monthly restore drill

- **Continuous:** Postgres hands every finished WAL segment to WAL-G (`archive_timeout=60`, so at most ~1 minute of writes is at risk). Encrypted with libsodium before upload, zstd-compressed.
- **Daily:** `walg-backup` takes a full base backup at **02:30 IST** and keeps the newest **7** (`BACKUP_RETAIN_FULL`).
- **Monthly drill** (MASTER-PLAN §7.4): restores the latest backup + WAL into a scratch container with its own volume, checks the database, and proves WAL replay with a marker row (`ops.restore_drill`, no patient data). The live database is not touched beyond that one row.

```bash
~/clicking/infra/oracle-docker/scripts/restore-drill.sh      # ends with "restore-drill: PASS"
```

Automate it on the 1st of each month at 04:30 IST:

```bash
( crontab -l 2>/dev/null; echo '0 23 1 * * $HOME/clicking/infra/oracle-docker/scripts/restore-drill.sh >> $HOME/restore-drill.log 2>&1' ) | crontab -
```

Check `~/restore-drill.log` monthly. A FAIL means backups are broken: fix before anything else.

## 12. Disaster recovery (VM lost, or data volume destroyed)

1. Steps 3–6 on a new VM, then step 8 with **the same** `WALG_*` values (from your password manager). New database passwords are fine.
2. Server:

```bash
cd ~/clicking/infra/oracle-docker
docker compose build
scripts/restore-to-live.sh                       # type "restore" when asked
# point in time instead of latest:
# RECOVERY_TARGET_TIME='2027-01-05 10:30:00+05:30' scripts/restore-to-live.sh
```

It refuses to run if the data volume already holds a database. It fetches the latest base backup, replays WAL, promotes, sets the app role passwords from this server's `.env`, starts the stack and takes a fresh base backup. The old server's `POSTGRES_PASSWORD` comes back with the data: if yours differs, set it with `docker compose exec postgres psql -U postgres -c "\password postgres"`.

3. Re-point the tunnel only if you made a new one (otherwise the same token just reconnects).

## 13. Troubleshooting

| Symptom | Check |
|---|---|
| `preflight: missing X` | `.env` line missing or empty. Names in `.env.example`. |
| Postgres logs `walg-archive: WALG_S3_PREFIX is not set` / disk filling | WAL can't reach R2, so Postgres keeps it locally. Check `WALG_*` values and `docker compose logs postgres`. |
| `restore-drill: FAIL: WAL archiving is behind` | same as above. |
| Drill fails with "insufficient parameter settings" | Live `max_connections` (etc.) was raised above the drill's defaults. Raise them in `postgres/restore-drill-inner.sh` too (L-025). |
| Containers can't reach the internet after a reboot | `sudo iptables -S FORWARD`: Docker's `DOCKER-FORWARD` jump must come before Oracle's `REJECT`. `sudo systemctl restart docker` re-inserts it. |
| Locked out of SSH | Oracle console → instance → **Console connection** (Cloud Shell). |
| A1 capacity error | Retry later / another AD; PAYG accounts get capacity more easily. |

## What is where

| File | Purpose |
|---|---|
| `docker-compose.yml` | production stack (no published ports; exact image versions) |
| `docker-compose.ci.yml` | CI/local override: throwaway S3 server so backups + drill run with no cloud |
| `postgres/` | Postgres 16.16 + WAL-G 3.0.11 image, role-login init, archive/backup/drill scripts |
| `bootstrap.sh` | OS hardening + Docker (idempotent) |
| `scripts/preflight.sh` | checks `.env` (names only) + compose static checks |
| `scripts/deploy.sh` | pull, build, sync roles, migrate, up, wait healthy |
| `scripts/sync-roles.sh` | `clinic_app` / `clinic_auth` login passwords from `.env` |
| `scripts/migrate.sh` | `packages/db` migrations as the superuser |
| `scripts/backup-now.sh` | base backup on demand |
| `scripts/restore-drill.sh` | monthly drill into a scratch container |
| `scripts/restore-to-live.sh` | disaster recovery onto an empty volume |
| `scripts/ci-check.sh` | the CI job, also runnable on any machine with Docker |
| `scripts/check-compose.py` | static rules: no ports, internal backend, pinned images |
