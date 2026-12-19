# Accounts and services (NO SECRETS HERE). Plan v4, no credit card anywhere (D-023 to D-027)

| Service | Purpose | Needed by | Card? | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI, backup runner | — | no | — | — | ✅ |
| **Supabase Free, South Asia (Mumbai)** project `cos-control` | control plane DB (zero PHI), plain Postgres only | T-018/T-017 | no | CONTROL_DATABASE_URL | GitHub + Worker secrets | ⏳ |
| **Supabase Free, South Asia (Mumbai)** project `cos-patients` | shared patient DB | T-018/T-017 | no | DEFAULT_PATIENT_DATABASE_URL | GitHub + Worker secrets | ⏳ |
| **Aiven Free PostgreSQL** `cos-db-preview` (Asia Pacific) | preview/test DB, synthetic data only | T-017 | no | PREVIEW_DATABASE_URL | GitHub secrets | ⏳ |
| **Upstash Redis Free** (Mumbai, ap-south-1) | realtime | T-015/T-016 | no | UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN | GitHub + Worker secrets | ⏳ |
| **Cloudflare** (Pages + Workers, free) | frontends + API | T-017 | no | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID | GitHub secrets | ⏳ |
| **Google Cloud India, UPI prepaid** (Country India, INR, Manual Payments; AI Pro credits; ₹800 budget alert) | Vertex AI asia-south1 + GCS asia-south1 (signatures, Rx PDFs, backups) | T-012/T-015/T-019 | no (UPI) | GCP_PROJECT_ID, GCP_SA_KEY_JSON, GCS_BUCKET, VERTEX_MODEL_ID | GitHub + Worker secrets | ⏳ |
| Owner-generated keys (no account) | patient_db_url encryption, backup encryption, auth | T-018/T-015/T-009 | — | CLINIC_DB_ENCRYPTION_KEY, BACKUP_GPG_PUBLIC_KEY, BETTER_AUTH_SECRET, BETTER_AUTH_URL | GitHub + Worker secrets (GPG private key offline with owner) | ⏳ |
| Google AI Studio (dev only) | `AI_MODE=dev_synthetic`, synthetic audio only | T-019 | no | GEMINI_DEV_SYNTHETIC_API_KEY | local .env / GitHub secret (never Worker prod) | optional |
| Meta WhatsApp Cloud API | Rx delivery + OTP (after `wa.me` pilot week 1) | M3 | no (UPI/NetBanking) | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification |
| NRCeS / SNOMED CT India | drug master | T-008 import | no | — | — | ⏳ register |
| Azure OpenAI centralindia / AWS Bedrock India | India-only fallbacks | later, optional | check | AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_KEY, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY | secrets | later |
| ~~Oracle Cloud, Cloudflare R2~~ | removed (D-023) | — | — | — | — | ❌ |
