# Accounts and services (NO SECRETS HERE)

| Service | Purpose | Needed by | Account owner | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI | T-001 | AdityaEvilIncorporated | — | — | ✅ |
| **Oracle Cloud** (home region **Mumbai** or Hyderabad, upgraded to **PAYG** + ₹100 budget alert) | Postgres 16, PgBouncer, Redis, API (Docker) | T-013 | owner | SSH key (owner's Mac only), GitHub deploy key (server, read-only); server `infra/oracle-docker/.env`: POSTGRES_PASSWORD, APP_DB_PASSWORD (clinic_app), AUTH_DB_PASSWORD (clinic_auth), REDIS_PASSWORD, POSTGRES_DB / BACKUP_RETAIN_FULL / COMPOSE_PROFILES / API_IMAGE_TAG (not secret). DATABASE_URL, AUTH_DATABASE_URL, REDIS_URL are built by compose | server .env (T-013 RUNBOOK) | ⏳ |
| Cloudflare | Pages, Tunnel, R2 (files + WAL-G backups) | T-013 / M2 | owner | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY; backups (bucket-scoped R2 token): WALG_S3_PREFIX, WALG_S3_ENDPOINT, WALG_S3_ACCESS_KEY_ID, WALG_S3_SECRET_ACCESS_KEY, WALG_S3_REGION, WALG_LIBSODIUM_KEY (also in owner's password manager); CLOUDFLARE_TUNNEL_TOKEN | GitHub secrets + server .env | ⏳ |
| Google Cloud (**new** project, Vertex AI asia-south1) | Gemini 2.5 Flash audio + extraction | T-012 | owner | GCP_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS; evals live runs: VERTEX_MODEL (not secret), GCP_ACCESS_TOKEN (short-lived, per shell, never stored) | GitHub secrets + local .env | ⏳ |
| Better Auth | auth (open source, no account) | T-009 | — | BETTER_AUTH_SECRET | server .env + GitHub secrets | — |
| Azure OpenAI (centralindia) | fallback ASR | after T-012, optional | owner | AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_KEY | secrets | later |
| AWS Bedrock India | fallback LLM | after T-012, optional | owner | AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY | secrets | later |
| Meta WhatsApp Cloud API | Rx delivery + OTP | M3 | owner | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification now |
| NRCeS / SNOMED CT India | drug master source | T-008 | owner | — | — | ⏳ register now |
| ~~Supabase~~ | dropped by D-009 | — | — | — | — | ❌ not needed |
