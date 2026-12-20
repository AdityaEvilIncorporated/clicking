# Accounts: what you need now (supersedes the plan-v4 checklist, D-031)
from: HQ · 2026-12-20 12:25 IST · Mac user: adi

Google Cloud can wait. Everything works on AI Studio and free fallbacks, and later providers get added by filling a form in Super Admin → System → Integrations (T-028). Synthetic data only until you switch the system to "real" mode.

## Now (3 accounts)
1. **Google AI Studio key**: aistudio.google.com → Get API key → Create. Free, no card. Synthetic audio only. Add it as GitHub secret `GEMINI_DEV_SYNTHETIC_API_KEY` (or later in the Integrations form).
2. **One preview database**: Aiven Free PostgreSQL `cos-db-preview` (console.aiven.io), or one Supabase Free project. Secret `PREVIEW_DATABASE_URL` = the service URI.
3. **Cloudflare** free account: secrets `CLOUDFLARE_ACCOUNT_ID` (Workers & Pages → right column) and `CLOUDFLARE_API_TOKEN` (My Profile → API Tokens → "Edit Cloudflare Workers" template + Pages Edit).

Plus two generated keys (Mac, adi; `brew install gh && gh auth login` once):
```
openssl rand -base64 32 | gh secret set BETTER_AUTH_SECRET -R AdityaEvilIncorporated/clicking
openssl rand -base64 32
```
Store the second output in your password manager, then run `gh secret set CLINIC_DB_ENCRYPTION_KEY -R AdityaEvilIncorporated/clicking` and paste it. It also encrypts what you type into the Integrations form.

## Before real patients (later)
Two Supabase Free Mumbai projects (`cos-control`, `cos-patients`), an India AI provider (Vertex asia-south1, or Azure centralindia + Bedrock India), an India backup target, and the backup GPG key (steps in 20261220-0245-HQ-plan-v4-accounts.md §4). Switching to "real" mode is refused until these exist and the scribe eval passes on the India provider.

## Optional, any time, via the form
Upstash Redis, Google Cloud Storage, Meta WhatsApp, an email OTP sender.
