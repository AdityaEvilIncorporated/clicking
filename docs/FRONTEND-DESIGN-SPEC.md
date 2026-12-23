> **The look in this file is retired (2026-12-24, D-041).** Colours, type, layout and movement come from `docs/DESIGN.md` and `designs/soma/`. What each screen does still applies.

# Clinic OS — Final Minimalist Frontend Design Specification

*Paste this entire file into your frontend design model (v0, Stitch, Claude, Gemini, Figma AI). Pairs with `MASTER-PLAN.md`.*

---

## 0. Minimalist Design Manifesto & Visual System (Read First)

**Core Design Philosophy: Calm, Spacious, Effortless, 1-Click.**
Indian clinics are noisy and fast (40–80 patients/day, 3–5 min/consult on 1366×768 clinic PCs, iPads, and mid-range Android phones under bright tube lights). The software must feel like a **breath of fresh air**—think **Linear + Apple Notes + Notion**, NEVER a crowded hospital ERP.

### Strict Minimalism Rules (Anti-"Hoch Poch" Guardrails)
1. **Airy, ultra-quiet surfaces:** Soft off-white canvas (`#F8FAFC`), crisp white workspace (`#FFFFFF`), thin `1px solid #E2E8F0` dividers, **zero heavy shadows, zero noisy badges, zero trial banners or quota counters on clinical screens**.
2. **Silence = Success (Kill Badge & Pill Soup!):**
   - **NEVER show `Verified` badges, `Quote` pills, or expanded transcript boxes by default.** If a medicine is verified, render it as clean, normal text!
   - **NEVER scatter permanent suggestion chip clouds under every text box.** Inputs look like clean, plain text boxes; quick suggestions appear **only when you click/focus into the box** (popover/autocomplete).
   - **ONLY draw attention to an exception:** e.g., a subtle red border on a missing dose field (`Select dose`), NOT a giant separate red alert banner + a red badge + red pills all at once!
3. **ONE Language at a Time (NEVER Mix English + Hindi Together!):**
   - Keep the UI and prescription in **one clean language** (default **English**). If the doctor wants Hindi (or regional) instructions for a patient, they switch a clean dropdown (`English ▾`) — never mash English and Hindi lines together on the same row.
4. **Never Render Engineering Slot Labels in UI Designs:**
   - Do **NOT** draw literal `slot: ...` text, dashed engineering boxes, or debug toggles (`All Docks ON`) on screen mockups. Modularity is invisible to the doctor.
5. **One Obvious Primary Action Per Screen:**
   - One solid Clinical Teal button (`#0F766E`); everything secondary is subtle ghost text or tucked neatly in `•••`.
6. **Tiny Navigation (Max 4–5 Items):**
   - **Doctor:** `Consult` · `Patients` · `Templates` · `Settings` *(Docks & Plan live inside Settings/Admin, never cluttering the consult screen)*
   - **Reception:** `Front Desk` · `Patients` · `Billing` *(if enabled)* · `Settings`
   - **Owner adds:** `Overview` · `Docks & Plan`
   - **Super Admin:** `Overview` · `Clinics` · `Requests` · `Plans & Docks` · `System`
7. **Colour Palette (Calm Daylight Contrast):**
   - Canvas `#F8FAFC` · Surface `#FFFFFF` · Hairline `#E2E8F0` · Primary Text `#0F172A` · Secondary `#64748B`
   - Primary CTA: Deep Clinical Teal `#0F766E` (hover `#115E59`) · AI Recording Pulse: Calm Indigo `#4F46E5`
   - **Exceptions Only:** Soft Amber (`#FEF3C7` / `#B45309`) for a fuzzy match needing a quick pick; Soft Red (`#FEE2E2` / `#B91C1C`) for a missing dose or allergy warning.
8. **Typography:** Clean `Inter` (14–15px body, crisp spacing, `tabular-nums` for vitals/doses/tokens). Minimum `40–44px` click targets; keyboard shortcuts (`⌘K` search, `⌘↵` approve). Keep top bar whisper-quiet (`48px` — clinic name, search, avatar only; hide `Synced` and `Quota` unless there is an actual warning/offline state).

---

## PART A — Clinic App (`apps/web` · 11 Consolidated Minimalist Pages)

*Consolidated ruthlessly from 25 pages into 11 calm, unified screens using clean tabs & slide-over drawers.*

### A1. Login & 3-Minute Setup (`/login`, `/onboarding`) · *All / Owner*
- **Login:** Single centered white card: Phone (`+91`) or Email → 6-digit OTP boxes → Workspace Picker (if multiple clinics). Zero clutter.
- **Onboarding (4 clean steps, skippable):** (1) Clinic Name & City → (2) Doctor Name, Qualifications, **NMC Reg No.**, Signature Upload → (3) Letterhead Calibrator (Blank vs. Pre-Printed toggle + mm margin sliders + **"Test Print"**) → (4) Done → lands straight in app.

### A2. Doctor Consultation Workspace (`/consult/:encounterId?`) — *HERO SCREEN · Doctor*
- **Design Essence:** Calm, uncluttered, spacious. Looks like a **modern clean writing pad on the left + a crisp printed prescription sheet on the right**. Zero banners, zero quota counters, zero badge clutter, strictly **ONE language at a time**.
- **Clean 2-Column Layout (1366×768+ Desktop):**
  - **Thin `56px` left icon rail** only (Queue opens cleanly from a top-left **`Queue (3) ▾`** pill popover so it doesn't eat 200px of screen width while the doctor is writing!).
  - **Left Pane (55%) — Simple, Clean Fillable Form:**
    1. **Clean Patient Header (1 single quiet line):**
       - Left: **`Ramesh Verma · 48M`** · subtle red pill `Allergy: Penicillin` · quiet vitals text `BP 140/90 · 100.2°F · 72kg` (clickable to edit).
       - Right: Clean **● Start Recording** button (solid indigo/teal) + `Dictate` icon + subtle `•••` menu (`Repeat Last Rx`, `Templates`, `Snap Old Rx`).
    2. **Clean Plain Text Boxes (No permanent chip clouds!):**
       - **Complaints:** Single clean input box (`Fever, dry cough x 3d`) — quick suggestions appear in a clean dropdown *only when clicked*.
       - **Diagnosis:** Single clean input box (`Acute Viral Fever`) with subtle inline `Provisional ▾` text.
    3. **Ultra-Clean Medicines Table (1 tidy row per medicine):**
       - Columns: **Medicine** (Name + quiet grey generic salt below) | **Frequency** (`1-1-1 ▾`) | **Timing** (`After food ▾`) | **Days** (`5d ▾`) | `×`
       - Clicking any cell (`1-1-1`, `After food`, `5d`) opens a crisp 1-click mini popover—**zero permanent pills cluttering every row!**
       - **Quiet Exception States:**
         - Verified medicine: **looks completely clean/normal** (no green badge, no expanded quote box! Clicking the subtle info icon on hover reveals the 1-line spoken quote).
         - Fuzzy match: subtle amber underline on the drug name → click picks from top 3.
         - Missing dose (`null`): just that one cell (`Select dose`) has a clean soft-red border → 1 tap picks `0-0-1` and resolves it. *(No redundant giant red banner above the table!)*
       - Bottom row: plain `Add medicine...` input with fast type-ahead autocomplete.
    4. **Clean 3-Column Bottom Row:** Three simple, matching text boxes side by side: **Tests** | **Advice** | **Follow-up** (`After 3 days ▾`).
  - **Right Pane (45%) — Crisp Live Prescription Paper Sheet:**
    - Top right quiet switcher: **`Preview`** | `History` *(plus clean 1-language selector `English ▾` — never mix two languages on the same sheet!)*.
    - **Generous White Paper Sheet on Soft `#F1F5F9` Backdrop:**
      - Clean Clinic Header (Name, Doctor Name, Degree, Reg No., Date) — or clean blank top margin if using pre-printed letterhead.
      - Patient Name/Age/Sex + Diagnosis.
      - Clean, spacious numbered **Rx table** in **one clean language** (left: `1. Dolo 650 Tab` + subtle grey `Paracetamol 650 mg`; right: `1-1-1 · After food · 5 days`).
      - Clean Tests, Advice, Follow-up, and Doctor Signature at bottom.
  - **Quiet Sticky Footer:**
    - Left: Minimal status only if blocked (`1 missing dose`) + subtle `Save draft` link.
    - Right: Single clean primary Teal button: **`Approve, Print & Send`** (`⌘↵`).

### A3. Reception Front Desk (`/reception`) — *Unified <20s Check-In + Queue + Print · Dock: `reception-queue`*
- Combines check-in, live queue, and approved-Rx print tray into **one calm, keyboard-first screen** (no tab-jumping!).
- **Left (34%) — Instant Walk-In Card:** Phone/Name search → shows **Family Member Chips** (`Ramesh 62M`, `Sunita 58F`, `+ Add Member`) → flat 1-row new patient fields → optional inline vitals (`vitals-panel`) → `Cash / UPI / Unpaid` pill (`fee-tally`) → consent check → big **"Issue Token (Enter)"**.
- **Center (42%) — Live Draggable Queue:** Doctor filter tabs, green **"In Cabin"** card at top, clean draggable waiting cards (`A-14`, wait time, vitals dot, fee dot) with quiet hover actions (**Call Next / Skip / Cancel**).
- **Right (24%) — Ready to Print Tray:** Approved prescriptions pop in live with big **"Print"** and **"WhatsApp"** buttons.
- Slots: `reception.toolbar`, `reception.side-panel`, `queue.card.badge`.

### A4. Patients Directory & Slide-Over Profile (`/patients`, `/patients/:id`) · *All clinical roles*
- Clean search table (Name, Phone, Family group, Allergies red pill, Last visit) + **1-click "Add to Queue"**.
- Clicking a patient opens a clean longitudinal chart: Demographics & allergies header + DPDP `•••` (**Export / Delete Patient**) + quiet vertical timeline of past prescriptions (1-click *"Repeat Rx"* & *"Reprint"*), vitals sparklines, and uploaded reports.
- Slots: `patient.profile.tab`.

### A5. Templates & Personal Formulary (`/templates`) · *Doctor · Dock: `templates-formulary`*
- Two clean tabs: **Protocols** (15 seeded + personal cards, 1-click Clone/Edit) and **My Top Medicines** (auto-learned top 60 brands with default 1-click dosage pills + **"+ Add Local Brand"**).

### A6. Billing & Day Close (`/billing`) · *Reception, Owner · Dock: `fee-tally` or `billing`*
- Minimalist top strip (`Total ₹ · Cash ₹ · UPI ₹ · Pending ₹`) + clean daily ledger. Automatically expands from simple Cash/UPI tally (`fee-tally`) into full itemized invoices, UPI QR modal, receipts & refunds when `billing` dock is ON.

### A7. Appointments (`/appointments`) · *Reception, Doctor · Dock: `appointments`*
- Airy Day/Week doctor slot grid + clean right-side booking drawer + 1-click **"Check In to Queue"**. Renders `<LockedFeatureCard />` when OFF.

### A8. Operational Docks — Pharmacy & Lab (`/ops/pharmacy`, `/ops/lab`) · *Pre-Coded Docks*
- **Mini Pharmacy (`mini-pharmacy`):** 2 quiet tabs — Live e-Rx Queue (FEFO batch auto-pick, GST print, H1 log) & Low-Stock/Expiry table.
- **Lab Lite (`lab-lite`):** Clean 4-column order strip (`Ordered → Collected → Result → Sent`), barcode print, PDF/value upload with Abnormal toggle.

### A9. Owner Overview & Analytics (`/overview`) · *Owner · Dock: `analytics` (basic summary in Core)*
- Calm 4-KPI row (Patients, Collections, Avg Wait, Scribe Adoption), 2 uncluttered charts (Daily Volume & Top Diagnoses), Branch filter (`multi-location`), and 9 PM WhatsApp Digest toggle. Slots: `dashboard.widget`.

### A10. Docks & My Plan (`/docks`) · *Owner, Doctor*
- Top slim plan strip (Plan Name, Custom `₹/mo`, Renewal Date, clean AI & WhatsApp `<QuotaPill />` bars).
- Clean 3-column **Feature Dock Grid** (Active green dot / Trial amber / Locked neutral) with 1-click **"Request Feature"** drawer (optional note) + **"My Requests"** status tab + *"Request something custom"* link.

### A11. Settings, Letterhead & Audit (`/settings`) · *Owner / Doctor*
- Clean left sub-menu: `Clinic & Branches` · `Doctor Profile & Signature` · `Letterhead Calibrator` (live A4/A5 mm sliders + test print) · `Team & Roles` · `Desk Consent Card (Print EN/हिं)` · `Enabled Dock Settings` (auto-rendered from Zod) · `Audit Log` (read-only filterable table) · `Offline Sync & Privacy`. *(Errors `403 Locked / 404 / Mic Help` use clean centered empty-state cards.)*

---

## PART B — Super Admin Control Center (`apps/admin` · 6 Consolidated Minimalist Pages)

*Separate subdomain, mandatory TOTP 2FA, clean high-density tables without visual noise.*

- **B1. Admin Login + 2FA (`/login`):** Centered email/password + 6-digit TOTP card.
- **B2. Overview (`/`):** 5 crisp KPIs (Active Clinics, MRR `₹`, Pending Requests badge, **Monthly AI+WA COGS vs. ₹1,000 Guardrail**, Avg Doctor Edit Rate) + Pending Requests quick-approve list + Quota Alerts.
- **B3. Clinics & Personalized Dock Control (`/clinics`, `/clinics/:id`) — *CORE ADMIN SCREEN*:**
  - Directory table + **"+ Onboard Clinic"** slide-over wizard (with live sidebar preview).
  - **Clinic Detail (4 clean tabs — not 9!):**
    1. **Docks & Quotas:** Clean grid of all 20 docks (`ON / OFF / Trial` switch, monthly quota input, live usage bar, version pin, automatic dependency check) — **1-click Save unlocks clinic live in <1s**.
    2. **Plan & Billing:** Base plan + custom `₹/mo` override, billing cycle, prepaid-until date, manual UPI/bank invoice ledger, admin notes.
    3. **Team & Usage:** Doctors/staff list, AI COGS vs. revenue margin, clinic edit-rate.
    4. **Support & Safety:** Read-only logged impersonate button (requires reason), suspend/export.
- **B4. Requests Inbox (`/requests`):** Clean split inbox (`New / Reviewing / Approved / Declined`) showing clinic margin + doctor note + 1-click **Approve Included / Grant N-Day Trial / Add +₹/mo / Decline with Reply**; tag free-text wishes.
- **B5. Plans, Dock Catalog & Matrix (`/catalog`):** 3 crisp tabs:
  - **Entitlement Matrix:** Colour-coded `Clinics × Docks` grid (click any cell to toggle/override).
  - **Plans Builder:** Create/edit `Starter / Growth / Pro` templates & default limits.
  - **Dock Catalog & Flags:** Edit Feature Store copy, status (`Beta/GA`), staged rollout flags, and maintenance banner composer.
- **B6. System, Drug Master & AI Ops (`/system`):** 4 crisp tabs:
  - **AI Ops:** Active model/prompt, gold-set eval scores, cost/consult, **Emergency Scribe Kill Switch**.
  - **Drug Master:** Upload brand CSV, approve clinic-submitted custom brands, edit Hinglish `alias_phonetics`.
  - **System Health:** `event_outbox` failed-event retry, Supabase cron ping status, R2 usage.
  - **Audit & DPDP:** Admin action logs & consent notice versions.

---

## PART C — Public & Patient Pages (`apps/public` · 5 Ultra-Minimal Mobile-First Pages)

*<100KB, zero app install, daylight-readable on `360px` Android screens, `EN / हिन्दी` toggle at top.*

- **C1. Minimalist Landing & Hinglish Demo (`/`):** Spacious hero (*"Talk naturally. Prescription printed & on WhatsApp in 10 seconds."*), clean interactive Hinglish audio → live Rx preview, simple interactive *"Toggle Only What You Need"* clinic configurator, Privacy strip (*5-Min Audio Wipe · Mumbai Hosted · Doctor Always Approves*), clear `₹/mo` pricing, WhatsApp demo CTA.
- **C2. PIN Gate & Patient Prescription Card (`/p/rx/:token`):**
  - **Step 1:** Clinic name + clean 4-digit keypad (*"Enter Birth Year or last 4 digits of phone"*).
  - **Step 2:** Crisp mobile medicine cards with large **Sun / Afternoon / Moon** icons (`1 — 0 — 1`), plain-language **English + Hindi** meal/duration text, advice, tests, follow-up *"Add to Calendar"*, sticky **"Download Official PDF"** button, and 1-tap 5-star emoji feedback.
- **C3. Waiting Room TV Board (`/p/tv/:deviceCode`):** Frameless 16:9 ultra-clean display — giant **`NOW SERVING: A-14`** in calm teal + next 5 tokens + bilingual Hindi/English headers + optional QR check-in corner. *(Dock: `tv-board`.)*
- **C4. QR Self-Check-In (`/p/checkin/:clinicSlug`):** 1-screen <20s mobile form: Phone → Family chip or Name/Age/Sex → quick symptom chips → unbundled bilingual DPDP toggles → giant **Token Card (`A-18`)**. *(Dock: `qr-checkin`.)*
- **C5. Online Booking & Printable Desk Consent Card (`/p/book/:slug`, `/p/privacy/:slug`):** Simple 3-tap slot picker (`appointments`) and crisp print-ready A5 bilingual desk tent card (*"Audio deleted within 5 minutes"*).

---

## Handoff Prompt for Your Frontend Design Model

> Design a **genuinely minimalist, calm, Apple/Linear-clean UI** for **Clinic OS** (React + Tailwind CSS + shadcn/ui).
>
> **Strict Anti-Clutter Rules (DO NOT VIOLATE):**
> - **ZERO developer/engineering labels** in the mockup (never draw `slot: ...`, dashed placeholder boxes, or debug toggles like `All Docks ON`).
> - **ZERO top trial banners, quota counters (`240/600`), or `Synced` status pills** on clinical screens.
> - **ZERO pill/badge soup:** Keep text boxes completely clean (suggestions appear only on click/focus, never as permanent chip rows). Do NOT show `Verified` badges or expanded AI quotes—verified items should look like normal clean text! Only highlight actual problems (a single soft-red border on an empty dose cell).
> - **ONE language at a time:** Render the entire UI and prescription preview in **clean English only** (with a subtle `English ▾` dropdown if the doctor chooses another language—never mix English and Hindi lines together).
> - **Clean 2-Column Doctor Screen (`A2`):** Thin `56px` left icon rail (Queue inside a clean top-left `Queue (3) ▾` popover, not a permanent extra column) + **55% airy fillable form** (plain boxes + clean 1-row-per-medicine table) + **45% spacious A4 white paper prescription preview** + ONE solid Teal button (**`Approve, Print & Send`**).
>
> Start with the 5 Hero Screens: **A2 (Doctor Consult)**, **A3 (Reception Front Desk)**, **B3/B5 (Super Admin Dock Control & Matrix)**, **A10 (Clinic Docks & Plan)**, and **C2 (Patient Mobile Rx Card)**.
