# Clinic OS Pilot Runbook (v1.0)

This runbook covers day-to-day pilot operations for one outpatient clinic running up to **60 consults/day** on the zero-lock-in India stack (`Cloudflare Pages` + `Cloudflare Workers` + `Supabase Mumbai` + `GCS asia-south1`).

- **Clinical & Privacy Guardrails:** Synthetic data only in preview/tests. Real patient data, audio, and prescriptions never enter logs, CI, or free AI tiers (`AGENTS.md` A1.3, D-027).
- **Production Deploys (`D-020`, `AGENTS.md` B §3b):** **Owner-only** (`AdityaEvilIncorporated`) via manual GitHub Actions workflow `.github/workflows/deploy-production.yml` on a signed/verified `v*` release tag on `main`. Agents never trigger production deploys or touch production secrets.

---

## 1. Daily Checks (10 Minutes/Day)

### Before Morning OPD (08:45 IST)
1. **API & Pages health:**
   - Open the clinic web URL (`/reception-queue` and `/consult`) and confirm `GET /health` returns `{ "ok": true }`.
   - Confirm Super Admin (`/system`) shows **Data Mode** = `real` (production) or `synthetic` (preview) and **AI Mode** = `vertex_mumbai` (`asia-south1`) in production.
2. **Scribe Eval Gate status:**
   - Open Super Admin → Clinic Detail → **Scribe Live Gate**. Confirm the latest `scribe_eval_runs` record passes (`drug F1 >= 92.0%`, `dose hallucination == 0.0%`).
   - If the gate is closed, `ambient-scribe` stays disabled for that clinic and doctors automatically fall back to **Quick Dictation** + **Repeat Last Rx** + manual entry.
3. **Email OTP / WhatsApp check:**
   - Confirm an email OTP provider (`ZeptoMail` or `Brevo`) is active in Super Admin → `/system` → Integrations (preview/prod reject `test` OTP mode).
   - Confirm `wa.me` share links open properly on the reception desktop/tablet (`whatsapp://` or WhatsApp Web signed in).
4. **Printer & Letterhead calibration:**
   - If using pre-printed clinic stationery, verify Settings → Letterhead margins (`top_margin_mm`, `bottom_margin_mm`, `left_margin_mm`) and run one **Test Print** / **Test margin** PDF check.

### Mid-Day Spot Check (13:30 IST)
1. **Audio Wipe Audit (5-minute SLA):**
   - Open Clinic Settings → Audit Log and filter by exact action `scribe.audio_wiped` or `quick_dictate.audio_wiped`. Confirm `ambient_scribe` and `quick_dictate` sessions show prompt wipes (`<= 5 min` after Finish/last contact).
   - In Cloudflare Workers Dashboard → `clinic-os-api` → Logs/Cron, verify the every-minute cron (`* * * * *`) reports `Ok` with zero `scribe sweeper: deferred=` warnings or `auditErrors=` errors.

### End-of-Day Close (20:30 IST)
1. **Billing Day Close:**
   - Open `/billing` (`fee-tally` dock), settle any remaining pending visits, print the daily summary if needed, and click **Close Day**.
2. **Automated Backups:**
   - Verify `.github/workflows/db-backup.yml` (6-hourly GPG-encrypted `pg_dump` of `cos-control` and `cos-patients` to `gs://<GCS_BUCKET>/backups/`) succeeded with zero `storage_transient` audio rows included.

---

## 2. How to Switch the Per-Clinic Scribe Gate

The **Ambient Scribe** (`ambient-scribe` dock) can only run for a clinic when **all three** gates are open:
1. **Platform Eval Gate (`T-021`):** A verified `pnpm evals --json` report recorded via `pnpm record-eval` in `scribe_eval_runs` (`>= 92%` drug F1, `0%` hallucinated doses).
2. **Clinic Dock Switchboard (`T-010`):** Super Admin (`apps/admin`) → **Clinics** → `<Clinic>` → **Dock Switchboard** → toggle `ambient-scribe` **ON** and switch **Ambient Scribe Live** (`#scribe-live-switch`) **ON**. Changes propagate over SSE (`RealtimeBroker`) to the clinic sidebar and `/consult` in `< 1 s`.
3. **Patient DPDP Consent (`T-011`):** Reception checks **Ambient Recording Consent** during check-in (`ambient_consent_granted = true`).

To **immediately disable Ambient Scribe** for a clinic:
- In Super Admin → **Clinics** → `<Clinic>` → **Dock Switchboard**, flip **Ambient Scribe Live** (`#scribe-live-switch`) or the `ambient-scribe` dock toggle **OFF**.
- Or, in `/system` → **Integrations** → **AI Scribe Pipeline**, click **Disable** to clear the DB-configured AI provider override (falls back to Worker env vars), or use **Data Mode & India Residency Gate** to switch back to Synthetic Mode during non-clinical testing.
- The consultation workspace (`/consult`) immediately removes `Start Recording` and keeps `Quick Dictate`, `Repeat Last Rx`, and manual drug typeahead active without interrupting an open consultation.

---

## 3. Fallback Workflows (Zero Consultation Downtime)

The doctor can always complete and approve a prescription even if `ambient-scribe` is OFF, microphone permission is blocked, or Vertex AI is degraded:

1. **Quick Dictation (`quick-dictate` dock, `T-023`):**
   - Click **Quick Dictate (60s)** in `/consult`, dictate medicines/complaints in Hinglish or English (up to 60 s, 24 kbps Opus), and click **Stop**.
   - Extraction merges new fields into the working draft **without overwriting** any manual edits already typed. Raw clip bytes are zeroed in memory immediately (`quick_dictate.audio_wiped`).
2. **Repeat Last Rx (`T-023`):**
   - Open `•••` → **Repeat Last Rx** (or the **History** tab → **Repeat Rx**) to copy the patient's latest approved Rx into a fresh draft.
   - Every copied medicine is flagged **Copied from previous Rx — tap to confirm dose before approval** and `Approve, Print & Send` stays locked until each dose is explicitly confirmed or edited.
3. **Manual Typeahead Entry (`T-022`):**
   - Type in `Add medicine...` (`GET /api/drugs/search`), select dose/frequency/duration chips, check deterministic safety alerts (`@clinic-os/safety`), and click **Approve, Print & Send** (`⌘↵`).
4. **Offline Audio Buffering (`T-020`):**
   - If Wi-Fi drops mid-recording, chunks stay AES-GCM-encrypted in browser IndexedDB (`clinic-os-ambient-scribe`) using a non-extractable per-session key.
   - Reloading the browser tab restores the paused session. Once connectivity returns (within the 90-minute open cap / 3.5-minute post-recovery window), buffered chunks upload automatically and extraction completes on **Finish**.

---

## 4. Incident Response Steps

| Incident | Immediate Action (0–5 min) | Follow-Up / Verification |
|---|---|---|
| **Wrong / unexpected drug or missing dose in draft** | Doctor edits or removes row in `/consult`; deterministic safety + null-dose gate prevents accidental approval. Capture the synthetic pattern (never copy real PHI!) for an eval case. | Review `scribe_eval_runs` in Super Admin; flip `ambient-scribe` OFF on the clinic switchboard if drug F1 drops or a systemic issue appears. |
| **Audio fails to wipe or cron `deferred > 0`** | Verify Cloudflare Cron (`apps/api/src/cron.ts`) logs (`auditErrors`, `deferred`). Confirm GCS bucket lifecycle rule (1-day auto-delete on `scribe-audio/`) is active. | If storage credentials rotated or expired, update `GCP_SA_KEY_JSON` (or switch to Postgres fallback in `/system`) and verify `audit_logs` catches up. |
| **Vertex AI `asia-south1` errors / 429 / 5xx** | Doctors continue immediately with **Quick Dictation**, **Repeat Last Rx**, or manual entry. | Check `/system → Integrations` to fail over to Azure OpenAI `centralindia` (`gpt-4o-transcribe`) + AWS Bedrock India (`in.anthropic.claude-*`). |
| **Email OTP sign-in returns 503** | Verify `ZeptoMail` (`api.zeptomail.in`) or `Brevo` (`api.brevo.com`) key and sender domain in `/system → Integrations`. | Never enable `AUTH_OTP_PROVIDER=test` in preview or production (`L-047`, `STATUS.md`). |
| **Bad production release** | **Owner only (`AdityaEvilIncorporated`)** rolls back Worker (`wrangler rollback`) and Pages deployment in Cloudflare Dashboard (`docs/DEPLOY.md` §4). | Open a fix PR on `dev`, verify CI + `dev-services` + `evals`, and re-cut a patch release tag on `main`. |

---

## 5. Who Deploys (`D-020`, `AGENTS.md` B §3a–b)

- **Preview (`dev`):** `.github/workflows/deploy-preview.yml` automatically deploys pushes to `dev` to Cloudflare Pages (`dev` branch) + Workers (`preview` env) using Aiven Free PG18 (`PREVIEW_DATABASE_URL`, synthetic data only). When `CLOUDFLARE_API_TOKEN` is unset, it skips with a `::notice::`.
- **Production (`main`):** **Owner-only (`AdityaEvilIncorporated`)**. Agents prepare the `dev → main` release PR (`AGENTS.md` B §3a), tag `vX.Y.Z` after merge, and post a `msgs/to-owner/` notice. The owner manually runs **GitHub → Actions → Deploy production → Run workflow** with the exact tag (`docs/DEPLOY.md` §3).

---

## 6. Load Sanity: 1 Clinic, 60 Consults/Day on Free Tiers

All estimates below are derived directly from the Worker, storage, and DB patterns implemented in `apps/api`, `docks/*`, and `packages/station/`.

### Cloudflare Workers Free Tier
- **Free Tier Limits:** `100,000 requests/day` · `10 ms` CPU time/invocation · `50` subrequests/invocation · SQLite Durable Objects included (`100k` req/day, `400k` GB-s/month).

| Flow | Requests / Consult | Daily Volume (60 consults) | Notes |
|---|---|---|---|
| `reception-queue` (search, check-in, call-next, tray) | ~4 | ~240 | Real-time updates via SQLite DO SSE (`ClinicRealtimeHub`) |
| `ambient-scribe` (10 s Opus chunks, 7 min avg active speech + VAD trim → ~30 chunks + 7 keepalives + finish) | ~38 | ~2,280 | Single-bundle object format (`L-057`) keeps Finish ≤ 4 subrequests |
| `consult` (queue, load, 3 autosaves, approve, share PDF) | ~7 | ~420 | Silero VAD + `@react-pdf/renderer` run 100% in browser (< 10 ms Worker CPU) |
| `fee-tally` + Public C2 (`/meta`, `/verify`, `/pdf`) | ~5 | ~300 | PBKDF2-SHA256 runs in Web Crypto (~2 ms CPU) |
| Workers Cron audio sweeper (`* * * * *`) | — | 1,440 | `MAX_SESSIONS_PER_SWEEP = 15` caps subrequests at ~32 (< 50 limit) |
| SSE reconnects / misc auth | — | ~50 | SQLite DO replays `Last-Event-ID` in 1 subrequest (`3.19 ms` p50) |
| **Total Worker invocations/day** | — | **~4,730 / day** | **4.7% of 100,000 req/day Free limit (~21× headroom)** |

### Supabase Free Tier (`cos-control` + `cos-patients`, Mumbai `ap-south-1`)
- **Free Tier Limits:** `500 MB` database storage per project · `5 GB` egress/month · `200` Supavisor pooler connections (`60` direct).
- **Control plane (`cos-control`):** Clinics, users, memberships, entitlements, `provider_configs`, `scribe_eval_runs` = **< 5 MB** steady state.
- **Shared patient DB (`cos-patients`):**
  - Base `drugs_master` + salts + safety rules: ~15 MB.
  - Per consult (`patients` upsert, `encounters`, `prescriptions` JSONB ~4 KB, ~6 `audit_logs` ~3 KB, `rx_share_tokens` ~1 KB, `dk_*` metadata): **~12–15 KB/consult** = **~0.9 MB/day** = **~22.5 MB/month** (25 clinic days) = **~270 MB/year** (< 58% of 500 MB limit after 1 full year of 60 consults/day).
  - Raw audio (`scribe-audio/`): stored in GCS `asia-south1` (or `storage_transient` fallback, wiped `<= 5 min`), ~1.26 MB transient per active consult, **0 MB** steady-state DB growth.
  - Approved Rx PDFs (`~40–80 KB` each): stored in GCS `asia-south1` (`~4.8 MB/day` = `~120 MB/month`), **0 MB** in Supabase DB.
  - Monthly Supabase DB egress: `~22.5 MB` clinical writes/reads + `< 200 MB` list/search queries = **< 250 MB/month (< 5% of 5 GB/month limit)**.
  - Connections: `withRequestDb` uses `max: 1` per request closed in `ctx.waitUntil(sql.end())` (`L-035`). At 60 consults / 8 hours (~1 consult every 8 min), peak concurrent DB connections stay **<= 8 (< 4% of 200 pooler limit)**.
