# The Mumbai database server

These scripts turn the empty Google server `soma-db` into the database server described in [docs/HOSTING.md](../../docs/HOSTING.md). Made-up data only, until HQ says otherwise.

No secret is shown on screen, written to a log or left in a file others can read. Every script can be run again: it changes only what is missing or different.

## Before you start

On the owner's computer:

1. Install the [Google Cloud program](https://cloud.google.com/sdk/docs/install), then run `gcloud auth login` with the account that owns the project `soma-518619`.
2. Have the public backup key ready (next section), the tunnel token, and a Cloudflare API token. The last one can come later.

### Backup key

Backups are locked with a public key. Only the private key opens them, and it never goes to the server, GitHub or a chat.

```bash
gpg --quick-gen-key "Soma backups" default default never     # asks for a passphrase
gpg --armor --export "Soma backups" > ~/soma-backup-public.asc
gpg --armor --export-secret-keys "Soma backups" > ~/soma-backup-PRIVATE.asc
```

Copy `soma-backup-PRIVATE.asc` to an encrypted USB stick kept in another place, then delete it from the computer. **If the private key and its passphrase are lost, no backup can ever be opened.**

### Tunnel token

In the Cloudflare dashboard: **Networking → Tunnels** (or **Zero Trust → Networks → Connectors**), **Create a tunnel**, type **Cloudflared**, name `soma-db`. Cloudflare then shows an install command with a long text that starts with `ey`. Don't run the command. Copy it and paste it when the script asks: the script picks out the token. Add no public hostname to the tunnel.

### Cloudflare API token

**My Profile → API Tokens → Create Token → Create Custom Token**, for this account only, ending tomorrow:

| Permission (Account) | Level |
|---|---|
| Hyperdrive | Edit |
| SSL and Certificates | Edit |
| Connectivity Directory | Admin (or Edit) |
| Cloudflare Tunnel | Read |

Cloudflare's documentation names these permissions, but nobody has tried this exact set yet. If one is missing, the script stops with Cloudflare's own message, and it can be run again. Delete the token in the dashboard afterwards: the script uses it once and does not store it. It is a different token from the one GitHub deploys with.

## Set up the server

From this repository:

```bash
infra/server/start.sh --backup-key ~/soma-backup-public.asc
```

It blocks project-wide SSH keys, copies the scripts and starts them on the server. They ask for the tunnel token and the API token at hidden prompts, and end with a list of `PASS`, `FAIL` and `TODO` lines. The first run also installs updates and takes several minutes.

At the end it prints four lines such as `HYPERDRIVE_CONTROL_ID=…`. These are not secret. Add them in **GitHub → Settings → Secrets and variables → Actions → Variables**.

Then create the tables, with the made-up test clinics:

```bash
infra/server/migrate.sh --seed
```

It asks for `CLINIC_DB_ENCRYPTION_KEY` (hidden, the same value as the GitHub secret). Run it again, without `--seed`, whenever a new version changes the tables, **before** that version is deployed: GitHub has no way into this database.

## Afterwards

| To do this | Run |
|---|---|
| See if everything is well | `gcloud compute ssh soma-db --project soma-518619 --zone asia-south1-a --tunnel-through-iap -- sudo soma-check` |
| Make a backup now | the same, with `sudo systemctl start soma-backup` |
| Use a new tunnel token | `infra/server/start.sh --new-tunnel-token` |
| Give the app's roles new passwords | `infra/server/start.sh --rotate-passwords` (asks for an API token) |
| Leave Cloudflare out for now | `infra/server/start.sh --no-cloudflare` |

Backups run at 00:17, 06:17, 12:17 and 18:17 UTC. The server installs security updates by itself and restarts at 03:00 India time when one needs it. To restore a backup, see [docs/BACKUPS.md](../../docs/BACKUPS.md).

## Load and isolation test

`load/run.ts` makes 12 made-up clinics work through whole visits at once. It measures how long each screen waits, searches every reply for other clinics' data, and has each clinic try to open its neighbour's visits. One foreign row fails it.

**On one computer** (needs Docker; about three minutes):

```bash
infra/server/test/container_test.py     # once: builds the image, tests the setup scripts
infra/server/load/local.py
```

**On the real server**, after the setup above and a preview deploy:

```bash
infra/server/migrate.sh --load-clinics          # adds the 12 clinics
read -rs BETTER_AUTH_SECRET; export BETTER_AUTH_SECRET     # paste the preview's value, press Enter
pnpm exec tsx infra/server/load/run.ts https://dev.clinic-os-web.pages.dev --seconds 60
```

While it runs, start a backup and watch the memory in a second window:

```bash
gcloud compute ssh soma-db --project soma-518619 --zone asia-south1-a --tunnel-through-iap -- \
  'sudo systemctl start --no-block soma-backup; for i in $(seq 12); do free -m | sed -n 2,3p; sleep 5; done; cat /proc/pressure/memory'
```

Then read, for that minute, in the Cloudflare dashboard: **Workers → clinic-os-api-preview → Metrics** (CPU time per call, P50 and P99) and **Hyperdrive → each configuration → Metrics** (queries, errors). Write them into `docs/HOSTING.md`.

One such minute uses a large part of the free plan's 100,000 queries a day. After that, the preview answers with errors until midnight UTC (05:30 in India). So run it once, late in the evening.

`load/clinics.json` holds the made-up clinics' sign-in sessions for two days. It is not committed. Delete it when finished.

## Before the first real patient

The made-up clinics, their sign-in sessions and a guessable history must go. Empty both databases, then set up and migrate again **without** `--seed`:

```bash
gcloud compute ssh soma-db --project soma-518619 --zone asia-south1-a --tunnel-through-iap -- \
  'cd / && sudo -u postgres dropdb --force soma_control && sudo -u postgres dropdb --force soma_patient'
infra/server/start.sh --rotate-passwords
infra/server/migrate.sh
```

Change `CLINIC_DB_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET` at the same time. HQ decides when.

## Files

| File | What it does |
|---|---|
| `start.sh`, `migrate.sh` | Run on the owner's computer |
| `setup.sh` | Everything on the server: updates, swap, Postgres, certificate, roles, backup timer, tunnel |
| `cloudflare.sh` | Certificate, private route and four Hyperdrive configurations, at Cloudflare |
| `backup.sh`, `check.sh`, `migration-login.sh` | Installed on the server as the backup job, `soma-check` and `soma-migration-login` |
| `test/`, `load/` | Tests. Neither touches Google or Cloudflare |
