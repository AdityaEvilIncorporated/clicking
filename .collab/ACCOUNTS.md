# Accounts and services (NO SECRETS HERE)

| Service | Purpose | Needed by | Account owner | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI | T-001 | AdityaEvilIncorporated | — | — | ✅ |
| **Oracle Cloud** (home region **Mumbai** or Hyderabad, upgraded to **PAYG** + ₹100 budget alert) | Postgres 16, PgBouncer, Redis, API (Docker) | T-013 | owner | SSH key (owner's machine only), DATABASE_URL, REDIS_URL | GitHub secrets + server .env | ⏳ |
| Cloudflare | Pages, Tunnel, R2 (files + WAL-G backups) | T-013 / M2 | owner | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, WALG_* , CLOUDFLARE_TUNNEL_TOKEN | GitHub secrets + server .env | ⏳ |
| Google Cloud (**new** project, Vertex AI asia-south1) | Gemini 2.5 Flash audio + extraction | T-012 | owner | GCP_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS; evals live runs: VERTEX_MODEL (not secret), GCP_ACCESS_TOKEN (short-lived, per shell, never stored) | GitHub secrets + local .env | ⏳ |
| Better Auth | auth (open source, no account) | T-009 | — | BETTER_AUTH_SECRET | server .env + GitHub secrets | — |
| Azure OpenAI (centralindia) | fallback ASR | after T-012, optional | owner | AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_KEY | secrets | later |
| AWS Bedrock India | fallback LLM | after T-012, optional | owner | AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY | secrets | later |
| Meta WhatsApp Cloud API | Rx delivery + OTP | M3 | owner | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification now |
| NRCeS / SNOMED CT India | drug master source | T-008 | owner | — | — | ⏳ register now |
| ~~Supabase~~ | dropped by D-009 | — | — | — | — | ❌ not needed |
