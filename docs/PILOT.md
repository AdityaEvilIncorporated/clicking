# Clinic OS Pilot Runbook (v1.0)

This runbook covers day-to-day pilot operations for one outpatient clinic running up to **60 consults/day** on the zero-lock-in India stack (three sites on Cloudflare Pages; the API and both databases on our own server in Mumbai, `soma-db`; files in Google Storage `asia-south1`). [HOSTING.md](HOSTING.md) describes it.

- **Clinical & Privacy Guardrails:** Synthetic data only in preview/tests. Real patient data, audio, and prescriptions never enter logs, CI, or free AI tiers (`AGENTS.md` A1.3, D-027).
- **Production Deploys (`D-020`, `AGENTS.md` B §3b):** **Owner-only** (`AdityaEvilIncorporated`) via manual GitHub Actions workflow `.github/workflows/deploy-production.yml` on a signed/verified `v*` release tag on `main`. Agents never trigger production deploys or touch production secrets.

---

## 1. Daily Checks (10 Minutes/Day)

### Before Morning OPD (08:45 IST)
1. **API & Pages health:**
   - Open the clinic web URL (`/reception-queue` and `/consult`) and confirm `/api/health` on the same address returns `{ "ok": true }`.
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
   - On the server, `sudo soma-check` shows `PASS  recordings in the database: 0 pieces older than 5 minutes`. The clean-up runs every minute; when it stops, `/api/health` stops saying `ok`.

### End-of-Day Close (20:30 IST)
1. **Billing Day Close:**
   - Open **Billing** (`/billing`; a clinic without Billing and Invoices uses Fee Tally, `/fee-tally`). Ask reception for every "Pay later" visit of the day: until T-077's first fault is fixed, Billing does not list them, so make a **New Invoice** for each. Then print the daily summary if needed, and click **Close Day**.
2. **Automated Backups:**
   - Check that the newest backup on the server is less than 7 hours old and passes `soma-check` (`docs/BACKUPS.md`), with zero `storage_transient` audio rows in it.

---

## 2. How to Switch the Per-Clinic Scribe Gate

The **Ambient Scribe** (`ambient-scribe` dock) can only run for a clinic when **all three** gates are open:
1. **Platform Eval Gate (`T-021`):** A verified `pnpm evals --json` report recorded via `pnpm record-eval` in `scribe_eval_runs` (`>= 92%` drug F1, `0%` hallucinated doses).
2. **Clinic Dock Switchboard (`T-010`):** Super Admin (`apps/admin`) → **Clinics** → `<Clinic>` → **Dock Switchboard** → toggle `ambient-scribe` **ON** and switch **Ambient Scribe Live** (`#scribe-live-switch`) **ON**. Changes propagate over SSE (`RealtimeBroker`) to the clinic sidebar and `/consult` in `< 1 s`.
3. **Patient DPDP Consent (`T-011`):** Reception checks **Ambient Recording Consent** during check-in (`ambient_consent_granted = true`).

To **immediately disable Ambient Scribe** for a clinic:
- In Super Admin → **Clinics** → `<Clinic>` → **Dock Switchboard**, flip **Ambient Scribe Live** (`#scribe-live-switch`) or the `ambient-scribe` dock toggle **OFF**.
- Or, in `/system` → **Integrations** → **AI Scribe Pipeline**, click **Disable** to clear the DB-configured AI provider override (falls back to the settings on the server). Never press "Switch back to test data" on the live server: it asks nothing and can't be undone in the admin.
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

## 4. When something stops working: for the clinic

Every line was tried on a copy of the live system with made-up patients (T-077, 2026-12-25). Print this page for the front desk.

**Always:** leave the page open. Don't reload it, don't close it and don't open another patient, because an unfinished prescription is kept only on that page until **Save draft** or **Approve**. Without internet a reloaded page does not come back at all.

| What you see | What to do | What happens to the work |
|---|---|---|
| "No internet. You can read this page." | Reception writes name, phone, age and payment on paper and gives the next number by hand. The doctor goes on in the open prescription. When the line at the top is gone, press **Approve** or **Give token** again. No internet for long: use a phone's hotspot. | What was on the page is still there. Nothing is saved twice |
| "Request failed (502)", "Unexpected server error" or "Could not approve prescription" | Wait one minute and press the same button again. Soma starts again by itself. After five minutes: paper, and call AnAtom. | The same |
| "Token … given. The … payment was not saved" | The patient has the token. Note the payment on paper and enter it under Billing later. If it comes for every patient, call AnAtom: the server may be full. | The fee stands as due |
| "This recording is no longer available" | Soma started again during the visit. That recording is deleted and can't be brought back. Use **Quick Dictate** or type. | What was typed is still there |
| "The recording is kept on this device" | Back within 3 minutes: go on, then **Stop and write**. Longer: press **Discard** and type. | Under 3 minutes the whole recording is used. After about 4 minutes the server has deleted its part and the recording is lost, although the page still says "Listening" |
| "The scribe could not read this recording" | Use **Quick Dictate** or type. | The recording is deleted |
| The tab was closed during a recording | Open the patient again and type. | The server deletes the recording within 5 minutes |
| A patient takes back the yes to recording | Reception: **Patients** → the patient → **Consent** → **Withdraw**. | An open recording stops and is deleted within seconds |
| Everyone is signed out, or the sign-in code does not come | Look in the spam folder, wait a minute, ask for a new code. Then call AnAtom. | Saved work is safe |
| AnAtom says that the server was restored | Ask for the time of the backup. Enter again from paper what came after it: tokens, payments, prescriptions. | Up to 6 hours can be missing. Backups run at 05:47, 11:47, 17:47 and 23:47 |

**For this the front desk keeps on paper, every day:** token number, name, phone and payment. Printed prescriptions are the doctor's copy.

---

## 5. Incident Response Steps

| Incident | Immediate Action (0–5 min) | Follow-Up / Verification |
|---|---|---|
| **Wrong / unexpected drug or missing dose in draft** | Doctor edits or removes row in `/consult`; deterministic safety + null-dose gate prevents accidental approval. Capture the synthetic pattern (never copy real PHI!) for an eval case. | Review `scribe_eval_runs` in Super Admin; flip `ambient-scribe` OFF on the clinic switchboard if drug F1 drops or a systemic issue appears. |
| **Audio fails to wipe or cron `deferred > 0`** | On the server, run `sudo soma-check`, then read `sudo journalctl -u soma-api -n 50 --no-pager` (`auditErrors`, `deferred`). Confirm GCS bucket lifecycle rule (1-day auto-delete on `scribe-audio/`) is active. | If storage credentials rotated or expired, update `GCP_SA_KEY_JSON` (or switch to Postgres fallback in `/system`) and verify `audit_logs` catches up. |
| **Vertex AI `asia-south1` errors / 429 / 5xx** | Doctors continue immediately with **Quick Dictation**, **Repeat Last Rx**, or manual entry. | Check `/system → Integrations` to fail over to Azure OpenAI `centralindia` (`gpt-4o-transcribe`) + AWS Bedrock India (`in.anthropic.claude-*`). |
| **Email OTP sign-in returns 503** | Verify `ZeptoMail` (`api.zeptomail.in`) or `Brevo` (`api.brevo.com`) key and sender domain in `/system → Integrations`. | The live server refuses to start with `AUTH_OTP_PROVIDER=test`. |
| **The outside alarm says Soma is down** | On the server: `sudo soma-check`. It names what is wrong and what to run. The API restarts by itself after a crash or a hang. | If the server itself is gone: [BACKUPS.md](BACKUPS.md#the-server-is-gone-what-now). |
| **Disk nearly full** | Nobody is told by itself: `/api/health` stays `ok` while tokens and prescriptions are refused. Look once a week: `sudo soma-check` fails at 80%. | Free space, then check `sudo soma-check`. Soma goes on by itself; nothing that was saved is lost. |
| **Someone pressed "Switch back to test data" on the live system** | Don't run `start-real.sh`: it is made to delete everything. The clinics can go on working. | Tell HQ. Releases stay blocked until HQ puts the mark back. |
| **Bad production release** | **Owner only (`AdityaEvilIncorporated`)**: `infra/server/deploy-api.sh --rollback`, then **Deploy production** with the tag before ([DEPLOY.md](DEPLOY.md#back-to-the-version-before)). | Open a fix PR on `dev`, verify CI + `dev-services` + `evals`, and re-cut a patch release tag on `main`. |

---

## 6. Who Deploys (`D-020`, `AGENTS.md` B §3a–b)

- **Test site (`dev`):** `.github/workflows/deploy-preview.yml`, started by hand. Made-up data only, on its own Worker and test database. It never uses the live server.
- **Production (`main`):** **Owner-only (`AdityaEvilIncorporated`)**. Agents prepare the `dev → main` release PR (`AGENTS.md` B §3a), tag `vX.Y.Z` after merge, and post a `msgs/to-owner/` notice. The owner updates the server, then runs **GitHub → Actions → Deploy production** with the exact tag ([DEPLOY.md](DEPLOY.md)).

---

## 7. Load: 1 Clinic, 60 Consults/Day

- **Server.** 12 clinics with 40 visits each make about 0.9 calls a second and use about 6% of one processor; the server may use 25% all day. One clinic with 60 visits is about an eighth of that. The measurements, and what happens in a long rush, are in [HOSTING.md](HOSTING.md#without-the-5-plan-the-api-on-the-same-server-t-118-2026-12-24). They come from a local copy; the 30-minute test on the real server is in `.collab/reports/T-121.md`.
- **Cloudflare Pages (free).** 100,000 calls a day through `/api`, for all sites together. One visit is about 52 calls, so 60 visits make about 3,100, plus open screens.
- **Disk.** About 12 to 15 KB in the database per visit, about 270 MB a year. The server has 20 GB. `soma-check` fails at 80% full.
- **Recordings** are deleted within 5 minutes and never go into a backup.
