# Deployment Guide (Owner One-Pager)

Preview deploys are started by hand: **Actions → Deploy preview → Run workflow**, on `dev` (synthetic data only). This saves GitHub minutes.
**Production deploys are owner-only** (`AGENTS.md` B §3b, `D-020`): only `AdityaEvilIncorporated` can trigger `.github/workflows/deploy-production.yml` from a `v*` release tag on `main`.

---

## 1. Cloudflare API Token (`CLOUDFLARE_API_TOKEN`)

In **Cloudflare Dashboard → My Profile → API Tokens → Create Token**:

1. Start from the **Edit Cloudflare Workers** template (or **Create Custom Token**).
2. Set these exact permissions:
   - **Account → Workers Scripts → Edit**
   - **Account → Cloudflare Pages → Edit**
   - **Account → Account Settings → Read**
   - **Account → Hyperdrive → Read** *(preview with the Mumbai server: the deploy checks that caching is off)*
   - **Zone → Workers Routes → Edit** *(only needed when binding a custom domain to `clinic-os-api`)*
3. **Account Resources:** Include → your account (`CLOUDFLARE_ACCOUNT_ID`).
4. **Zone Resources:** All zones (or your Clinic OS zone, if using Workers Routes).
5. Create the token, copy it once, and save it in **GitHub → Settings → Secrets and variables → Actions** as `CLOUDFLARE_API_TOKEN` (alongside `CLOUDFLARE_ACCOUNT_ID`).

---

## 2. GitHub Secrets Checklist

### Preview (`deploy-preview.yml` — started by hand on `dev`)
Required (workflow skips cleanly with a `::notice::` if any is missing):
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- One of the two databases below
- `CLINIC_DB_ENCRYPTION_KEY` — 32-byte base64 key (`openssl rand -base64 32`)

**Database A, the Mumbai server through Hyperdrive** ([HOSTING.md](HOSTING.md)). Used when these four repository **variables** exist. The server's setup script prints them. All four or none:
- `HYPERDRIVE_CONTROL_ID`, `HYPERDRIVE_PATIENT_ID`, `HYPERDRIVE_AUTH_ID`, `HYPERDRIVE_SWEEPER_ID`
- The secret `BETTER_AUTH_SECRET` is then required too.
- The deploy stops if a configuration has caching on, or the wrong role or database.
- GitHub can't reach this database. When a change adds a migration, run `infra/server/migrate.sh` **before** merging to `dev`.

**The API on the Mumbai server** instead of the Worker ([infra/server/README.md](../infra/server/README.md)). It wins over both databases when set:
- Variable `PREVIEW_API_ORIGIN` (`https://api.<our domain>`) and secret `PREVIEW_API_PROXY_KEY` (the same value as `API_PROXY_KEY` on the server). Only `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are needed besides.
- Only the three sites are deployed. The API's own settings and version live on the server.
- Remove the variable to go back to the Worker.

**Database B, a plain address:** the secret `PREVIEW_DATABASE_URL` — Aiven Free Postgres URL (`avnadmin` / owner URL, `?sslmode=require`; synthetic data only — workflow creates `cos_preview_control` and `cos_preview_patient` and provisions an ephemeral `clinic_app` login for the Worker)

Optional on preview (`D-031`, skipped cleanly if unset):
- `BETTER_AUTH_SECRET`
- `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, `BREVO_FROM_NAME` *(optional bootstrap email OTP credentials before `/system → Integrations` is configured; active DB config always overrides)*
- `GEMINI_DEV_SYNTHETIC_API_KEY`, `VERTEX_MODEL_ID` *(if `GEMINI_DEV_SYNTHETIC_API_KEY` is set, sets `AI_MODE=dev_synthetic`; otherwise `AI_MODE=mock`)*
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` *(optional per D-031; realtime uses Durable Objects / Postgres fallback once T-016/T-029 land)*

Files bucket (both or neither; without them, files stay in the preview database):
- Variable `PREVIEW_FILES_BUCKET` (`soma-518619-files`) and secret `PREVIEW_FILES_SA_KEY_JSON` (a key of the account `soma-files-api`)
- The deploy refuses a bucket outside `asia-south1`, or with soft delete or versioning on: deleted recordings must be gone.

The three sites call the API at `/api/…` on their own address, and a small function on each site hands the call to the Worker. The deploy ends by checking `/api/health` through every site. `BETTER_AUTH_URL`, `WEB_ORIGIN` and `PUBLIC_ORIGIN` (the address in the desk QR code) follow from the sites' names.

Optional GitHub repository **variable** (non-secret):
- `PAGES_PROJECT_PREFIX` — overrides the default `clinic-os` Pages project prefix (`<prefix>-{web,admin,public}`) if `clinic-os-*` collides globally on `*.pages.dev`.

> **Preview sign-in note (`T-009` / `T-028` / `T-036`):** Preview deploys with `AUTH_OTP_PROVIDER=none` (`test` is refused on preview and production). Sending an email OTP returns `503` until `BREVO_API_KEY` + `BREVO_FROM_EMAIL` bootstrap secrets are set or Brevo / Zoho ZeptoMail is configured in `/system → Integrations`. Never set `AUTH_OTP_PROVIDER=test` on preview.

### Production (`deploy-production.yml` — manual `workflow_dispatch` on `v*` tags on `main`)
Required:
- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
- `CONTROL_OWNER_DATABASE_URL` — Supabase `cos-control` owner URL (Session pooler port 5432, `?sslmode=require`; **never** sent to the Worker)
- `PATIENT_OWNER_DATABASE_URL` — Supabase `cos-patients` owner URL (Session pooler port 5432, `?sslmode=require`; **never** sent to the Worker)
- `CONTROL_DATABASE_URL` — Supabase `cos-control` **`clinic_app`** role URL (`?sslmode=require`)
- `DEFAULT_PATIENT_DATABASE_URL` — Supabase `cos-patients` **`clinic_app`** role URL (`?sslmode=require`)
- `AUTH_DATABASE_URL` — Supabase `cos-control` **`clinic_auth`** role URL for Better Auth (`?sslmode=require`)
- `CLINIC_DB_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`: the shared store for sign-in limits. Without both, production refuses every sign-in (T-083)

Optional / India-only production secrets (also addable later via Super Admin → Integrations, `D-031`):
- `STORAGE_SWEEPER_DATABASE_URL` — Supabase `cos-patients` **`clinic_storage_sweeper`** role URL (`?sslmode=require`; required for the 5-minute Postgres audio-fallback sweeper and GCS wipe audit hook in `apps/api/src/cron.ts`)
- `BETTER_AUTH_URL`, `WEB_ORIGIN`, `AUTH_OTP_PROVIDER`
- `BREVO_API_KEY`, `BREVO_FROM_EMAIL`, `BREVO_FROM_NAME` *(bootstrap email OTP fallback; active `/system → Integrations` DB config always wins)*
- `GCP_PROJECT_ID`, `GCP_LOCATION` (`asia-south1`), `GCP_SA_KEY_JSON`, `GCS_BUCKET`, `VERTEX_MODEL_ID`
- `AZURE_OPENAI_*`, `AWS_*`, `BEDROCK_MODEL_ID`
- `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`

> **Hard safety rules (`D-027`):** `deploy-production.yml` always sets `AI_MODE=vertex_mumbai`, **never** forwards `GEMINI_DEV_SYNTHETIC_API_KEY`, and deletes it from the production Worker if present.

Optional GitHub repository **variables** (non-secret):
- `PUBLIC_ORIGIN` — the public site's origin, `https://` and the name only. The desk QR code points patients to it; without it that page says that the link could not be loaded
- `PROD_API_URL` — production API base URL (e.g. `https://api.clinicos.in`) for the post-deploy `/health` smoke check once your custom domain is bound.
- `PAGES_PROJECT_PREFIX` — overrides the default `clinic-os` Pages project prefix (`<prefix>-{web,admin,public}`).

---

## 3. How to Deploy Production

1. Wait for the orchestrator's `msgs/to-owner/` release note confirming `dev → main` is merged and tagged (e.g. `v1.0.0`).
2. Open **GitHub → Actions → Deploy production → Run workflow**.
3. Enter the exact tag (e.g. `v1.0.0`) and click **Run workflow**.
4. Confirm the workflow verifies `github.actor == AdityaEvilIncorporated`, runs migrations on both Supabase Mumbai databases, deploys `clinic-os-api` and the 3 Pages apps (`clinic-os-web`, `clinic-os-admin`, `clinic-os-public`), and passes the smoke check.

---

## 4. How to Roll Back

### API Worker (`clinic-os-api`)
- **Cloudflare Dashboard:** Workers & Pages → `clinic-os-api` → Deployments → select the previous known-good version → **Rollback**.
- **CLI:**
  ```bash
  pnpm --filter @clinic-os/app-api exec wrangler rollback --env=""
  ```

### Frontends (`clinic-os-web`, `clinic-os-admin`, `clinic-os-public`)
- **Cloudflare Dashboard:** Workers & Pages → select project → Deployments → previous deployment → **Rollback to this deployment**.
- Or re-run **Deploy production** with the previous `v*` tag (when no destructive DB migration occurred).

### Databases
- Migrations are forward-only SQL files. To restore data from an encrypted backup, follow [BACKUPS.md](BACKUPS.md) (`infra/backup/owner-restore.sh` with your offline GPG private key).
