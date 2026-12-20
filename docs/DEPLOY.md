# Deployment Guide (Owner One-Pager)

Preview deploys run automatically on every push to `dev` (synthetic data only).
**Production deploys are owner-only** (`AGENTS.md` B §3b, `D-020`): only `AdityaEvilIncorporated` can trigger `.github/workflows/deploy-production.yml` from a `v*` release tag on `main`.

---

## 1. Cloudflare API Token (`CLOUDFLARE_API_TOKEN`)

In **Cloudflare Dashboard → My Profile → API Tokens → Create Token**:

1. Start from the **Edit Cloudflare Workers** template (or **Create Custom Token**).
2. Set these exact permissions:
   - **Account → Workers Scripts → Edit**
   - **Account → Cloudflare Pages → Edit**
   - **Account → Account Settings → Read**
   - **Zone → Workers Routes → Edit** *(only needed when binding a custom domain to `clinic-os-api`)*
3. **Account Resources:** Include → your account (`CLOUDFLARE_ACCOUNT_ID`).
4. **Zone Resources:** All zones (or your Clinic OS zone, if using Workers Routes).
5. Create the token, copy it once, and save it in **GitHub → Settings → Secrets and variables → Actions** as `CLOUDFLARE_API_TOKEN` (alongside `CLOUDFLARE_ACCOUNT_ID`).

---

## 2. GitHub Secrets Checklist

### Preview (`deploy-preview.yml` — runs on push to `dev`)
Required (workflow skips cleanly with a `::notice::` if any is missing):
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `PREVIEW_DATABASE_URL` — Aiven Free Postgres URL (`avnadmin` / owner URL, `?sslmode=require`; synthetic data only — workflow creates `cos_preview_control` and `cos_preview_patient` and provisions an ephemeral `clinic_app` login for the Worker)
- `CLINIC_DB_ENCRYPTION_KEY` — 32-byte base64 key (`openssl rand -base64 32`)

Optional on preview (`D-031`, skipped cleanly if unset):
- `BETTER_AUTH_SECRET`
- `GEMINI_DEV_SYNTHETIC_API_KEY`, `VERTEX_MODEL_ID` *(if `GEMINI_DEV_SYNTHETIC_API_KEY` is set, sets `AI_MODE=dev_synthetic`; otherwise `AI_MODE=mock`)*
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` *(optional per D-031; realtime uses Durable Objects / Postgres fallback once T-016/T-029 land)*

> **Preview sign-in note (`T-009`):** Preview deploys with `AUTH_OTP_PROVIDER=none` (`test` is refused on preview and production). Sending an email OTP returns `503` until a Mumbai mail provider is shortlisted (`T-028`) and signed up by the owner. Never set `AUTH_OTP_PROVIDER=test` on preview.

### Production (`deploy-production.yml` — manual `workflow_dispatch` on `v*` tags on `main`)
Required:
- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
- `CONTROL_OWNER_DATABASE_URL` — Supabase `cos-control` owner URL (Session pooler port 5432, `?sslmode=require`; **never** sent to the Worker)
- `PATIENT_OWNER_DATABASE_URL` — Supabase `cos-patients` owner URL (Session pooler port 5432, `?sslmode=require`; **never** sent to the Worker)
- `CONTROL_DATABASE_URL` — Supabase `cos-control` **`clinic_app`** role URL (`?sslmode=require`)
- `DEFAULT_PATIENT_DATABASE_URL` — Supabase `cos-patients` **`clinic_app`** role URL (`?sslmode=require`)
- `AUTH_DATABASE_URL` — Supabase `cos-control` **`clinic_auth`** role URL for Better Auth (`?sslmode=require`)
- `CLINIC_DB_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`

Optional / India-only production secrets (also addable later via Super Admin → Integrations, `D-031`):
- `BETTER_AUTH_URL`, `WEB_ORIGIN`, `AUTH_OTP_PROVIDER`
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`
- `GCP_PROJECT_ID`, `GCP_LOCATION` (`asia-south1`), `GCP_SA_KEY_JSON`, `GCS_BUCKET`, `VERTEX_MODEL_ID`
- `AZURE_OPENAI_*`, `AWS_*`, `BEDROCK_MODEL_ID`
- `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`

> **Hard safety rules (`D-027`):** `deploy-production.yml` always sets `AI_MODE=vertex_mumbai`, **never** forwards `GEMINI_DEV_SYNTHETIC_API_KEY`, and deletes it from the production Worker if present.

Optional GitHub repository **variable** (non-secret):
- `PROD_API_URL` — production API base URL (e.g. `https://api.clinicos.in`) for the post-deploy `/health` smoke check once your custom domain is bound.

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
