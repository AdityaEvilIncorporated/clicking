# Accounts and services (NO SECRETS HERE). Plan v4, no credit card anywhere (D-023 to D-027)

**D-031 (2026-12-20):** only the bootstrap accounts are needed now. Everything else is added later in Super Admin → System → Integrations (T-028), with no code change.
- **Needed now (testing, synthetic data):** Google AI Studio API key; one Postgres for preview (Aiven Free or one Supabase project); Cloudflare (Pages + Workers). Bootstrap secrets: DB URL(s), CLINIC_DB_ENCRYPTION_KEY, BETTER_AUTH_SECRET, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
- **Needed before real patients:** Supabase Mumbai ×2 (prod), an India AI provider (Vertex asia-south1 or Azure + Bedrock India), an India backup target, BACKUP_GPG_PUBLIC_KEY.
- **Optional, any time via the form:** Upstash, GCS, Meta WhatsApp, an email OTP sender.


| Service | Purpose | Needed by | Card? | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI, backup runner | — | no | — | — | ✅ |
| **Supabase Free, South Asia (Mumbai)** project `cos-control` | control plane DB (zero PHI), plain Postgres only | T-018/T-017 | no | CONTROL_DATABASE_URL, CONTROL_OWNER_DATABASE_URL, AUTH_DATABASE_URL | GitHub + Worker secrets | ✅ |
| **Supabase Free, South Asia (Mumbai)** project `cos-patients` | shared patient DB | T-018/T-017 | no | DEFAULT_PATIENT_DATABASE_URL, PATIENT_OWNER_DATABASE_URL, STORAGE_SWEEPER_DATABASE_URL | GitHub + Worker secrets | ✅ |
| **Aiven Free PostgreSQL** `cos-db-preview` (Asia Pacific) | preview/test DB, synthetic data only | T-017 | no | PREVIEW_DATABASE_URL | GitHub secrets | ✅ |
| **Upstash Redis Free** (Mumbai, ap-south-1) | realtime | T-015/T-016 | no | UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN | GitHub + Worker secrets | ✅ |
| **Cloudflare** (Pages + Workers, free) | frontends + API | T-017 | no | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID | GitHub secrets | ✅ |
| **Google Cloud India, UPI prepaid** (Country India, INR, Manual Payments; AI Pro credits; ₹800 budget alert) | Vertex AI asia-south1 + GCS asia-south1 (signatures, Rx PDFs, backups) | T-012/T-015/T-019 | no (UPI) | GCP_PROJECT_ID, GCP_LOCATION, GCP_SA_KEY_JSON, GCS_BUCKET, VERTEX_MODEL_ID | GitHub + Worker secrets | ⏳ |
| Owner-generated keys (no account) | patient_db_url encryption, backup encryption, auth | T-018/T-015/T-009 | — | CLINIC_DB_ENCRYPTION_KEY, BACKUP_GPG_PUBLIC_KEY, BETTER_AUTH_SECRET, BETTER_AUTH_URL, AUTH_DATABASE_URL (clinic_auth login on cos-control), WEB_ORIGIN | GitHub + Worker secrets (GPG private key offline with owner) | ⏳ |
| **Brevo Transactional Email** | bootstrap email OTP (300/day free, no card; overridable in `/system → Integrations`) | T-036 | no | BREVO_API_KEY, BREVO_FROM_EMAIL, BREVO_FROM_NAME | GitHub + Worker secrets/vars (or `/system → Integrations`) | ⏳ `BREVO_API_KEY` ✅; verify phone + `BREVO_FROM_EMAIL` |
| **Google Cloud, paid Gemini for one or two clinics** (`global` address, can be outside India) | the scribe of clinics switched on in admin, after the setup list there | T-095 | no (UPI) | GOOGLE_SCRIBE_PROJECT_ID, GOOGLE_SCRIBE_SA_KEY_JSON, GOOGLE_SCRIBE_MODEL_ID | API server settings, entered by the owner; the AI Studio key must not be on that server | ⏳ off |
| Google AI Studio (dev only) | `AI_MODE=dev_synthetic`, synthetic audio only | T-019 | no | GEMINI_DEV_SYNTHETIC_API_KEY | local .env / GitHub secret (never Worker prod) | ✅ in GitHub secret (local `.env` optional) |
| Meta WhatsApp Cloud API | Rx delivery + OTP (after `wa.me` pilot week 1) | M3 | no (UPI/NetBanking) | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification |
| NRCeS / SNOMED CT India | drug master | T-008 import | no | — | — | ⏳ register |
| Azure OpenAI centralindia / AWS Bedrock India | India-only fallbacks | later, optional | check | AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_REGION, AZURE_OPENAI_KEY, AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT, AZURE_OPENAI_API_VERSION, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, BEDROCK_MODEL_ID | secrets | later |
| ~~Oracle Cloud, Cloudflare R2~~ | removed (D-023) | — | — | — | — | ❌ |

Backups (T-064, D-025, D-030):
- The backups are made on the Mumbai server, where `backup_reader` has no password (T-063, T-064). No longer used, the owner can delete these GitHub secrets: **BACKUP_CONTROL_DATABASE_URL**, **BACKUP_PATIENT_DATABASE_URL**, and the variable `BACKUP_TARGET`.
- `BACKUP_GPG_PUBLIC_KEY`: a GitHub repository **variable** (it is public). Setting it turns on the daily check `backup-check.yml`, which signs in to Google without a key as `soma-backup-check`. Keep the private key and its passphrase offline; restore with `infra/server/restore.sh` (docs/BACKUPS.md).
- `GCS_BUCKET` (files, not backups) must be in **asia-south1**. The backups bucket is `soma-518619-backups`: the server may only add to it, and it deletes files after 30 days.
- T-018: Worker secrets `CONTROL_DATABASE_URL` and `DEFAULT_PATIENT_DATABASE_URL` are **clinic_app** URLs (never the owner); migrations/seed/drug import use the owner URLs `CONTROL_OWNER_DATABASE_URL` / `PATIENT_OWNER_DATABASE_URL` (GitHub secrets for the deploy workflow, never Worker env). `CLINIC_DB_ENCRYPTION_KEY` (`openssl rand -base64 32`) goes to the Worker and to the migrate step (it installs the mirror-signing key in each patient DB); changing it later means re-encrypting BYO URLs and re-running migrate.
- T-020/T-029: Worker secret `STORAGE_SWEEPER_DATABASE_URL` = the shared patient DB as **clinic_storage_sweeper** (created NOLOGIN by patient 0010; owner runs `ALTER ROLE clinic_storage_sweeper LOGIN PASSWORD '…'` once, from a password manager, never in chat). The audio sweeper cron uses it to list/delete raw audio in the Postgres storage fallback (no ciphertext reads) and to audit wipes via `dk_ambient_scribe_record_sweep`. Without it the cron still deletes GCS audio but cannot audit (markers kept, retried) and cannot sweep the Postgres fallback.
- T-063 preview on the Mumbai server. Repository variables, not secret: `HYPERDRIVE_CONTROL_ID`, `HYPERDRIVE_PATIENT_ID`, `HYPERDRIVE_AUTH_ID`, `HYPERDRIVE_SWEEPER_ID`, `PREVIEW_FILES_BUCKET`, `PUBLIC_ORIGIN` (the public site's address, used in the desk QR). Repository secret: `PREVIEW_FILES_SA_KEY_JSON`, entered by the owner. For the API on that server instead of the Worker: variable `PREVIEW_API_ORIGIN` and secret `PREVIEW_API_PROXY_KEY`, the same value as `API_PROXY_KEY` in the server's own settings.
