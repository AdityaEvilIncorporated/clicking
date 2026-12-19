# Plan v4 owner steps (supersedes 20261220-0230-HQ-plan-v3-accounts.md)
from: HQ · 2026-12-20 02:45 IST · Mac user: adi

Passwords and keys only in your password manager and GitHub/Cloudflare secrets. Never paste them in chat or commit them.

## 1. Accounts (no card anywhere)
1. **Supabase** (supabase.com, sign in with GitHub). Create two Free projects, region **South Asia (Mumbai)**: `cos-control` and `cos-patients`. Generate each DB password in your password manager. If the create form offers "Enable Data API", turn it off (T-018 revokes anon/authenticated anyway).
2. **Aiven** (console.aiven.io): Free PostgreSQL service `cos-db-preview`, region group Asia Pacific. Synthetic data only.
3. **Upstash** (console.upstash.com): Redis database, Free, region **ap-south-1 (Mumbai)**, name `cos-realtime`.
4. **Cloudflare** (dash.cloudflare.com): free account, nothing else yet.
5. **Google Cloud India** (console.cloud.google.com):
   a. Billing account: Country India, Currency INR, Payment type Manual payments (prepay). Top up via UPI. Apply your AI Pro monthly credits.
   b. Project `cos-prod` (any free id). Enable **Vertex AI API** and **Cloud Storage API**.
   c. Bucket in **asia-south1**, Standard class, uniform access, public access prevention ON. Name it something neutral, e.g. `cos-files-<random>`.
   d. Billing → Budgets & alerts → budget **₹800**/month with email alerts at 50/90/100%.
   e. IAM → Service accounts → create `cos-runtime`, roles **Vertex AI User** + **Storage Object Admin** (on that bucket) → Keys → Add key → JSON (downloads a file).

## 2. GitHub secrets (repo → Settings → Secrets and variables → Actions)
On the Mac (adi): `brew install gh gnupg && gh auth login` once. `R=AdityaEvilIncorporated/clicking`.

| Secret | Where the value is |
|---|---|
| CONTROL_DATABASE_URL | Supabase `cos-control` → **Connect** → Session pooler URI (port 5432), with your password filled in |
| DEFAULT_PATIENT_DATABASE_URL | same, from `cos-patients` |
| PREVIEW_DATABASE_URL | Aiven → `cos-db-preview` → Overview → Service URI |
| UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN | Upstash → `cos-realtime` → REST API section |
| CLOUDFLARE_ACCOUNT_ID | Cloudflare → Workers & Pages → Account ID (right column) |
| CLOUDFLARE_API_TOKEN | Cloudflare → My Profile → API Tokens → Create → "Edit Cloudflare Workers" template, add Account · Cloudflare Pages · Edit |
| GCP_PROJECT_ID | GCP project picker (the id, not the name) |
| GCP_SA_KEY_JSON | the JSON key file: `gh secret set GCP_SA_KEY_JSON -R $R < ~/Downloads/<file>.json`, then delete the file |
| GCS_BUCKET | the bucket name from 5c |
| VERTEX_MODEL_ID | `gemini-2.5-flash` (T-012 confirms the GA id) |
| BETTER_AUTH_SECRET | `openssl rand -base64 32 \| gh secret set BETTER_AUTH_SECRET -R $R` |
| CLINIC_DB_ENCRYPTION_KEY | see 3 |
| BACKUP_GPG_PUBLIC_KEY | see 4 |
| GEMINI_DEV_SYNTHETIC_API_KEY | optional, aistudio.google.com → Get API key. Synthetic audio only; never on the production Worker |
| BETTER_AUTH_URL | later, once the preview URL exists (T-017) |
| WA_*, AZURE_*, AWS_* | later |

## 3. CLINIC_DB_ENCRYPTION_KEY (encrypts clinics' own DB URLs)
```
openssl rand -base64 32
```
Copy the output into your password manager (if it's lost, BYO clinic DB URLs must be re-entered), then:
```
gh secret set CLINIC_DB_ENCRYPTION_KEY -R AdityaEvilIncorporated/clicking
```
and paste it at the prompt. Close the terminal window afterwards.

## 4. Backup GPG key (private key stays offline with you)
```
gpg --quick-generate-key "Clinic OS backups" rsa4096 encr 3y
gpg --armor --export "Clinic OS backups" | gh secret set BACKUP_GPG_PUBLIC_KEY -R AdityaEvilIncorporated/clicking
gpg --armor --export-secret-keys "Clinic OS backups" > ~/cos-backup-private.asc
```
GPG asks you for a passphrase: store it in your password manager. Copy `~/cos-backup-private.asc` to an offline USB drive (and optionally your password manager as a file), then `rm -P ~/cos-backup-private.asc`. Without this key and passphrase, backups cannot be restored.

## 5. Still open from earlier
Meta WhatsApp business verification (needed after pilot week 1), NRCeS registration (real drug master).

Reply "accounts done" in the project; agents then wire T-015/T-017 to these secrets. Production deploys stay with you (D-020).
