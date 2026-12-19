# Accounts and services (NO SECRETS HERE)

| Service | Purpose | Needed by | Account owner | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI | T-001 | AdityaEvilIncorporated | — | — | ✅ |
| Supabase (region **Mumbai ap-south-1**) | Postgres + RLS + Realtime | T-005 | owner | SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL | GitHub secrets + CC env + local .env | ⏳ |
| Cloudflare | Pages, Workers, R2 | M2 deploys | owner | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID | GitHub secrets | ⏳ |
| Google Cloud (**new** project, Vertex AI asia-south1) | Gemini audio + extraction | T-012 | owner | GCP_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS (service account JSON) | GitHub secrets + local .env | ⏳ |
| Google AI Studio | synthetic-only dev tests | optional | owner | GEMINI_API_KEY | local .env | optional |
| Meta WhatsApp Cloud API | Rx delivery | M3 | owner | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | GitHub secrets | ⏳ start verification now (1–2 weeks) |
| NRCeS / SNOMED CT India | drug master source | T-008 | owner | — | — | ⏳ register now |
