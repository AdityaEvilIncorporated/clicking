# 08 — 10-Week Solo-Dev MVP Plan & Pilot Playbook

*Checked: December 19, 2026*

> **Summary:** One solo developer using AI coding agents can ship a clinic-ready MVP in **10 weeks** *only* by ruthlessly cutting non-core modules (QR self-check-in, full billing, ABHA APIs, template marketplaces) and spending Weeks 1–2 validating Hinglish ASR/LLM drug accuracy before writing UI code. Put a working scribe in **one friendly GP's clinic by Week 7** in shadow mode, then go live with real patient handoff in Weeks 9–10.

---

## 1. Ruthless Scope Discipline: What to Build, Cut, and Fake

### Build in MVP (Core Loop Only)
- Auth (Phone/Email OTP) + Roles (`doctor`, `receptionist`, `admin`) + Doctor profile (qualification, reg no., council, signature image, letterhead margins).
- Patient registry (multi-patient per phone, search by name/phone, allergies, past Rx timeline).
- Reception walk-in registration + live token queue (drag reorder, skip, cancel, call next, inline vitals, simple Cash/UPI fee paid toggle).
- Consultation screen: **Ambient Scribe** (Start/Finish) + **20-sec Quick Dictate** + **1-click Repeat Last Rx** + personal templates + 15 seeded GP protocols.
- Structured Rx review UI (GREEN/AMBER/RED grounding flags, hover source-quote, autocomplete against top-3,000 Indian drug master, deterministic allergy + duplicate-salt checks).
- Fan-out on Approve: immutable DB record, letterhead-calibrated A4/A5 PDF with bilingual dosage grid, instant reception print pop-up, WhatsApp PDF delivery.

### Cut from MVP (Push to V1/V2)
- QR self-check-in & live wait-time ETA links.
- Appointment slot booking calendar (use walk-in queue first).
- Full billing/refunds/GST invoicing (keep 1-click Cash/UPI fee tally only).
- Live ABDM/ABHA API certification (store ABHA text field only).
- Commercial DDI API (DrugBank/CIMS), pharmacy/lab modules, multi-location, analytics dashboard, patient portal login, TOTP 2FA.

### Fake (Wizard-of-Oz) for First 2 Weeks of Pilot
- **Drug Master Expansion:** Don't wait 3 weeks negotiating a CIMS/DrugSetu contract. Seed a pharmacist-reviewed **Top-500 GP brand list** + ask your pilot doctor for a photo of their last 50 prescriptions and preload **100% of their exact favorite brands** before Day 1.
- **WhatsApp Business API Onboarding:** Meta WABA verification + utility template approval can take 1–2 weeks. For Week 7–8 pilot tests, provide a 1-click **"Send via Clinic WhatsApp Web"** (`wa.me` deep-link with prefilled text + secure PDF URL) while WABA approves in parallel.
- **End-of-Day Owner Digest:** Send manually or via a simple cron email/WhatsApp message during pilot week 1 before automating.

---

## 2. Week-by-Week Build Plan (Solo Dev + AI Coding Agents)

*Workflow tip with AI agents: lock your Postgres SQL schema, TypeScript Zod contracts (`RxDraftSchema`), and golden eval fixtures first—AI coding agents write 3× cleaner code when given strict schemas and tests upfront.*

| Week | Milestone | Concrete Deliverables & Exit Criteria |
| :--- | :--- | :--- |
| **Week 1** | **Discovery + ASR/LLM Benchmark** | Interview 5 doctors + 3 receptionists. Record 30 simulated Hinglish consults. Benchmark **Gemini 2.5 Flash Native Audio** vs. **Sarvam Saaras v4 + Gemini 2.5 Flash**. Pick winning stack. |
| **Week 2** | **Eval Harness + Drug Master Seed** | Build `evals/run_eval.py` with 50 gold Hinglish cases. Hit **0% hallucinated doses** and **≥ 92% drug F1**. Seed NRCeS CDCI salts + pilot doctor's top 500 brands + `pg_trgm`/`dmetaphone` matcher. |
| **Week 3** | **Core Backend, Auth & Multi-Tenant DB** | Provision Supabase/RDS Mumbai (`ap-south-1`), Postgres RLS, audit log table, auth + roles, doctor profile, multi-patient-per-phone registry, and `consents` capture API. |
| **Week 4** | **Reception Front Desk & Realtime Queue** | Keyboard-fast walk-in check-in (< 15s), family picker, inline vitals/allergies, live token queue (SSE updates, drag reorder, skip/cancel), simple Cash/UPI fee paid toggle. |
| **Week 5** | **Audio Capture + Offline Buffer + Scribe Pipeline** | Browser `MediaRecorder` (Opus 24kbps), 15s chunked S3 upload, `Dexie.js` IndexedDB offline buffer, VAD silence trim, BullMQ worker calling ASR/LLM + deterministic validator. |
| **Week 6** | **Doctor Consultation & Rx Review Screen** | Queue sidebar, patient history bar, Ambient + Quick-Dictate buttons, structured Rx editor with GREEN/AMBER/RED flags, source-quote popover, allergy/duplicate-salt alerts, Repeat Last Rx, personal templates. |
| **Week 7** | **PDF/Print Engine + Reception & WhatsApp Fan-Out** | Playwright HTML→PDF with letterhead margin calibration (A4/A5) + deterministic English/Hindi dosage table; instant reception print pop-up; `wa.me` + Meta WABA Cloud API worker; 72h audio auto-delete lifecycle rule. |
| **Week 8** | **Hardening, Security & Shadow Rehearsal** | End-to-end tests, offline/hotspot drop drills, RLS isolation tests, bilingual DPDP desk tent card + consent copy. Run **2 days of shadow mode** in pilot clinic (record + inspect drafts without printing). |
| **Week 9** | **Live Pilot — Week 1 (1 Friendly Doctor)** | Go live for 20–40 real patients/day. **Sit physically in the clinic** for Days 1–3! Fix top misheard brands, letterhead alignment, and printer quirks every evening. |
| **Week 10** | **Pilot Iteration & Go/No-Go Decision** | Review Doctor Edit Rate, time-to-approve, and patient WhatsApp open rates. Close top 5 friction bugs. Decide: expand to Clinics 2–5 or pivot UX. |

---

## 3. How to Run the Pilot With One Friendly Doctor

1. **Pick the Right Pilot Doctor:** Choose a **General Physician or Internal Medicine doctor** seeing **25–45 OPD patients/day** with 1 receptionist, a decent desktop/laptop + printer, and moderate consultation length (4–8 minutes). Avoid ultra-high-volume 90-second clinics or complex surgical specialties for Pilot #1.
2. **Hardware Setup (Worth ₹2,500):** Buy a directional **USB desktop boundary/condenser mic** (e.g., Fifine/Boya) and place it on the doctor's desk facing both doctor and patient. Laptop mics next to ceiling fans destroy ASR accuracy.
3. **Consent Setup Before Patient #1:** Place the printed bilingual tent card on the desk and train the receptionist on the 5-second verbal/checkbox opt-in.
4. **3-Day On-Site Shadowing:** Never launch remotely. Sit in the corner (with patient consent) or at reception for 3 days. Watch *where* the doctor hesitates, which keyboard shortcut they wish existed, and why they edited a draft.
5. **Evening Tuning Loop:** Every night during Week 9, export anonymized edit diffs, add missed local brands to `doctor_formulary` and `alias_phonetics`, and deploy before 9 AM next morning. Doctors fall in love when bugs vanish overnight.

---

## 4. Pilot Success Metrics (Go / No-Go Bar at End of Week 10)

| Metric | Target (Go) | Red Flag (Fix Before Scaling) |
| :--- | :--- | :--- |
| **Daily Usage Retention** | Doctor uses Clinic OS on **≥ 70%** of daily OPD patients by Day 10 | < 40% (reverts to paper mid-day) |
| **Doctor Edit Rate** | **≥ 75%** of AI draft Rx approved with **≤ 2 field edits** | < 50% (fixing AI takes longer than typing) |
| **Clinical Safety (Hallucinations)** | **0** unflagged invented drugs or doses reaching approval screen | Any unflagged invented dose |
| **Time from Finish → Approve** | **< 25 seconds** median (including ~8s pipeline latency) | > 45 seconds |
| **Reception Check-In Speed** | **< 20 seconds** for returning patients; **< 35 seconds** new | > 60 seconds (queue piles up) |
| **Willingness to Pay** | Doctor says *"Don't turn this off"* and agrees to **₹1,499+/mo** after trial | *"Nice demo, I'll use it when free"* |

---

## 5. Opinionated Recommendation

- **Recommended Execution:** Treat **Weeks 1–2 (Benchmark + Eval Harness)** as sacred—never write a single React page until your pipeline hits ≥ 92% Hinglish drug accuracy on real noisy audio. Spend Week 9 physically inside your pilot clinic.
- **Fallback:** If ambient audio accuracy is still erratic in a chaotic noisy clinic during Week 8 shadow mode, ship **Quick Dictation Mode (20-sec post-patient voice wrap-up) + Repeat Last Rx + Instant Print/WhatsApp** as the live Week 9 workflow while tuning ambient mode in the background.
