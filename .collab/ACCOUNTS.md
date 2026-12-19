# Accounts and services (NO SECRETS HERE). Plan v3, zero credit card (D-018)

| Service | Purpose | Needed by | Card? | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI, backups runner | — | no | — | — | ✅ |
| **Aiven Free PostgreSQL** (India region only, else Supabase Free Mumbai as plain Postgres, D-019) | production DB (+ a second free DB for preview) | T-015/T-017 | no | DATABASE_URL, PREVIEW_DATABASE_URL | GitHub secrets + Worker secrets | ⏳ |
| **Upstash Redis Free** (region Mumbai) | realtime / cache | T-015 | no | UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN (or REDIS_URL) | GitHub + Worker secrets | ⏳ |
| **Cloudflare** (Pages + Workers, free) | frontends + API | T-017 | no | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID | GitHub secrets | ⏳ |
| **Google Cloud India, UPI prepaid** (Country India, INR, Manual Payments) | Vertex AI asia-south1 + GCS asia-south1 (files + encrypted backups) | T-012/T-015 | no (UPI) | GCP_PROJECT_ID, GCP_SA_KEY_JSON, GCS_BUCKET, BACKUP_ENCRYPTION_KEY | GitHub secrets + Worker secrets | ⏳ |
| Better Auth | auth (no account) | T-009 | — | BETTER_AUTH_SECRET, AUTH_DATABASE_URL | Worker + GitHub secrets | ✅ |
| Meta WhatsApp Cloud API | Rx delivery + OTP | M3 | no (UPI/NetBanking) | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification |
| NRCeS / SNOMED CT India | drug master | T-008 | no | — | — | ⏳ register |
| Azure OpenAI centralindia / AWS Bedrock India | fallbacks | later, optional | yes | — | — | later |
| ~~Oracle Cloud, Cloudflare R2~~ | dropped by D-018 | — | — | — | — | ❌ |
