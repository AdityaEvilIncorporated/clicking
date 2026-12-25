# Clinic OS — End-to-End Launch, Atomic Modularity, No-Code Setup, Security & Support Ops Plan

- **Date:** 2026-12-22 21:10 IST
- **Author:** AGY (prepared for OWNER Aditya & HQ Claude to review and execute upon resume)
- **Status:** **PROPOSED** (`.collab/PAUSE` remains **ACTIVE**; `holder: HQ` owns `BOARD.md`, `LEASE.md`, and `DECISIONS.md`)
- **Base commit:** `origin/dev` @ `b3532e9` · `origin/main` @ `9f3d0f8` (tag `v1.0.0`)
- **Companion source of truth:** `docs/MASTER-PLAN.md` · `AGENTS.md` · `designs/stitch/`

---

## 1. Executive Overview & Current Baseline

### Where We Are Right Now
- **Tasks complete:** **48 / 54** (89% of original roadmap) — `v1.0.0` pilot release tagged on `main` (`9f3d0f8`), **Waves 1–4** squash-merged on `dev` (`b3532e9`), **0 open PRs**, **0 running builders**.
- **Modules & screens:** **16 docks** in `docks/` (12 active + 4 `shell`-tier: `abdm`, `patient-portal`, `teleconsult`, `specialty-packs`); **23 / 24 Stitch screens** built (only `a8_pharmacy_lab` remains for Wave 5).
- **Hosting & CI:** Cloudflare Preview live (run `50783186149`); `dev` CI passes 3/3 gates (`CI/checks`, `CI/dev-services`, `Scribe evals`; 117/117 test files / 1183 tests, 61/61 dock matrix, 44/44 Playwright E2E, 99.50% F1 / 0% hallucinated doses, 100% safety branch coverage).
- **Infra accounts:** Supabase Mumbai (`cos-control` + `cos-patients` with least-privilege roles), Cloudflare, Upstash Redis Mumbai, Brevo Email OTP, offline GPG backup key, **21 GitHub Secrets + 3 Variables** configured; NRCeS MLDS affiliate registration submitted (awaiting approval).

### Objective of This Plan
Take Clinic OS from `48/54` to a **commercial-grade, 100% no-code-operated, atomically modular, anti-hacking hardened `v2.0.0` launch**, plus a **dedicated Claude + Antigravity Support & Bug Ops Project** that operates the application from launch onward:

1. **Every feature — even a tiny sub-feature — works standalone and toggles ON/OFF per clinic with zero code.** (e.g., a clinic buying *only* WhatsApp follow-ups gets a clean, complete app for that alone.)
2. **1-click clinic onboarding and 100% no-code Super Admin control** (forms, toggles, CSV/ZIP/image uploads, preset bundles, test-connection buttons).
3. **Synthetic-first AI Scribe usability lifecycle** (fully testable on synthetic data only, practical Day-1 clinic workflows, and a zero-PII aggregate tuning loop after 10–15 active users) **plus a Day-1 starter Common Indian OPD Medicines list** upgraded later via 1-click Admin file upload (with dry-run diff & rollback) when NRCeS CDCI arrives.
4. **Complete custom branding, logo upload system, custom domain topology, email deliverability (SPF/DKIM/DMARC), and live public Legal, Trust & Contact Us pages (`/terms`, `/privacy`, `/security`, `/refund-policy`, `/contact`).**
5. **10-layer defense-in-depth anti-hacking security hardening** (Cloudflare WAF/Access, CSP/HSTS/CORS, signed RLS `D-014`, anti-SVG-XSS uploads, webhook HMAC, supply-chain gates, kill switches).
6. **Dedicated Claude + Antigravity Post-Launch Support & Bug Ops Desk** (in-app zero-PII bug reporter, monitoring, hotfix/rollback playbooks, ready-to-paste project prompts).

---

## 2. Pillar 1 — True Atomic Modularity & Standalone Micro-Feature Engine (`T-055`, `T-056`)

### Core Law (Proposed `D-033`)
> Every dock **and** every independently useful sub-feature must operate standalone with all other docks turned OFF, and must be switchable ON/OFF per clinic by Super Admin via database rows and `<1s` SSE sync — zero code changes, zero redeploys, zero dead links, zero locked-page traps.

### Concrete Codebase Gaps Found & Exact Fixes

1. **Root Route Placeholder (`apps/web/src/App.tsx:148-173`)**
   - *Current gap:* `/` renders a static `"Hello from web"` page instead of routing authenticated users to their clinic's enabled workspace.
   - *Fix:* Replace `/` with an authenticated **Smart Landing Router**:
     - Unauthenticated → `/login`.
     - Authenticated → redirect to `clinic_settings.settings.default_home_route` (if set and enabled), otherwise the **first enabled dock route** in clinic priority order (e.g., if only `followup-reminders` is enabled, `/` lands directly on `/followup-reminders` — never on a locked `/reception` or `/consult` screen).

2. **Core Routes Not Independently Gated (`apps/web/src/App.tsx:98-132`)**
   - *Current gap:* `/consult`, `/reception`, and `/patients` mount directly outside `DockProvider` / `findDockRoute`, bypassing per-clinic toggleability when a clinic wants only one standalone module.
   - *Fix:*
     - Gate `/consult` behind `feature_flags` key `core.consult` (default `true` for Core OPD presets, `false` for single-dock presets like *WhatsApp Follow-ups Only*); render `<LockedFeatureCard />` with Request Feature CTA when disabled.
     - Route `/reception` consistently with the `reception-queue` dock entitlement (when disabled, render `<LockedFeatureCard />` instead of a broken shell).
     - Gate `/patients` behind `patients.directory` while allowing standalone docks to add lightweight patient rows inline.

3. **Dynamic Single-Rail Sidebar (Shared Station Shell)**
   - *Current gap:* individual pages render their own hardcoded left icon rails (e.g., `docks/reception-queue/ui/ReceptionQueuePage.tsx:320-347` hardcodes Front Desk, Patients, Billing `/billing`, Settings).
   - *Fix:* Introduce one shared `<ClinicNavRail />` inside `packages/station/web` driven solely by `enabledDocks` + `featureFlags` (live-updated via `/api/docks` + `/api/realtime/stream` `docks.updated` SSE). Hidden/disabled docks never show dead links; a clinic with only 1 dock sees a calm 2-icon rail (that dock + `Settings`).

4. **Standalone Independence Fixes Per Dock**
   - **`docks/followup-reminders`:** Add inline **Quick-Add Patient** (Name + WhatsApp Phone + explicit `whatsapp_rx` consent checkbox + EN/HI language choice) directly inside the `/followup-reminders` create drawer so a clinic can run **WhatsApp Follow-ups ONLY** with zero dependency on Consultation, Reception, or Scribe.
   - **`docks/billing`:** Add inline **Quick-Add Patient** inside the invoice builder drawer so a clinic can run **Billing + GST + UPI QR ONLY** standalone.
   - **`docks/appointments`:** Hide or adapt the `Check In to Queue` button when `reception-queue` is OFF; show standalone `Mark Arrived` / `Mark Completed` actions instead.
   - **`docks/reception-queue`:** Fix hardcoded `href="/billing"` at `ReceptionQueuePage.tsx:334` to resolve dynamically: `billing` enabled → `/billing`, else `fee-tally` enabled → `/fee-tally`, else hidden.
   - **`docks/qr-checkin` & `docks/tv-board`:** Declare optional synergy with `reception-queue`; when `reception-queue` is OFF, keep standalone desk poster/status/check-in log usable without broken redirects.
   - **`apps/public` (`OnlineBookingPage.tsx:213-219`):** Optional polish to avoid duplicating `clinicDisplayName` in the loading `<p>` while `primaryDoctor === null`.

5. **Granular Micro-Feature Switchboard (Reusing Existing `feature_flags` Table)**
   - The control plane schema **already has** `feature_flags` (`packages/db/migrations/control/0002_tables.sql:183-192`) with `(key, clinic_id NULLS NOT DISTINCT, enabled, description)` — `clinic_id = NULL` is the global default and a non-null `clinic_id` is a per-clinic override.
   - *Wire it end-to-end:*
     - Expose resolved `flags: Record<string, boolean>` in `GET /api/docks` and `/api/bootstrap`, and broadcast updates on the existing `docks.updated` SSE event (`apps/api/src/index.ts`, `apps/web/src/App.tsx`).
     - Add Super Admin endpoints `GET/PUT /api/admin/flags` (global defaults) and `PUT /api/admin/clinics/:id/flags/:key` (per-clinic override + `DELETE` to reset to global default), all TOTP-gated and audited in `platform_audit_events`.
     - Add a grouped, searchable toggle switchboard inside `apps/admin` **`/clinics/:id`** (tab: *Features & Flags*) and **`/system`** (global defaults).

   #### Complete Micro-Feature Flag Catalog (Every Flag Toggleable Per Clinic)
   | Group | Flag Key | What It Controls | Default |
   |---|---|---|---|
   | **Core Modules** | `core.consult` | Doctor consultation workspace (`/consult`) | `true` |
   | | `patients.directory` | Full Patients directory & profile (`/patients`) | `true` |
   | | `patients.dpdp_export` | 1-click DPDP patient JSON export | `true` |
   | | `patients.dpdp_erasure` | 1-click DPDP erasure request/redaction | `true` |
   | | `patients.family_phone_grouping` | Group multiple family members under one phone | `true` |
   | **Consult & Rx** | `consult.repeat_last_rx` | Repeat Last Rx button (tap-to-confirm doses) | `true` |
   | | `consult.hindi_rx` | Single-language Hindi Rx view (`Noto Sans Devanagari`) | `true` |
   | | `consult.pdf_print` | Client-side A4/A5 PDF download & print | `true` |
   | | `consult.preprinted_letterhead` | Pre-printed letterhead mm margin calibration mode | `true` |
   | | `consult.whatsapp_share` | Share Rx link from Approve flow / Reception | `true` |
   | | `consult.custom_brand_add` | 1-click "+ Add Custom Brand" in drug search | `true` |
   | | `consult.alias_learning` | Learn normalized brand aliases from edit diffs | `false` *(until `alias_phonetics` `clinic_id` migration)* |
   | **Clinical Safety** *(auditable override)* | `safety.allergy` | Deterministic patient allergy conflict alert | `true` |
   | | `safety.duplicate_salt_fdc` | Duplicate salt / FDC overlap check | `true` |
   | | `safety.schedule_h_h1_x` | Schedule H/H1/X regulatory badge/warning | `true` |
   | | `safety.max_daily_dose` | Max daily dose check | `true` |
   | | `safety.pediatric_weight` | Weight-based pediatric safety check | `true` |
   | | `safety.sos_max_dose` | SOS/PRN max administrations/day check | `true` |
   | **Public Patient Pages** | `public.rx_pin_card` | `/p/rx/:token` mobile PIN-gated Rx card | `true` |
   | | `public.privacy_card` | `/p/privacy/:slug` DPDP notice card | `true` |
   | | `public.online_booking` | `/p/book/:slug` public appointment booking | `true` |
   | | `public.qr_checkin` | `/p/checkin/:slug` mobile QR self check-in | `true` |
   | | `public.tv_board` | `/p/tv/:deviceCode` waiting-room TV SSE board | `true` |
   | **Billing & Revenue** | `billing.gst_invoices` | CGST/SGST tax breakdown on invoices | `true` |
   | | `billing.upi_qr` | Client-side UPI payment QR SVG on receipts | `true` |
   | | `billing.refunds` | Partial/full refund workflow | `true` |
   | | `billing.csv_export` | Formula-safe daily CSV export | `true` |
   | **Follow-ups** | `followup.manual_create` | Manual follow-up scheduling + inline patient add | `true` |
   | | `followup.auto_from_rx` | Auto-queue follow-up from `rx.approved` events | `true` |
   | | `followup.wa_me` | Manual 1-tap `wa.me` WhatsApp send link | `true` |
   | | `followup.meta_cloud` | Automated Meta WhatsApp Cloud API send | `false` *(until WABA live)* |

   > **Safety Guardrail:** Disabling any `safety.*` flag requires explicit Super Admin confirmation + reason text + TOTP freshness (12h) and writes an immutable `platform_audit_events` record. Clinical safety defaults remain **100% ON**.

6. **Expanded Standalone Dock Matrix CI Tests (`tools/dock-matrix-test/`)**
   - Add automated **Single-Dock Standalone Smoke** cases verifying each active dock boots cleanly at `/` with **every other dock and non-essential flag OFF**, including:
     - `followup-reminders` alone (inline patient add → schedule → `wa.me` dispatch)
     - `billing` alone (inline patient add → GST invoice → UPI QR → receipt)
     - `appointments` alone (schedule → mark arrived/completed without `reception-queue`)
     - `qr-checkin` alone, `tv-board` alone, `fee-tally` alone, `templates-formulary` alone, `vitals-panel` alone.

---

## 3. Pillar 2 — 1-Click Onboarding & 100% No-Code Super Admin Setup (`T-057`, `T-058`)

### No-Code Law (Proposed `D-034`)
> After initial deployment, Aditya (Super Admin) and clinic owners perform **100% of setup, customization, provider switching, drug imports, branding, and clinic operations** through forms, toggles, uploads, and buttons — never editing source code or running CLI scripts.

### A. Super Admin 1-Click Clinic Provisioning (`apps/admin` `/clinics` Drawer & `/clinics/:id`)
- **7 Built-In Preset Bundles** (stored as editable plans/templates in `/catalog`):
  1. **WhatsApp Follow-ups Only** — `followup-reminders` + `followup.manual_create` + `followup.wa_me` (`core.consult` OFF)
  2. **Front Desk & Queue Only** — `reception-queue` + `qr-checkin` + `tv-board`
  3. **Billing & GST Only** — `billing` + `billing.gst_invoices` + `billing.upi_qr` + `billing.csv_export`
  4. **Smart Appointments Only** — `appointments` + `public.online_booking` + `followup-reminders`
  5. **Core OPD Pilot** — `reception-queue` + `core.consult` + `ambient-scribe` + `quick-dictate` + `fee-tally` + `templates-formulary` + `vitals-panel`
  6. **Full Clinic OS Suite** — all V1 + V2 docks enabled
  7. **Custom Pick** — pick any exact combination of docks + micro-feature flags
- **1-Click Admin Actions:**
  - **Create Clinic & Email Magic Sign-In Link** — provisions clinic row, applies preset bundle, mirrors entitlements, and emails the owner a single-use login link via Brevo/ZeptoMail.
  - **Seed Synthetic Demo Clinic** — spawns a flagged `is_demo = true` clinic preloaded with synthetic patients, appointments, templates, and invoices for live 1-click sales demos (1-click Wipe Demo button included).
  - **Clone Plan / Preset** — duplicate an existing plan matrix in `/catalog` and tweak toggles in seconds.
  - **Non-PHI Diagnostics Inspector** — view a clinic's enabled docks, flags, meter usage, DB target mode (shared/BYO), and last sync timestamp without exposing a single byte of patient data.

### B. Adaptive `<90-Second` Clinic Owner Onboarding (`apps/web` `/onboarding`)
- Reads enabled docks & `feature_flags` for the clinic and shows **only the steps that actually apply**:
  - *WhatsApp Follow-ups Only clinic:* (1) Clinic Name & City → (2) WhatsApp Display Name & Language (`EN`/`हिन्दी`) → (3) Accept DPDP Notice → Done! (Skips NMC Reg No., Letterhead Calibrator, and Mic Test.)
  - *Billing Only clinic:* (1) Clinic Name & Address → (2) Optional GSTIN + UPI ID → Done!
  - *Core OPD / Full Suite clinic:* (1) Clinic Name & Slug → (2) Doctor Profile, NMC Reg No., Signature Upload → (3) A4/A5 Letterhead Mode + 1-click Test Print → (4) Optional Staff Invite → (5) Printable Desk QR & Consent Card → Done!
- Built-in 1-click helpers: **Upload Clinic Logo**, **Upload Doctor Signature**, **Download Desk QR & Consent Card PDF**.

### C. No-Code Super Admin Control Center (`apps/admin` `/system` Tabs)
1. **Integrations & Data Mode *(already built in `T-028`)*:** AI (`vertex_mumbai` / `azure_bedrock` / `gemini_dev`), Storage (`gcs` / `postgres`), Realtime (`durable-object` / `upstash` / `postgres`), Email OTP (`brevo` / `zeptomail`), WhatsApp (`meta_cloud` / `wa_me`), Data Mode (`synthetic` / `real`). Write-only encrypted secrets (`…1234` hint) + 1-click **Test Connection**.
2. **Branding *(new, `T-058`)*:** Platform logo (light/dark), favicon, app name, tagline, support email, support WhatsApp number, privacy/terms URLs.
3. **Domains & Email Auth *(new, `T-058`)*:** Configured hostnames (`<domain>`, `app.`, `admin.`, `api.`) + 1-click **Verify DNS / SPF / DKIM / DMARC** live check button.
4. **Drug Master — Starter List + 1-Click File Uploader *(new, `T-057`)*:**
   - **Day-1 Pre-Loaded Starter List:** Ship a clean, curated, pharmacist-reviewable **Common Indian OPD Medicines Starter CSV** (Top ~250–500 everyday GP brands & generics across fever/pain, GI/PPI, antibiotics, respiratory/allergy, diabetes, hypertension, vitamins, pediatrics — e.g. *Dolo 650, Calpol, Pan-D, Augmentin 625, Azithral 500, Montair LC, Telma H, Glycomet GP2, Ondem, Electral*) mapped with generic salts, FDC ingredients, Schedule H/H1/X flags, allergy groups, and deterministic max-daily-dose rules. Strictly built from open standard pharmacopoeia / generic INN + clean pharmacist-reviewed CSV (never scraped from 1mg/PharmEasy, per `AGENTS.md` A1 §4).
   - **Post-Launch 1-Click File Upload (Zero Code, Zero CLI):** When official **NRCeS CDCI** or an updated pharmacist brand list arrives days/weeks after launch, Super Admin opens `/system → Drug Master`, clicks **Upload File** (accepts official NRCeS CDCI CSV/ZIP or downloadable Clinic OS CSV template), reviews automatic validation + **Dry-Run Diff Preview** (`+added / updated / unchanged / invalid rows`), clicks **Apply & Publish** (idempotent upsert that preserves existing clinic custom brands & doctor formularies, rebuilds phonetic keys, logs to `platform_audit_events`), with **1-Click Rollback Last Import** snapshot safety.
5. **Legal & Contact *(new, `T-062`)*:** No-code editor for Company/Entity Name, Grievance Officer Name & Email, Support Email, Support WhatsApp, Registered Address, Effective Date, and Terms/Privacy/Refund markdown overrides (zero redeploy).
6. **Security, Backups & Ops *(new, `T-060`)*:** Latest backup timestamp/size/checksum, monthly restore drill status, storage & DB quota bars, **Global Maintenance Mode** toggle, per-clinic **Freeze** button, **Force Sign-Out All Sessions**, and **API Key / Encryption Key Version** status.

### D. Complete AI Scribe Usability Lifecycle — Synthetic-First → Safe Rollout → Improve After 10–15 Users (`T-057`)
- **Stage 1 — Pre-Launch Testing (100% Synthetic Data Only):**
  - All testing and eval gating run strictly on **synthetic data** (the 56-case eval set `c001`–`c056` + the 40-consult Hinglish set in `T-032`). Real patient audio or real prescriptions are **never** sent to AI Studio or any free tier (`AGENTS.md` A1 §3–4).
  - Hard CI/eval gate remains unchanged: **`0%` hallucinated doses and `≥ 92%` drug F1**.
- **Stage 2 — Day-1 Full Clinic Usability (Works With or Without Live AI):**
  - Clinics run the complete `a2` Consultation cockpit on Day 1 using **Quick Dictation**, **Repeat Last Rx** (tap-to-confirm doses), **Templates/Formulary**, and ultra-fast manual fillable boxes — even before live Vertex Mumbai Scribe is turned on for that clinic.
  - When live **Vertex AI Mumbai (`asia-south1`, Zero Data Retention)** passes the eval gate and is toggled ON per clinic, doctors get browser Silero VAD silence trim, AES-GCM IndexedDB offline resume, automatic 5-min raw-audio wipe, hover `source_quote` grounding, AMBER top-3 brand picker, and soft-red null-dose locking.
- **Stage 3 — Post-Launch Improvement Loop (After 10–15 Active Users):**
  - Collect strictly **non-PHI aggregate quality signals** (never raw audio, transcripts, or patient names/phones): average `edit_diff` edits per approved Rx, Finish → Approve duration, null-dose rate, and top unmatched brand strings filtered through `alias-learning.ts`'s zero-PII scrubber.
  - Display a **Scribe Readiness & Aggregate Quality Card** inside Admin `/system → AI Ops` (`b6`) alongside a 1-click per-clinic Scribe ON/OFF toggle and Go/No-Go progress bars (`≥ 70%` daily use, `≥ 75%` Rx approved with `≤ 2` edits, `0` unflagged hallucinations, `< 25s` Finish → Approve).
  - Turn recurring failure patterns into **new synthetic test cases** in `evals/`, re-verify `0%` hallucinated doses & `≥ 92%` drug F1 in CI, and publish improved prompts/brand aliases safely with zero risk to clinical safety.

---

## 4. Pillar 3 — Complete Branding, Logo Assets & Custom Domain Architecture (`T-058`)

### Exact Logo & Brand Asset Pack for Aditya to Provide
Drop these into a shared folder or attach in chat whenever ready (all transparent PNG/SVG except OG card):

| Asset | Dimensions / Format | Used Where |
|---|---|---|
| **Primary Logo Mark (Light bg)** | Square `1:1`, SVG + `1024×1024` PNG (transparent) | `apps/web`, `apps/public`, PDF header fallback, login card |
| **Primary Logo Mark (Dark bg)** | Square `1:1`, SVG + `1024×1024` PNG (transparent) | `apps/admin` Obsidian `#0B1120` sidebar & dark login |
| **Horizontal Wordmark (Light & Dark)** | ~`4:1`, SVG + PNG | `c1` Landing header, login screens, footer |
| **Favicon & App Icons** | `favicon.svg`, `32×32`, `180×180` (Apple), `192×192` & `512×512` (PWA) | All browser tabs, mobile home-screen shortcut |
| **Social / OG Share Card** | `1200×630` PNG | WhatsApp / LinkedIn preview for `c1` and `/p/*` links |
| **WhatsApp Business Profile Avatar** | `640×640` square PNG (safe inside circle crop) | Verified clinic/platform WABA avatar |
| **Email OTP Header Logo** | `240×60` PNG (hosted HTTPS) | Brevo / ZeptoMail OTP & magic-link emails |
| **Color Palette Confirmation** | Default: `#0F766E` (`clinical-teal`), `#0B1120` (`obsidian`), `#4F46E5` (`ai-indigo`) | Keep Stitch tokens or provide exact brand hex overrides |

> **Upload Security Rule:** Untrusted user-uploaded SVGs are **never** rendered inline as active DOM markup (prevents stored XSS). Platform/clinic logos uploaded through the Admin or Settings UI are validated by magic bytes and stored/served as PNG or WebP (or rasterized/sanitized strictly at build time for the static repo logo pack).

### Custom Domain & Subdomain Topology (Cloudflare DNS, ₹0 Proxy/SSL)
Assuming `<domain>` (e.g., `clinicos.in` or chosen domain):

| Hostname | Target | Purpose | Extra Protection |
|---|---|---|---|
| `https://<domain>` & `www.<domain>` | `apps/public` (CF Pages) | Landing `c1` + public patient routes `/p/*` | WAF + Bot Fight Mode + rate limits |
| `https://app.<domain>` | `apps/web` (CF Pages) | Doctor, Reception & Owner clinic app | Strict CSP + HSTS + CORS |
| `https://admin.<domain>` | `apps/admin` (CF Pages) | Super Admin Control Center | **Cloudflare Access (Zero Trust Email OTP)** + mandatory app TOTP 2FA |
| `https://api.<domain>` | `apps/api` (CF Worker custom domain) | Hono API + SSE Durable Object hub | Strict Origin/CORS allowlist + edge rate limits |

**Environment updates on domain switch:** update `BETTER_AUTH_URL=https://api.<domain>` (or cookie-sharing origin), `WEB_ORIGIN=https://app.<domain>`, `ADMIN_ORIGIN=https://admin.<domain>`, `PUBLIC_ORIGIN=https://<domain>`, and set `SameSite=Lax; Secure; HttpOnly` cookies cleanly.

### Email Authentication (Brevo OTP Deliverability & Anti-Spoofing)
Add in Cloudflare DNS (`DNS only` / gray cloud for TXT/CNAME):
- **SPF:** `TXT @` → `v=spf1 include:spf.brevo.com ~all`
- **DKIM:** Brevo-provided `mail._domainkey.<domain>` record
- **DMARC:** `TXT _dmarc` → start `v=DMARC1; p=quarantine; rua=mailto:dmarc@<domain>; pct=100` → tighten to `p=reject` after 14 clean days.
- Verify in `apps/admin` `/system → Domains` via the 1-click **Verify DNS & Email Auth** button (uses DNS-over-HTTPS query for SPF/DKIM/DMARC).

### Public Legal, Trust & Contact Us Suite (`T-062` — Zero-Code Editable in Admin)
Ship complete, live public pages on `apps/public` linked cleanly from **every footer** across `apps/public`, `apps/web`, and `apps/admin` (zero dead `#` links):

| Route | Page | What It Covers |
|---|---|---|
| **`/terms`** | Terms & Conditions | Pure OPD documentation software positioned outside CDSCO SaMD; Clinic = Data Fiduciary / Clinic OS = Data Processor; mandatory doctor review & sign-off; 5-min audio wipe; acceptable use; clear pilot/beta notice ready to swap with lawyer-reviewed text before the May 13, 2027 DPDP deadline |
| **`/privacy`** | Platform Privacy Policy | DPDP Act 2023 aligned: Mumbai data residency, 5-min ephemeral audio wipe, zero AI training on patient data, export/erasure rights, cookies/sessions disclosure, Grievance Officer contact |
| **`/security`** | Trust & Security | Plain-English summary for doctors & clinic owners (encryption, RLS clinic isolation, 5-min audio deletion, India-only AI, encrypted backups, responsible disclosure contact) |
| **`/refund-policy`** | Cancellation & Refund Policy | Monthly/annual plan cancellation, data export before closure, refund window — ready for Indian SaaS payment gateways |
| **`/contact`** | Contact Us & Inquiries | Zero-PII Demo / Support / Partnership inquiry form submitting straight into Super Admin `/requests` (rate-limited + anti-spam honeypot) + Support Email, WhatsApp Support link, IST support hours, and DPDP Grievance Officer details |

- **No-Code Admin Editor (`/system → Legal & Contact`):** Edit Entity Name, Grievance Officer Name & Email, Support Email, Support WhatsApp, Registered Address, Effective Date, and override Terms / Privacy / Refund markdown text with zero code changes or redeploys.

---

## 5. Pillar 4 — 10-Layer Anti-Hacking & Defense-in-Depth Security Hardening (`T-054`, `T-059`, `T-060`)

### Proposed Decision `D-035`: Mandatory Security Baseline Before Public GA

| Layer | Control | Already Built | New Work in This Plan |
|---|---|---|---|
| **1. Edge / DDoS / WAF** | Cloudflare Proxy + TLS 1.3 Full (Strict) + HSTS preload + Bot Fight Mode + Managed WAF (OWASP SQLi/XSS/RCE) + edge rate limits on `/api/auth/*`, `/api/public/*`, `/api/admin/*` | Cloudflare Workers + Pages | Owner enables WAF/TLS/Bot rules + optional **Cloudflare Access** in front of `admin.<domain>` (exact checklist in `docs/SECURITY-HARDENING.md`) |
| **2. HTTP Headers, CORS & Caps** | Strict `CSP` (no `unsafe-eval`, no external CDNs, locked `connect-src`, `frame-ancestors 'none'`), `HSTS`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` (stops `/p/rx/:token` leakage), `Permissions-Policy`, exact CORS allowlist (never `*` with credentials), Origin/CSRF check on state-changing routes, request body caps (`256 KB` JSON default, `16 MB` audio chunk, `5 MB` file upload) | Same-origin config, bundled fonts/icons | **`T-059`**: API security middleware in `apps/api`, `_headers` files in `apps/web`, `apps/admin`, `apps/public` + automated header/CORS/CSRF tests |
| **3. Auth & Sessions** | Better Auth passwordless Email OTP, mandatory Admin TOTP 2FA (12h freshness), `HttpOnly; Secure; SameSite=Lax`, Upstash distributed rate limits, constant-time PIN/OTP compare, 5-attempt/15-min lockout on `/p/rx/:token` | `T-009`, `T-024`, `T-031` | **`T-060`**: Admin 1-click **Force Sign-Out All Sessions** (per user / per clinic) + suspicious login audit highlight |
| **4. Database & Multi-Tenant RLS** | Forced RLS (`clinic_id` + `has_dock()`), `NOSUPERUSER`/`NOBYPASSRLS` app roles, Supabase `anon`/`authenticated` revoked, parameterized Drizzle/SQL only, zero browser-to-DB path | `T-005`, `T-018`, isolation tests | **`T-054`**: **Signed RLS session context (`D-014`)** (HMAC-SHA256 verified inside Postgres before Clinic #2+) + `alias_phonetics` `clinic_id` migration |
| **5. Upload & Content Safety** | Magic-byte inspection (PNG/JPEG/WebP/PDF/Opus), **block/refuse SVG uploads** (zero stored XSS), `Content-Disposition: attachment` + `nosniff`, per-clinic storage quotas, 5-min raw-audio wipe + buffer zeroing in `finally` | Size caps, quotas, 5-min wipe (`T-020`, `T-029`) | **`T-059`**: Shared magic-byte validator + anti-SVG guard on signatures, logos, lab PDFs, and paper Rx scans |
| **6. Webhooks & Public Routes** | Meta WhatsApp `X-Hub-Signature-256` HMAC timing-safe verification + timestamp replay check; uniform anti-enumeration responses & IP+slug rate limits on `/p/rx/:token`, `/p/checkin/:slug`, `/p/book/:slug`, `/p/tv/:deviceCode`; zero PII in public payloads/logs | Rate limits & zero-PII public DTOs (`T-043`, `T-044`, `T-046`) | **`T-053`**: Meta webhook HMAC verifier; **`T-059`**: anti-enumeration test suite across all public endpoints |
| **7. Residency & AI Egress** | Tested allowlist blocking `api.openai.com`, `api.anthropic.com`, `api.elevenlabs.io`, `generativelanguage.googleapis.com` in production; `GEMINI_DEV_SYNTHETIC_API_KEY` hard-blocked under `vertex_mumbai` / `real` mode; zero-PII logging | `T-019`, `T-028` | Continuous CI regression + verify no new SDKs bypass `@clinic-os/station/egress` |
| **8. Secrets & Key Rotation** | AES-256-GCM encryption for BYO DB URLs + HKDF integration secrets; zero secrets in repo/logs/messages; versioned key-wrap support (`CLINIC_DB_ENCRYPTION_KEY_PREV`) for zero-downtime rotation | AES-256-GCM + HKDF (`T-018`, `T-028`) | **`T-060`**: dual-key decrypt-fallback support + rotation runbook + confirm `backup_reader` password rotated |
| **9. Supply Chain & Repo Security** | Branch protection on `main` & `dev` (PR + green CI, no force push), GitHub Secret Scanning + Push Protection, Dependabot alerts, `pnpm audit --audit-level=high` CI gate, pinned versions, owner-only `deploy-production.yml` | Pinned deps, owner-only deploy (`D-020`) | **`T-060`**: CI `pnpm audit` gate + owner flips GitHub repo protection & Environment reviewer |
| **10. Kill Switches & DR** | 1-click **Freeze Clinic** (`423 Locked` for writes/API, audited) + **Global Maintenance Mode** (calm banner + read-only/admin bypass), 6-hourly GPG-encrypted `pg_dump` → GCS `asia-south1`, monthly automated restore test, quarterly offline-key restore drill | Backup/keepalive workflows (`T-015`, `T-029`) | **`T-060`**: DB-backed Freeze & Maintenance toggles in Admin `/clinics/:id` and `/system` |

---

## 6. Pillar 5 — Dedicated Claude + Antigravity Post-Launch Support & Bug Ops Project (`T-061`)

### Purpose (Proposed `D-036`)
Create a **separate, dedicated Support & Ops setup** ("**Clinic OS Support & Ops**") run jointly by **Claude** (triage, root-cause analysis, hotfix spec/review, patch release gating) and **Antigravity** (browser/offline bug reproduction, Stitch visual regression checks, isolated worktree hotfixes, full test/preview runs) so post-launch bugs and support tickets never mix with feature builds.

### Exact Files & Systems to Build in `T-061`
1. **`docs/SUPPORT-OPS.md`** — Complete post-launch handbook:
   - **Severity SLA Matrix:**
     - **P0 (Critical — breach, cross-clinic leak, outage, Rx wrong dose/safety bug):** Freeze/Maintenance in 5s → CF rollback in 30s → immediate hotfix branch `hotfix/H-###` off `main` → AGY fix + tests → Claude review → patch tag `vX.Y.(Z+1)` → Owner deploys.
     - **P1 (Major — broken login, approve, print, billing, WhatsApp):** same-day fix on `dev` → patch release.
     - **P2 (Moderate — single dock UI glitch, slow view):** next weekly batch.
     - **P3 (Minor / Feature Request):** backlog / `/requests`.
   - **Zero-PII Ticket Law:** NEVER paste patient names, phones, transcripts, audio, or prescriptions into GitHub issues, Claude chats, or logs. Use synthetic reproduction steps + non-PHI diagnostic IDs only.
2. **`.collab/ops/CLAUDE-SUPPORT-PROJECT-PROMPT.md`** — Ready-to-paste System Instructions for Aditya's dedicated Claude Project (**"Clinic OS Support & Ops"**): repo orientation, `AGENTS.md` laws, zero-PII enforcement, how to read GitHub Issues / CI logs / `.collab/ops/HEALTH.md`, how to write tight hotfix task files (`H-###`), PR review checklist, patch release gate (`vX.Y.(Z+1)`), and strict rule to never trigger production deploys.
3. **`.collab/ops/AGY-SUPPORT-PROMPT.md`** — Ready-to-paste Antigravity Support Engineer prompt: reproduce bug in Chromium (including offline/Wi-Fi-drop & 360px mobile), capture before/after screenshots, fix cleanly inside `.agents/worktrees/H-###`, pass `typecheck` + `lint` + `test` + `e2e` + `evals` (if scribe touched), open hotfix PR.
4. **`.collab/ops/INCIDENT-TEMPLATE.md` & `.github/ISSUE_TEMPLATE/bug-report.yml`** — Zero-PII structured bug report form (clinic UUID, dock ID, app/route, app version, online/offline state, HTTP status/error code, browser/OS, steps to reproduce, explicit PII warning checkbox).
5. **In-App Support Reporter (`apps/web` → `apps/admin` `/requests`)** — Quiet **"Report Bug / Need Help"** dialog inside Clinic Settings & shell footer. Auto-attaches strictly **non-PHI diagnostics** (`clinic_id`, `enabled_docks`, `active_flags`, `route`, `app_version`, `online_status`, `last_error_code`, `user_agent`) and submits straight into Admin **`/requests`** (type: `bug_report` | `feature_request` | `setup_help`). No external SaaS needed (₹0, India-resident!).
6. **Automated Health & Security Monitoring (GitHub Actions):**
   - `uptime-health.yml` (every 30 min on `main`): pings `api.<domain>/health` + loads `app.`, `admin.`, `<domain>`; opens/updates a GitHub issue on failure.
   - Weekly `pnpm audit --audit-level=high` + backup age + restore status summary appended to `.collab/ops/HEALTH.md`.
   - Existing `keepalive.yml` (daily Supabase ping), `db-backup.yml` (6-hourly GPG `pg_dump`), and monthly restore test.

### Post-Launch Operating Loop
```text
Doctor taps "Report Bug" in app (zero PHI)  ──┐
GitHub Issue / Uptime Alert fires          ──┼──► Admin /requests + GitHub Issues
Owner drops note in Support Claude Project ──┘              │
                                                            ▼
                                              Claude (HQ Support) triages P0–P3,
                                              writes H-### spec (or instant Freeze)
                                                            │
                                                            ▼
                                              Antigravity reproduces in browser,
                                              fixes on hotfix/H-### worktree, tests
                                                            │
                                                            ▼
                                              Claude reviews PR → green CI → merge
                                              Tag vX.Y.(Z+1) → Owner deploys prod
```

---

## 7. Complete Unified Wave Roadmap (`T-049`–`T-062`)

| Wave | Task | Scope | Parallelizable? |
|---|---|---|---|
| **Wave 5** *(Advanced Ops — finishes 24/24 Stitch)* | **`T-049`** | `paper-rx-scan` dock (camera/file upload + India-resident OCR/extract + strict null-dose gate) | Yes (3 worktrees) |
| | **`T-050`** | `mini-pharmacy` dock (`a8` `/ops/pharmacy` batch/expiry inventory + dispensing on `rx.approved`) | Yes |
| | **`T-051`** | `lab-lite` dock (`a8` `/ops/lab` orders, sample status, PDF reports via Station `storage`) | Yes |
| **Wave 6** *(Scale, Comms & RLS)* | **`T-052`** | `analytics` (extends `a9`) + `multi-location` (branch switcher & rollup) | Yes (3 worktrees) |
| | **`T-053`** | `whatsapp-delivery` Meta Cloud API + `X-Hub-Signature-256` webhook verifier + BYO patient-DB onboarding UI | Yes |
| | **`T-054`** | Signed RLS context (`D-014`) + `alias_phonetics` `clinic_id` migration & DB isolation tests | Yes |
| **Wave 7** *(Atomic Modularity, No-Code & Scribe Lifecycle)* | **`T-055`** | Smart `/` router, shared dynamic `<ClinicNavRail />`, `core.consult` / `patients.directory` gating, standalone Quick-Add fixes (`followup-reminders`, `billing`, `appointments`, `reception-queue:334`), single-dock standalone matrix tests | Seq before `T-056` |
| | **`T-056`** | `feature_flags` micro-feature API + SSE broadcast + grouped Admin toggle UI (`/clinics/:id`, `/system`) + audited `safety.*` override guard | After `T-055` |
| | **`T-057`** | 7 one-click Clinic Presets + Demo Seeder + Adaptive `<90s` Onboarding Wizard + **curated starter Common Indian OPD Medicines CSV (~250–500 non-scraped items)** + **1-click Admin Drug Master CSV/ZIP uploader (dry-run diff + rollback)** + **Scribe Readiness & Aggregate Quality Card (post-10–15-user zero-PHI loop)** | Parallel w/ `T-056` |
| **Wave 8** *(Branding, Legal, Anti-Hacking & Support Ops)* | **`T-058`** | Platform & Clinic Branding/Logo Control Center + Custom Domain/DNS/SPF/DKIM/DMARC Verifier + Aditya's logo integration | Yes (4 worktrees) |
| | **`T-059`** | API Security Headers (CSP/HSTS/no-referrer/Permissions-Policy), strict CORS/CSRF, body caps, Pages `_headers`, magic-byte & anti-SVG-XSS upload guard, public anti-enumeration tests | Yes |
| | **`T-060`** | Admin Security/Ops Console (Freeze Clinic, Global Maintenance Mode, Force Sign-Out Sessions, `CLINIC_DB_ENCRYPTION_KEY_PREV` rotation support) + `pnpm audit` CI gate + `docs/SECURITY-HARDENING.md` | Yes |
| | **`T-062`** | Public Legal, Trust & Contact Us Suite (`/terms`, `/privacy`, `/security`, `/refund-policy`, `/contact` w/ zero-PII form → Admin `/requests`) linked in all footers + no-code Admin `/system → Legal & Contact` editor | Yes |
| | **`T-061`** | Dedicated Claude + AGY Support & Ops Desk (`docs/SUPPORT-OPS.md`, `.collab/ops/*` prompts, `.github/ISSUE_TEMPLATE/bug-report.yml`, in-app zero-PII Report Bug modal, `uptime-health.yml`) + **`v2.0.0` release gate** | Final merge → tag `v2.0.0` |

### Proposed Decisions for HQ (Claude) to Ratify in `.collab/DECISIONS.md`
- **`D-033`:** Atomic Standalone Modularity — every dock and listed `feature_flags` micro-feature operates standalone with all other docks OFF, gated via DB + `<1s` SSE (`T-055`, `T-056`).
- **`D-034`:** 100% No-Code Operations — clinic presets, branding/logos, domain verification, **starter Indian drug list + 1-click CSV/ZIP import with rollback**, **synthetic-first Scribe lifecycle & zero-PII quality tuning**, **editable legal/contact pages**, and provider config all run via Admin/Settings UI (`T-057`, `T-058`, `T-062`).
- **`D-035`:** 10-Layer Defense-in-Depth Security Baseline mandatory before public GA / Clinic #2+ (`T-054`, `T-059`, `T-060`).
- **`D-036`:** Dedicated Post-Launch "Clinic OS Support & Ops" Claude Project + Antigravity workflow with zero-PII in-app bug reporting and P0–P3 hotfix SLAs (`T-061`).

---

## 8. Owner Action Checklist (What Only Aditya Can Do)

1. **Branding, Legal Details & Domain (before Wave 8 / `T-058`, `T-062`):**
   - Share your **logo files** per Section 4 (light/dark square mark, wordmark, favicon, OG card, WA avatar, email logo) + confirm whether to keep default Stitch colors (`#0F766E` / `#0B1120` / `#4F46E5`).
   - Confirm **Legal/Contact fields** (Entity/Brand Name, Support Email, Support WhatsApp number, City/Address, DPDP Grievance Officer name & email — editable later anytime in `/system → Legal & Contact`).
   - Pick/buy your **custom domain** and add it to **Cloudflare** (free plan).
2. **External Accounts (in regular Chrome/Safari):**
   - **Google Cloud India (`cos-billing`, `011500-A84CEA-31AA4D`):** ₹1,000 one-off UPI prepay + India tax info → project `clinic-os-india` → ₹800 budget alert → Vertex AI API + `asia-south1` GCS bucket (30-day `backups/` lifecycle) → SA `clinic-os-worker` (`Vertex AI User`, `Storage Object Admin`, **`Storage Legacy Bucket Reader`**) + JSON key.
   - **Meta WhatsApp Business Cloud API:** finish Indian SMS OTP verification when ready.
   - **NRCeS / SNOMED CT India (MLDS):** once the official CDCI ZIP arrives (even days after launch), upload it in **1 click** inside **`/system → Drug Master`** (no code or CLI needed). Day 1 runs smoothly on the pre-loaded Common Indian OPD Medicines starter list.
   - **Legal review before May 13, 2027 (DPDP deadline):** swap the starter `/terms` and `/privacy` drafts with lawyer-reviewed text directly inside `/system → Legal & Contact` once 5–10 clinics are paying.
3. **Cloudflare & GitHub Security Flips (10 minutes):**
   - Cloudflare DNS: connect `<domain>`, `app.`, `admin.`, `api.`; add Brevo SPF/DKIM/DMARC records; turn on **TLS Full (Strict)**, **HSTS**, **Bot Fight Mode**, **Managed WAF**, and optionally **Cloudflare Access** on `admin.<domain>`.
   - GitHub Repo Settings: enable **branch protection** on `main`/`dev` (PR + green CI, no force push), **Secret Scanning + Push Protection**, **Dependabot alerts**, and **required reviewer** on `deploy-production.yml`; confirm `backup_reader` password is rotated.
4. **Launch the Dedicated Support Project (after `T-061` merges):**
   - Create a new Claude Project named **"Clinic OS Support & Ops"** and paste `.collab/ops/CLAUDE-SUPPORT-PROJECT-PROMPT.md` as its instructions.
   - Keep a second lightweight Antigravity window/prompt using `.collab/ops/AGY-SUPPORT-PROMPT.md` for live bug reproduction & hotfixes.
5. **Production Deploy (owner-only, `D-020`):**
   - Trigger GitHub Actions → **`Deploy production`** on tag **`v2.0.0`** (never triggered by agents).
