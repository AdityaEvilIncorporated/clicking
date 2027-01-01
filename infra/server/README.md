# The Mumbai database server

These scripts turn the empty Google server `soma-db` into the server described in [docs/HOSTING.md](../../docs/HOSTING.md): Postgres, backups, and the API next to them. How to put a version live is in [docs/DEPLOY.md](../../docs/DEPLOY.md). Made-up data only, until the owner runs `start-real.sh`.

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

Then create the tables, with the made-up test clinics and medicines:

```bash
infra/server/migrate.sh --seed
```

With the API on the server, it takes `CLINIC_DB_ENCRYPTION_KEY` from there. Otherwise it asks for it (hidden, the same value as the GitHub secret). Run it again, without `--seed`, whenever a new version changes the tables, **before** that version is deployed: GitHub has no way into this database.

## The first Super Admin

The tables start with no one who can sign in to the admin. Once email works (Brevo) and `migrate.sh` has run:

```bash
infra/server/first-admin.sh
```

It asks for one email address and a `yes`, and gives it the Super Admin level. Then open the admin site, enter that address, type the code from the email and set up an authenticator app. Invite a second Super Admin under **Team** straight away: nobody can reset their own authenticator.

Nobody can remove this first Super Admin or lower their level later, not even another Super Admin. The script stops once a real Super Admin has signed in. Before that it can be run again, for example after a typing mistake. It also takes the level away from the made-up Super Admin of the test data.

## Afterwards

| To do this | Run |
|---|---|
| See if everything is well | `gcloud compute ssh soma-db --project soma-518619 --zone asia-south1-a --tunnel-through-iap -- sudo soma-check` |
| Make a backup now | the same, with `sudo systemctl start soma-backup` |
| Put a backup on a new, empty server | `infra/server/restore.sh` ([what to do when the server is gone](../../docs/BACKUPS.md#the-server-is-gone-what-now)) |
| Use a new tunnel token | `infra/server/start.sh --new-tunnel-token` |
| Give the app's roles new passwords | `infra/server/start.sh --rotate-passwords` (asks for an API token) |
| Put a voice test's score into the live system | `infra/server/record-eval.sh <report.json> <clinic id>` (only stores it; the database decides whether the AI scribe may open) |
| Leave Cloudflare out for now | `infra/server/start.sh --no-cloudflare` |

Backups run at 00:17, 06:17, 12:17 and 18:17 UTC. The server installs security updates by itself and restarts at 03:00 India time when one needs it. To restore a backup, see [docs/BACKUPS.md](../../docs/BACKUPS.md).

## The API on this server

This runs the API next to the database, so that Cloudflare's $5 plan is not needed. Production works this way: see [docs/HOSTING.md](../../docs/HOSTING.md#without-the-5-plan-the-api-on-the-same-server-t-118-2026-12-24). It replaces the Hyperdrive steps above.

**Once:**

1. `infra/server/start.sh --with-api --backup-key ~/soma-backup-public.asc`. It asks for the tunnel token, but no Cloudflare API token. The server remembers the choice.
2. `infra/server/migrate.sh`, as above.
3. Make a key that only the sites and the server know: `openssl rand -hex 32`. Enter the settings on the server. It asks for each missing one at a hidden prompt, `API_PROXY_KEY` first:

   ```bash
   gcloud compute ssh soma-db --project soma-518619 --zone asia-south1-a --tunnel-through-iap -- -t sudo soma-api-settings
   ```

   Add others, such as the files key, with `sudo soma-api-settings NAME`. The names are those of `.env.example`. It refuses database addresses: the API needs no database password.
4. In the Cloudflare tunnel `soma-db`, add the public hostname `api.<our domain>` with the service `http://127.0.0.1:8787`. The API refuses every call without the key, so only our sites can use it.
5. Send the first version: `infra/server/deploy-api.sh` (below).
6. In GitHub (**Settings → Secrets and variables → Actions**), add the secret `PREVIEW_API_PROXY_KEY`, the same value as `API_PROXY_KEY` on the server, and the variable `PREVIEW_API_ORIGIN` with `https://api.<our domain>`. Then run **Actions → Deploy preview** on `dev`. It gives the sites the key and the address, leaves the Worker out, and checks both databases through the sites. Remove the variable and run it again to go back to the Worker.

The settings that must fit the preview sites (with another `PAGES_PROJECT_PREFIX`, use that instead of `clinic-os`):

| Setting | Value |
|---|---|
| `BETTER_AUTH_URL` | `https://dev.clinic-os-web.pages.dev` |
| `WEB_ORIGIN` | `https://dev.clinic-os-web.pages.dev,https://dev.clinic-os-admin.pages.dev` |
| `PUBLIC_ORIGIN` | `https://dev.clinic-os-public.pages.dev` |
| `APP_ENV` | `preview` |
| `AI_MODE` | `mock`, or `dev_synthetic` together with `GEMINI_DEV_SYNTHETIC_API_KEY` |

These are for made-up data. `start-real.sh` replaces them with the live ones.

**Every new version** (from a clean clone after `pnpm install`):

```bash
infra/server/deploy-api.sh               # --rollback goes back to the version before
```

The server runs the new version next to the old one, checks that both databases answer and that no migration is missing, and only then switches. If the new one fails, the old one comes back by itself. `.nvmrc` sets the Node version, so a Node update is a new version too.

`soma-check` then also checks the API: its health, its key, its sandbox and that it cannot sign in to the database around the pool. Its log: `sudo journalctl -u soma-api`.

## Load and isolation test

`load/run.ts` makes 12 made-up clinics work through whole visits at once. It measures how long each screen waits, searches every reply for other clinics' data, and has each clinic try to open its neighbour's visits. One foreign row fails it.

**On one computer** (needs Docker; about three minutes):

```bash
infra/server/test/container_test.py     # once: builds the image, tests the setup scripts
infra/server/load/local.py                # the API on Cloudflare's local copy
infra/server/load/local.py --on-server    # the API on the server, with crash and update (15 minutes)
```

**On the real server**, after the setup above and a preview deploy:

```bash
infra/server/migrate.sh --load-clinics          # adds the 12 clinics
read -rs BETTER_AUTH_SECRET; export BETTER_AUTH_SECRET     # paste the preview's value, press Enter
pnpm exec tsx infra/server/load/run.ts https://dev.clinic-os-web.pages.dev --seconds 60 --limit 1000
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

`infra/server/start-real.sh`, once. It shows what is on the server, makes and checks a backup, and asks for a typed sentence. Then both databases are new and empty, all keys are new, `APP_ENV` is `production`, and the data is marked as real. The order around it is in [docs/DEPLOY.md](../../docs/DEPLOY.md#the-very-first-release-from-made-up-to-real-data).

- It stops when a clinic is not known as made-up, and names it. If it is only one of your own tests, the message shows what to add.
- Stopped halfway, it goes on when it is run again. Once the data is real, it refuses.
- From then on the server refuses made-up clinics, test sign-in codes, `mock` AI, the free Google key, and versions without a release tag. `soma-check` fails if any of that is there anyway.
- `keys-file.sh` saves the two keys that a restore needs, locked with your backup key: `restore.sh --keys <file>`. Run it again whenever one of them changes.

## Files

| File | What it does |
|---|---|
| `start.sh`, `migrate.sh` | Run on the owner's computer |
| `record-eval.sh`, `tunnel.sh` | Run on the owner's computer: put a voice test's score into the live database; the private tunnel it shares with `migrate.sh` |
| `setup.sh` | Everything on the server: updates, swap, Postgres, certificate, roles, backup timer, tunnel |
| `cloudflare.sh` | Certificate, private route and four Hyperdrive configurations, at Cloudflare |
| `api.sh`, `api-release.sh`, `api-settings.sh`, `api-watch.sh` | The API on the server: its users, pool and sandbox, versions, settings, and the restart after a hang |
| `deploy-api.sh`, `build-api.mjs` | Run on the owner's computer: build a version and send it |
| `start-real.sh`, `start-real-db.sh` | From made-up to real data, once: the owner's computer and the server's part (`soma-start-real`) |
| `keys-file.sh`, `proxy-key.sh` | Run on the owner's computer: save the keys for a restore, locked; copy the sites' key for GitHub |
| `restore.sh` | Run on the owner's computer: decrypts a backup there and puts it on a new, empty server |
| `backup.sh`, `check.sh`, `migration-login.sh`, `restore-db.sh` | Installed on the server as the backup job, `soma-check`, `soma-migration-login` and `soma-restore-db` (the server's part of `restore.sh`) |
| `test/`, `load/` | Tests. Neither touches Google or Cloudflare |
