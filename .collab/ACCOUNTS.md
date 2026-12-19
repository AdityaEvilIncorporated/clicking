# Accounts and services (NO SECRETS HERE). Plan v3, zero credit card (D-018)

| Service | Purpose | Needed by | Card? | Secret env var name(s) | Stored in | State |
|---|---|---|---|---|---|---|
| GitHub | code, CI, backups runner | — | no | — | — | ✅ |
| **Aiven Free PostgreSQL** (India region only, else Supabase Free Mumbai as plain Postgres, D-019) | production DB (+ a second free DB for preview) | T-015/T-017 | no | DATABASE_URL (clinic_app role), PREVIEW_DATABASE_URL, BACKUP_DATABASE_URL (read-only backup role with BYPASSRLS + pg_read_all_data; FORCE RLS blocks even the owner; see T-015 report) | Worker secrets (DATABASE_URL); GitHub secrets (DATABASE_URL for keepalive, BACKUP_DATABASE_URL) | ⏳ |
| **Upstash Redis Free** (region Mumbai) | realtime / cache | T-015 | no | UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN (REST API; adapter is fetch-based, T-015) | GitHub (keepalive) + Worker secrets | ⏳ |
| **Cloudflare** (Pages + Workers, free) | frontends + API | T-017 | no | CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID | GitHub secrets | ⏳ |
| **Google Cloud India, UPI prepaid** (Country India, INR, Manual Payments) | Vertex AI asia-south1 + GCS asia-south1 (files + encrypted backups) | T-012/T-015 | no (UPI) | GCP_PROJECT_ID, GCP_SA_KEY_JSON, GCS_BUCKET (files), GCS_BACKUP_BUCKET (encrypted dumps), BACKUP_ENCRYPTION_KEY (gpg passphrase; keep an offline copy) | Worker secrets (GCP_SA_KEY_JSON, GCS_BUCKET); GitHub secrets (GCP_SA_KEY_JSON, GCS_BACKUP_BUCKET, BACKUP_ENCRYPTION_KEY) | ⏳ |
| Better Auth | auth (no account) | T-009 | — | BETTER_AUTH_SECRET | Worker + GitHub secrets | — |
| Meta WhatsApp Cloud API | Rx delivery + OTP | M3 | no (UPI/NetBanking) | WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN | secrets | ⏳ start verification |
| NRCeS / SNOMED CT India | drug master | T-008 | no | — | — | ⏳ register |
| Azure OpenAI centralindia / AWS Bedrock India | fallbacks | later, optional | yes | — | — | later |
| ~~Oracle Cloud, Cloudflare R2~~ | dropped by D-018 | — | — | — | — | ❌ |

Notes (T-015):
- Both buckets must be created in **asia-south1** (single region). The storage adapter and the backup workflow refuse any other location.
- Service account for GCS: `roles/storage.objectAdmin` on the two buckets only (not project-wide). Backups bucket: add a lifecycle rule (e.g. delete after 30 days) for retention.
- `db-backup.yml` and `keepalive.yml` skip with a notice until these secrets exist; they only run on schedule from `main`.
