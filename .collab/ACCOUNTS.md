# Accounts and services (NO SECRETS HERE)

| Service | Purpose | Needed by | Account owner | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI | T-001 | AdityaEvilIncorporated | — | — | ✅ |
| **Aiven** (Free PostgreSQL 1 GB, no card) | Postgres 16 | T-005 deploy / T-016 | owner | DATABASE_URL (admin URL only for migrations: MIGRATION_DATABASE_URL), AUTH_DATABASE_URL | GitHub secrets + Cloudflare Worker secrets | ⏳ |
| Supabase Free (Mumbai, fallback / pilot DB per D-019) | Postgres 16 as plain DATABASE_URL, anon API revoked | if Aiven region isn't India | owner | same names as Aiven | same | later |
| **Upstash** (Redis Free, India region, no card) | SSE pub/sub | T-016 | owner | REDIS_URL (or UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN) | Worker secrets | ⏳ |
| **Cloudflare** (free, no card) | Pages (frontends) + Workers (API) | T-016 / M2 | owner | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID | GitHub secrets | ⏳ |
| **Google Cloud** (new project, UPI prepaid, asia-south1) | Vertex AI gemini-2.5-flash; Cloud Storage for Rx PDFs, signatures, encrypted backups | T-012, T-015 | owner | GCP_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS, GCS_BUCKET_FILES, GCS_BUCKET_BACKUPS, GCS_HMAC_ACCESS_ID, GCS_HMAC_SECRET, BACKUP_ENCRYPTION_KEY | GitHub secrets + Worker secrets | ⏳ |
| Better Auth | auth (open source, no account) | T-009 | — | BETTER_AUTH_SECRET | Worker secrets + GitHub secrets | — |
| Azure OpenAI (centralindia) | fallback ASR | after T-012, optional | owner | AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_KEY | secrets | later |
| AWS Bedrock India | fallback LLM | after T-012, optional | owner | AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY | secrets | later |
| Meta WhatsApp Cloud API | Rx delivery + OTP | M3 | owner | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification now |
| NRCeS / SNOMED CT India | drug master source | T-008 | owner | — | — | ⏳ register now |
| ~~Oracle Cloud~~, ~~Cloudflare R2~~ | dropped by D-018 (needs a credit card) | — | — | — | — | ❌ not needed |
