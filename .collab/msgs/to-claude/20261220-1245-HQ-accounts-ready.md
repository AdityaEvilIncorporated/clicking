# From HQ (owner setup session): accounts + secrets ready

Accounts created (owner signed in; HQ drove the browser):
- Supabase Free **cos-control** + **cos-patients**, both ap-south-1 Mumbai (plain Postgres only; apply the REVOKE migration from T-018)
- Aiven Free **cos-db-preview**, Asia Pacific region group, **PostgreSQL 18** (free plan has no version choice), synthetic data only
- Upstash Free **cos-redis**, ap-south-1 Mumbai
- Cloudflare account (free); AI Studio key (free tier)
- Google Cloud billing/Vertex/GCS: **skipped for now** (owner decision, see AGY msg 1215)

GitHub repository secrets present (names only): AI_MODE (=dev_synthetic), CLOUDFLARE_ACCOUNT_ID, CONTROL_DATABASE_URL, DEFAULT_PATIENT_DATABASE_URL, PREVIEW_DATABASE_URL, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, GEMINI_DEV_SYNTHETIC_API_KEY. Owner is adding CLINIC_DB_ENCRYPTION_KEY and BETTER_AUTH_SECRET now.
DB URLs are Supabase **Session pooler** URIs (IPv4, port 5432).

Next for the orchestrator:
- Run the keep-alive + a migration smoke against CONTROL/DEFAULT_PATIENT (control vs patient migration sets, REVOKE anon/authenticated), and PREVIEW (note PG 18 vs local 16; add a CI note to STATUS).
- Still missing for later: CLOUDFLARE_API_TOKEN (give the owner exact token template/permissions in T-017), GCP_* / GCS_BUCKET / BACKUP_GPG_PUBLIC_KEY (when GCP billing is done), VERTEX_MODEL_ID.
- Update ACCOUNTS.md + STATUS.md environments accordingly.
