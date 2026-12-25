# Clinic OS — Final Complete Engineering & Design Master Plan

*Finalized: December 19, 2026 · Incorporating All 24 Stitch Designs + Calculated Motion & Loading System*
*Single Source of Truth for **Claude Code** + **Antigravity** in the GitHub Monorepo*

---

## 1. Product Vision, Positioning & Budget

- **Product:** **Clinic OS** — a calm, ultra-minimalist, modular OPD clinic management SaaS for **1–5 doctor Indian clinics** (25–80 patients/day), handling English, Hindi, and **Hinglish** speech + Indian pharmaceutical brand names (*Dolo 650, Pan-D, Augmentin 625, Telma H, Glycomet GP2*).
- **Core Promise:** *"Walk-in → Approved, Printed & WhatsApp-Delivered Prescription in under 3 minutes—with clean fillable boxes, 1-click popovers, a live A4 prescription preview, and ambient voice auto-fill."*
- **Bootstrap Cost Rule:** **Under ₹1,000/month out-of-pocket** until reaching **5 paying clinics** (~₹350–₹650/month actual variable cost). Per-clinic pricing target: **₹1,499–₹2,499/clinic/month** with personalized plans/quotas controlled by you (Super Admin).

---

## 2. Non-Negotiable Safety, Privacy & Compliance Rules

1. **Extractive Only — Zero Hallucination:** The AI is a transcription & formatting compiler, **never a doctor**. It never invents a diagnosis, suggests an unspoken drug, or guesses an unspoken dose/frequency/duration. Unspoken fields stay `null` and highlight **only that cell** in soft red (`Select dose ▾`), disabling Approve until tapped.
2. **Mandatory Doctor Review & Sign-Off:** AI creates drafts only. Nothing is finalized, printed, or sent until the doctor clicks **Approve, Print & Send**.
3. **5-Minute Audio Deletion:** Raw consultation audio is processed ephemerally and **permanently deleted within 5 minutes** of consultation finish. Zero long-term audio storage.
4. **Pure Documentation Positioning (Outside CDSCO SaMD):** Strictly OPD documentation & printing software—no AI diagnostic suggestions or automated dose calculations—staying outside CDSCO `CDSCO/MD/GD/MDSW/01/2026` SaMD regulation.
5. **100% India Data Residency + Zero AI Training:** All patient/Rx records and AI calls stay in **Mumbai (`ap-south-1` / `asia-south1`)**. Real patient audio is never sent to free AI tiers that train on data.
6. **Zero Upfront Lawyer Spend (Clean Path to May 13, 2027 DPDP Deadline):**
   - **Day 1 Built-In (₹0):** 5-min audio wipe, Mumbai hosting, Postgres RLS clinic isolation, append-only `audit_logs`, 1-click **"Export / Delete Patient"** (DPDP), mandatory NMC/IMC Rx fields (`Brand` + `Generic Salt`, doctor reg no., council, signature), PIN-gated WhatsApp Rx links, printable desk consent card, 1-page Beta Pilot Agreement.
   - **Funded From Revenue Once 5–10 Clinics Pay (before May 13, 2027):** Register an **LLP/Pvt Ltd** (~₹10k) + one-time tech lawyer review (~₹15k–₹25k) of 2-page SaaS Terms & Clinic DPA (Clinic = Data Fiduciary; Clinic OS = Data Processor).

---

## 3. Incorporated Design System (Locked From Stitch Archive)

All 24 Stitch HTML reference designs live in `/designs/stitch/stitch_e_signature_package_archive/` and lock our exact production visual tokens in `packages/ui/tokens.ts` and `tailwind.config.ts`:

### Locked Color & Surface Tokens
- **Clinic App (`apps/web`) & Public (`apps/public`):**
  - Canvas `#F8FAFC` (`light-background`) · Card `#FFFFFF` (`light-surface`) · Subtle Well `#F1F5F9` (`light-surface-container`) · Hairline Border `#E2E8F0` (`light-outline-variant`)
  - Ink `#0F172A` (`light-on-surface`) · Secondary Ink `#475569` (`light-on-surface-variant`) · Muted `#64748B` (`light-outline`)
  - Primary Action: **`#0F766E` (`clinical-teal`)** · Hover `#115E59` · Container `#CCFBF1` (`light-primary-container`)
  - AI Active Accent: **`#4F46E5` (`ai-indigo`)** · Container `#EEF2FF` (`ai-indigo-soft`)
- **Super Admin Control Center (`apps/admin`):**
  - Sleek Executive Sidebar: **`#0B1120` (`obsidian`)** + `#1E293B` (`dark-surface`) active item + luminous `#F8FAFC`/`#FFFFFF` workspace.
- **Exception-Only Safety Semantics:**
  - Verified / Active / Paid: `#15803D` / `#DCFCE7` (`safety-green`) *(Never shown as noisy `Verified` badges on normal medicine rows—silence = verified!)*
  - Fuzzy Match / Trial / >80% Quota: `#B45309` / `#FEF3C7` (`safety-amber`)
  - Missing Dose / Allergy Block / Kill Switch: `#B91C1C` / `#FEE2E2` (`safety-red`)

### Typography, Spacing & Offline-Safe Icons
- **Fonts:** `Inter` (UI + English Rx), `Source Code Pro` (tokens, reg numbers, quotas with `tabular-nums`), `Noto Sans Devanagari` (loaded *only* when user switches Rx/patient view to Hindi — **strictly ONE language rendered at a time, never mixed**).
- **Spacing Scale:** `gutter-xs: 4px`, `sm: 8px`, `md: 12px`, `lg: 16px`, `xl: 24px`, `section: 32px`. Radii: `sm: 4px`, `DEFAULT: 8px`, `lg: 12px`, `xl: 16px`, `full: 9999px`.
- **Offline-Safe Icons (Engineering Upgrade):** Stitch prototypes use Google Material Symbols CDN. In production React (`packages/ui`), use **`lucide-react`** (bundled SVG, zero network dependency) so icons **never** break into raw text ligatures when clinic Wi-Fi drops.
- **3 Polish Adjustments to Apply During React Conversion:**
  1. Ensure the thin `56px` left icon rail is present consistently on **A2 Consultation** (matching A3 & A10) and include a `History` tab next to `Prescription Preview` in the right pane.
  2. Replace raw HTML checkboxes on **B3 Dock Switchboard** with smooth tactile pill switches (`w-10 h-6 rounded-full` with spring thumb slide).
  3. Add the **Clinics Directory list + `+ Onboard Clinic` slide-over drawer** ahead of **B3 Clinic Detail**.

---

## 4. Calculated Motion, Loading & Micro-Interaction System

**Motion Philosophy:** *Clinical Calm & Instant Feedback.* Every animation must serve a real UX purpose (orientation, state clarity, or perceived speed), run exclusively on GPU-composited properties (`transform`, `opacity`), and respect `@media (prefers-reduced-motion: reduce)` cleanly. **Zero bouncy/playful gimmicks.**

### Timing & Easing Tokens (Synced With Stitch Tailwind Config)
| Token | Duration | Easing Curve | Used For |
| :--- | :---: | :--- | :--- |
| `duration-state-change` | **`100ms`** | `ease-out` | Button press (`active:scale-[0.98]`), focus ring, checkbox/pill switch slide, hover highlights |
| `duration-surface-exit` | **`150ms`** | `cubic-bezier(0.3, 0, 1, 1)` | Popovers closing, toast dismiss, modal exit |
| `duration-surface-enter` | **`200ms`** | `cubic-bezier(0.2, 0, 0, 1)` | Dropdowns (`Queue (3) ▾`, dose popovers), slide-over drawers, tab panel crossfade |
| `duration-feedback` | **`320ms`** | `cubic-bezier(0.16, 1, 0.3, 1)` | Prescription Approved checkmark morph, newly arrived Reception print card slide-in, live dock unlock pulse |

### Calculated Loading, AI & Edge-State Specifications
1. **Ambient Recording Active State (A2):**
   - `Start Recording` smoothly morphs (`200ms`) into an Indigo (`#4F46E5`) pill showing: subtle breathing dot (`opacity 0.4 ↔ 1.0`, `1.8s ease-in-out infinite`) + 5-bar real-time mic amplitude meter (`transform: scaleY()`, 60fps via `AnalyserNode`) + tabular elapsed timer (`02:14`) + `Finish` button.
2. **AI Extracting State (<8s post-Finish on A2):**
   - **Never show a blocking spinner modal!** Keep the patient header and live paper frame visible while Complaints, Diagnosis, and 3 Medicine rows display a calm directional shimmer (`linear-gradient` sweep `1.4s ease-in-out infinite`, `#F1F5F9 → #E2E8F0 → #F1F5F9`).
   - Subtle inline status text: *"Structuring prescription… audio deletes automatically after."*
   - When JSON arrives, fields populate cleanly with a `200ms` fade-in (`translateY(4px) → 0`), and any missing (`null`) dose cell pulses its soft-red border **once** (`300ms`) to guide the doctor's eye immediately.
3. **Approve, Print & Send Micro-Feedback (A2):**
   - Button text crossfades (`100ms`) to a crisp spinner while committing (`<300ms`), morphs into Emerald checkmark **`Approved`** (`320ms`), triggers print dialog + WhatsApp fan-out, and shows a quiet bottom-left toast (*"Sent to reception & WhatsApp · Next patient loaded"*).
4. **Live Realtime Queue & Print Tray Transitions (A3):**
   - New walk-in tokens and newly approved prescriptions slide in softly (`200ms`, `translateY(-6px) → 0`, `opacity 0 → 1`) with an optional subtle chime on reception print arrival.
5. **Skeleton Loading Screens (Every Data View):**
   - **App Cold Boot (<300ms):** Minimal centered `C` teal mark with subtle fade—never a heavy splash animation.
   - **Lists & Tables (Patients, Queue, Clinics, Requests):** Exact-height skeleton rows matching real row heights (zero Cumulative Layout Shift `CLS = 0`).
   - **Admin Live Dock Toggle:** Optimistic toggle slide (`100ms`) + Live Clinic Sidebar Preview item slides smoothly in/out (`200ms`).
6. **Edge & Error States (Must Ship in `packages/ui`):**
   - **Offline Hairline Bar:** Quiet `28px` amber strip at very top *only* when offline (`Offline · Changes saved locally — will sync automatically`).
   - **Locked Dock (`403`):** Calm centered `<LockedFeatureCard />` with lock icon, 1-line benefit, and `Request Feature` button.
   - **Empty States:** Quiet single-line guidance + 1 primary button (e.g., Reception empty queue: *"No patients waiting · Press N to check in a walk-in"*).
   - **Mic Permission Blocked:** Clean 2-step browser recovery card with instant fallback button *"Type or use Templates instead"*.

### Production CSS Motion Primitives (`packages/ui/src/styles/motion.css`)
```css
@keyframes breatheDot {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}
@keyframes waveBar {
  0%, 100% { transform: scaleY(0.35); }
  50% { transform: scaleY(1); }
}
@keyframes shimmerSweep {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(100%); }
}
@keyframes surfaceEnter {
  0% { opacity: 0; transform: translateY(4px); }
  100% { opacity: 1; transform: translateY(0); }
}
@keyframes queueSlideIn {
  0% { opacity: 0; transform: translateY(-6px); }
  100% { opacity: 1; transform: translateY(0); }
}
@keyframes toastSlideIn {
  0% { opacity: 0; transform: translateY(10px); }
  100% { opacity: 1; transform: translateY(0); }
}
@keyframes attentionPulseOnce {
  0%, 100% { box-shadow: 0 0 0 0 rgba(185, 28, 28, 0); }
  50% { box-shadow: 0 0 0 3px rgba(185, 28, 28, 0.22); }
}

.anim-breathe { animation: breatheDot 1.8s ease-in-out infinite; }
.anim-wave { animation: waveBar 1.1s ease-in-out infinite; transform-origin: center; }
.anim-surface-enter { animation: surfaceEnter 200ms cubic-bezier(0.2, 0, 0, 1) forwards; }
.anim-queue-enter { animation: queueSlideIn 200ms cubic-bezier(0.2, 0, 0, 1) forwards; }
.anim-toast-enter { animation: toastSlideIn 200ms cubic-bezier(0.2, 0, 0, 1) forwards; }
.anim-attention-once { animation: attentionPulseOnce 320ms cubic-bezier(0.16, 1, 0.3, 1) 1; }

.shimmer-box { position: relative; overflow: hidden; }
.shimmer-box::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.72) 50%, transparent 100%);
  animation: shimmerSweep 1.4s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .anim-breathe, .anim-wave, .anim-surface-enter, .anim-queue-enter,
  .anim-toast-enter, .anim-attention-once, .shimmer-box::after {
    animation: none !important;
    transition: none !important;
  }
}
```

### Required Reusable Components in `packages/ui/src/motion/` (Zero Third-Party Animation Bloat)
Build directly with CSS transitions + `lucide-react` (no Framer Motion dependency needed):
1. `ScribeRecordingBar` — `idle | recording | paused` pill morph (`200ms`), live `AnalyserNode` 5-bar waveform (CSS fallback), tabular timer, `Finish` CTA.
2. `ConsultExtractingSkeleton` — exact-height zero-CLS shimmer for Complaints, Diagnosis, and 3 Medicine rows + quiet caption (*"Structuring prescription · audio deletes automatically after"*); triggers `anim-surface-enter` on populate + `anim-attention-once` on any `null` missing-dose cell.
3. `ApproveActionButton` + `ClinicalToast` — `blocked | ready | saving | approved` state machine (`100ms` spinner → `320ms` emerald checkmark morph → bottom-left Obsidian toast).
4. `DockToggleSwitch` — tactile `w-10 h-6 rounded-full` switch (`100ms` thumb `translateX`) wired to `LiveSidebarPreview` (`200ms` item slide).
5. `Zero-CLS Skeletons & Guards` — `AppBootLoader`, `QueueSkeleton`, `TableSkeleton`, `AdminKpiSkeleton`, `OfflineHairlineBar`, `LockedFeatureCard`, `EmptyQueueState`, `MicBlockedRecovery`.

---

## 5. Complete Stitch-to-Code Screen & Route Map (All 24 Reference Files)

| App | Route | Stitch Reference File (`designs/stitch/stitch_e_signature_package_archive/...`) | Required Dock(s) |
| :--- | :--- | :--- | :--- |
| `packages/ui` | Design System / States | `s1_states_motion_loading_kit/code.html` | Shared Motion, Skeletons, Recording/Extracting & Edge States |
| `apps/web` | `/login`, `/onboarding` | `a1_login_3_min_setup/code.html` | Station |
| `apps/web` | `/consult/:encounterId?` | `a2_doctor_consultation_minimalist/code.html` | Station (+ `ambient-scribe`, `quick-dictate`, `vitals-panel`, `templates-formulary`, `safety-checks`, `bilingual-rx`) |
| `apps/web` | `/reception` | `a3_reception_front_desk/code.html` | `reception-queue` (+ `vitals-panel`, `fee-tally`) |
| `apps/web` | `/patients`, `/patients/:id` | `a4_patients_directory_profile/code.html` | Station (+ `vitals-panel`, `paper-rx-scan`) |
| `apps/web` | `/templates` | `a5_templates_formulary/code.html` | `templates-formulary` |
| `apps/web` | `/billing` | `a6_billing_day_close/code.html` | `fee-tally` or `billing` |
| `apps/web` | `/appointments` | `a7_appointments/code.html` | `appointments` |
| `apps/web` | `/ops/pharmacy`, `/ops/lab` | `a8_pharmacy_lab/code.html` | `mini-pharmacy` / `lab-lite` |
| `apps/web` | `/overview` | `a9_owner_overview_analytics/code.html` | Station (+ `analytics`, `multi-location`) |
| `apps/web` | `/docks` | `a10_docks_my_plan/code.html` | Station (Self-Serve Dock Store) |
| `apps/web` | `/settings` | `a11_settings_letterhead_audit/code.html` | Station (Letterhead, Staff, Dock Settings, Audit) |
| `apps/admin` | `/login` | `b1_admin_login_2fa/code.html` | Admin Core |
| `apps/admin` | `/` | `b2_admin_overview/code.html` | Admin Core |
| `apps/admin` | `/clinics` | `b3a_admin_clinics_directory_onboard/code.html` | Admin Core (Directory + Onboard Slide-Over Drawer) |
| `apps/admin` | `/clinics/:id` | `b3_clinics_dock_control/code.html` | Admin Core (Live Dock Switchboard) |
| `apps/admin` | `/requests` | `b4_requests_inbox/code.html` | Admin Core |
| `apps/admin` | `/catalog` | `b5_plans_catalog_matrix/code.html` | Admin Core (Matrix + Plans + Catalog) |
| `apps/admin` | `/system` | `b6_system_drug_master_ai_ops/code.html` | Admin Core (AI Ops + Drugs + Health) |
| `apps/public` | `/` | `c1_minimalist_landing_demo/code.html` | Public |
| `apps/public` | `/p/rx/:token` | `c2_patient_pin_rx_card/code.html` | `whatsapp-delivery` |
| `apps/public` | `/p/tv/:deviceCode` | `c3_waiting_room_tv_board/code.html` | `tv-board` |
| `apps/public` | `/p/checkin/:slug` | `c4_qr_self_check_in/code.html` | `qr-checkin` |
| `apps/public` | `/p/book/:slug`, `/p/privacy/:slug` | `c5_online_booking_privacy_card/code.html` | `appointments` / Station |

---

## 6. Modular "Main Station + Docks" Architecture

**Core Principle:** All 20 docks are pre-coded, migrated, and deployed in one modular monolith. Enabling a feature for a clinic is a **database row** (`clinic_dock_overrides` / `plan_docks`), instantly updating routes, sidebar, UI slots, and API permissions via **Server-Sent Events (SSE)** (<1s, zero deploy).

### The Six Ports (Zero Direct Cross-Dock Imports!)
1. **Transactional Event Bus (`event_outbox`):** Idempotent, retried typed events (`encounter.created`, `rx.approved`, `invoice.paid`).
2. **Named UI Slots (`<DockSlot />`):** Lazy-loaded (`React.lazy`) per dock; zero unused JS downloaded.
3. **Scoped API Router (`/api/d/<dock_id>/*`):** Middleware enforces `requireDock()` + `checkMeter()`.
4. **Isolated Data Namespace (`dk_<dock>_*`):** Every dock table has `clinic_id` + Postgres RLS `has_dock(clinic_id, '<dock>')`.
5. **Capability Registry (`capability('payments.record')`):** Decouples docks from partner dock IDs.
6. **Auto-Rendered Settings & Meters:** Each dock exports a Zod settings schema + monthly usage meters.

### 20 Pre-Coded Docks Catalog
- **MVP Docks (9):** `reception-queue`, `ambient-scribe`, `quick-dictate`, `templates-formulary`, `vitals-panel`, `safety-checks`, `bilingual-rx`, `whatsapp-delivery`, `fee-tally`.
- **V1 Docks (6):** `tv-board`, `qr-checkin`, `appointments`, `billing`, `followup-reminders`, `paper-rx-scan`.
- **V2–V3 Docks (5 + Shells):** `mini-pharmacy`, `lab-lite`, `analytics`, `multi-location`, plus empty shell docks (`abdm`, `patient-portal`, `teleconsult`, `specialty-packs`) so doctors can request them from Day 1.

---

## 7. AI Scribe, Drug Master & 100% Vendor-Swappable Free Stack (No Credit Card, India-Resident)

### AI Scribe & India-Resident Fallbacks
- **AI Scribe Primary (100% India-Resident):** **Google Vertex AI `asia-south1` (Mumbai)** using standard multimodal **`gemini-2.5-flash` (`generateContent` with inline/ephemeral Opus audio bytes, Zero Data Retention)** — ~**₹0.45–₹0.85/consult** with browser-side Silero VAD silence trim. *(Important: do NOT target the retired `gemini-live-2.5-flash-native-audio` Live WebSocket endpoint; verify active multimodal Flash model ID in `asia-south1` as Step 1 of T-012. `AI_MODE` = `mock` (CI) | `dev_synthetic` (AI Studio key, synthetic audio only) | `vertex_mumbai`; the dev key is hard-blocked under `vertex_mumbai` (D-027).)*
- **India-Resident Production Fallbacks (Zero Cross-Border Egress):**
  - **Fallback ASR:** **Azure OpenAI `centralindia` (Pune) / `southindia`** — `gpt-4o-transcribe` / `gpt-4o-transcribe-diarize` (supports 5s doctor voice clip lock).
  - **Fallback Extraction LLM:** **AWS Bedrock India Cross-Region Inference (`in.anthropic.claude-*`)** — routed strictly between **Mumbai (`ap-south-1`) and Hyderabad (`ap-south-2`)**.
  - **Strict Rule:** Direct non-India endpoints (`api.openai.com`, `api.anthropic.com`, `api.elevenlabs.io`, `generativelanguage.googleapis.com`) are **synthetic benchmark / eval-only** and blocked by a tested egress allowlist on production Workers.
- **Indian Drug Master (₹0 Clean Source):** **NRCeS SNOMED CT India Drug Extension / CDCI** + pharmacist-reviewed Top-500–3,000 Indian brands CSV + Pilot #1's exact brands + 1-click *"Add Custom Brand"*. 4-stage Postgres matcher (`doctor_formulary` → `pg_trgm` + `dmetaphone` + `alias_phonetics`). All allergy, duplicate-salt (FDC), Schedule H1/X, and max-dose checks are **100% deterministic code—never LLM**.

### No-Credit-Card, ₹0 Infra Stack (plan v4, D-023 to D-027; India-Resident & 100% Swappable)
Built for an Indian founder **without a credit card**: Oracle Cloud, Cloudflare R2 and WAL-G are removed. The only payment is a UPI prepaid top-up into Google Cloud India (Vertex AI + GCS, AI Pro monthly credits applied). Every layer sits behind a standard interface, swappable in **15 minutes**:

> **Changed by D-053 (2026-12-25):** production is our own server in Mumbai: Postgres 16 with both databases and the API, behind a Cloudflare tunnel. The rows below that name Supabase, Aiven or Workers are the earlier plan. How it runs now: `docs/HOSTING.md` and `docs/DEPLOY.md`.

| Layer | No-Credit-Card Provider | Card? | Standard Abstraction | Swap Path Later |
| :--- | :--- | :---: | :--- | :--- |
| **Control plane DB** (zero PHI, < 5 MB) | **Supabase Free Mumbai** project `cos-control`, plain Postgres (anon/authenticated revoked) | **NO** | `CONTROL_DATABASE_URL` + Drizzle / `postgres.js` | Restore dump to any Mumbai Postgres, swap URL |
| **Patient DB** (per clinic) | Default: **Supabase Free Mumbai** project `cos-patients` (shared, RLS `clinic_id` + `has_dock()`). Or the clinic's own Mumbai Postgres (BYO, AES-256-GCM-encrypted `patient_db_url`) | **NO** | `getClinicDb(clinicId)` with LRU connection cache | Move one clinic at a time: dump, restore, update `patient_db_url` |
| **Preview / test DB** | **Aiven Free** (Asia Pacific, not India-guaranteed), synthetic data only | **NO** | `PREVIEW_DATABASE_URL` | — |
| **Backups** | 6-hourly **GPG-encrypted `pg_dump`** of control plane + shared patient DB via GitHub Actions → **GCS `asia-south1`** `backups/`; monthly CI restore test; daily keep-alive | **NO** *(UPI GCP)* | `pg_dump` + GCS | Native PITR on a paid Mumbai Postgres at 15–20 paying clinics |
| **Auth & 2FA** | **Better Auth** in the control plane (Email/WhatsApp OTP + Admin TOTP 2FA) | **NO** | `packages/station/auth` | — |
| **Realtime** | **SSE** + **Upstash Redis Free** (ap-south-1); fan-out chosen by T-016 | **NO** | `packages/station/realtime` | Swap Redis URL |
| **Frontend & API** | **Cloudflare Pages** (web/admin/public) + **Cloudflare Workers / Hono** (api) | **NO** | Standard Hono API (VAD + PDF in the browser) | Hono container on Cloud Run / ECS Mumbai |
| **Object Storage** | **GCS `asia-south1`** (signatures, Rx PDFs) | **NO** *(UPI GCP)* | `packages/station/storage` | AWS S3 Mumbai |
| **AI Scribe** | **Vertex AI `asia-south1`** `gemini-2.5-flash` (generateContent); fallbacks Azure OpenAI centralindia, Bedrock India | **NO** *(UPI)* | Provider interface + `AI_MODE` + egress allowlist | Swap model ID via env |
| **WhatsApp** | `wa.me` links (pilot week 1), then **direct Meta Cloud API** (UPI/NetBanking prepaid) | **NO** | `docks/whatsapp-delivery` provider | Any BSP |

**Cross-DB rule:** entitlements and memberships live in the control plane; the patient DB keeps `clinic_docks_cache` and an active-membership mirror, refreshed through `event_outbox` and re-checked per request, so RLS stays SQL-only (D-024).

### Security & Keep-Alive Checklist
1. **No public DB API:** no browser-to-DB path; Supabase `anon`/`authenticated` revoked. Every query goes through the Worker API with verified Better Auth sessions **and** Postgres RLS (`clinic_id` + `has_dock()`).
2. **PHI only in patient DBs.** The control plane holds no patient data. BYO DB URLs are stored encrypted (AES-256-GCM, `CLINIC_DB_ENCRYPTION_KEY`).
3. **Keep-alive:** daily GitHub Actions ping of both Supabase projects (free projects pause when idle).
4. **Encrypted backups:** GPG to the owner's public key; the private key stays offline with the owner. Monthly restore test.
5. **Google Cloud India UPI setup (no card):** Billing Account Country = India, Currency = INR, Payment = Manual Payments (Prepay), UPI QR top-up, ₹800 budget alert.
6. **Unit economics (10 clinics):** infra ₹0/mo; Vertex AI + WhatsApp ≈ ₹4,500–₹5,500/mo vs ₹15,000–₹25,000/mo revenue.

### Core Station + Entitlements Tables (100% Standard PostgreSQL 16)
Same table contents; placement per D-024: control plane = clinics, users, sessions/accounts/verifications, clinic_memberships, docks, dock_versions, plans, plan_docks, clinic_subscriptions, clinic_dock_overrides, dock_requests, usage_meters, feature_flags. Patient DB = everything with PHI plus drug master, event_outbox, audit_logs and `dk_*` tables.
```sql
clinics, users (is_super_admin), sessions, accounts, verifications, -- Better Auth standard tables
clinic_memberships (role, doctor_profile jsonb),
patients (clinic_id, phone [NOT unique], full_name, age_years, sex, weight_kg, abha_number, allergies jsonb),
consents (clinic_id, patient_id, purpose, granted, notice_version, language),
encounters (clinic_id, patient_id, doctor_id, token_number, status, queue_position, vitals jsonb),
prescriptions (clinic_id, encounter_id, version, structured_rx jsonb, ai_draft_rx jsonb, edit_diff jsonb, approved_at, approved_by),
drugs_master, alias_phonetics, event_outbox, audit_logs (append-only!),
docks, dock_versions, plans, plan_docks, clinic_subscriptions, clinic_dock_overrides, dock_requests, usage_meters, feature_flags
```

---

## 8. GitHub Monorepo, Agent Collaboration & 10-Week Build Order

```text
clinic-os/
├── AGENTS.md & CLAUDE.md          # Identical rules for Antigravity & Claude Code
├── designs/stitch/                # All 24 Stitch HTML reference screens (source of visual truth)
├── docs/                          # MASTER-PLAN.md + research docs
├── apps/ (web/ · admin/ · public/ · api/)
├── packages/ (station/ · dock-sdk/ · ui/ · schemas/ · db/ · config/)
├── docks/ (<dock-id>/{manifest.ts, api/, ui/, db/migrations, db/seed.sql, tests/, README.md})
├── evals/  ·  tools/ (create-dock/ · dock-matrix-test/ · manifest-lint/)
```

### Claude Code + Antigravity Collaboration Rules (`AGENTS.md` / `CLAUDE.md`)
1. Lock `packages/schemas`, `packages/db` (Drizzle SQL migrations + RLS helpers), and `packages/ui` (Stitch tokens + motion + Lucide icons) first. Never edit `packages/station` from a dock PR.
2. **Zero Vendor Lock-In Rule:** Never import Supabase/Firebase/AWS-specific DB or Auth SDKs. Talk to Postgres via `DATABASE_URL`, Auth via Better Auth, Storage via S3 interface, and Realtime via `packages/station/realtime` SSE interface.
3. Create docks only via `pnpm dock:new <id>`. ESLint forbids `docks/A` importing `docks/B`.
4. Every dock ships RLS isolation tests (`has_dock()`), combination smoke tests, skeleton loaders, and `<LockedFeatureCard />`.
5. CI gates: TypeScript, lint, RLS isolation, dock matrix, AI evals (0% hallucinated doses, ≥ 92% drug F1), India-only network egress. **T-001** (scaffolding) has no locked tests; tests start from **T-004**.
6. **Parallel Split:** 1 dock = 1 branch/PR so Claude Code and Antigravity build separate docks simultaneously; Antigravity verifies rendered screens, animations, and offline flows in the browser against `/designs/stitch/`.

### 10-Week Execution Roadmap
- **Weeks 1–2:** Provision zero-card stack (**Aiven Free Postgres** or **Supabase Free Mumbai** as plain `DATABASE_URL` + **Upstash Redis Free** + **Cloudflare Pages/Workers** + **GCP India UPI Prepaid** for Vertex AI Mumbai & GCS Mumbai encrypted backups). Shadow 3 clinics, recruit 1 GP pilot, verify Vertex AI `asia-south1` multimodal `gemini-2.5-flash` (T-012 Step 1), benchmark 30 noisy Hinglish clips, build 50-case eval harness (0% invented doses), seed NRCeS salts + Pilot #1's top 500 brands.
- **Weeks 3–4:** Station + Postgres RLS + Better Auth (OTP + Admin 2FA) + SSE Realtime + Entitlements + `packages/ui` (Stitch tokens + motion/skeleton kit) + `pnpm dock:new` + Admin Overview/Clinics/Switchboard (`b1–b4`) + Reception Front Desk (`a3`).
- **Weeks 5–7:** Doctor Consultation Cockpit (`a2` with live A4 preview + recording/extracting motion states), Ambient & Quick Dictate (5-min wipe), Safety Checks, Bilingual Rx, Client-side PDF letterhead print, Meta WhatsApp PIN-gated Rx (`c2`), Fee Tally (`a6`), Onboarding (`a1`).
- **Week 8:** Admin Matrix/AI Ops (`b5–b6`), Clinic Dock Store (`a10`), empty V1/V2 shell docks, encrypted GCS backup restore drill, offline Wi-Fi drills, 2 days shadow mode.
- **Weeks 9–10:** Live Pilot #1 (on-site Days 1–3, nightly formulary tuning). **Go/No-Go:** ≥ 70% daily use, ≥ 75% Rx approved with ≤ 2 edits, 0 unflagged hallucinations, < 25s Finish→Approve → onboard Clinics #2–#10 at ₹0 infra cost!
