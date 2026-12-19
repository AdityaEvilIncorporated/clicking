# 00 — Clinic OS: Executive Summary & Action Plan

*Checked: December 19, 2026*

> **Summary:** Clinic OS has a real wedge in **paper-first 1–5 doctor Indian clinics**: neither global scribes (priced for US hospitals) nor legacy Indian EMRs (click-heavy, per-doctor seats) nail a **zero-friction, ambient-first OPD loop** from walk-in to WhatsApp/printed Rx in under 3 minutes. Success hinges on **Hinglish drug accuracy**, **zero hallucinated doses**, **sustainable AI unit economics (< ₹2/consult)**, and **DPDP/NMC compliance by design**.

---

## The 10 Most Important Decisions

1. **Product Positioning (`01-competitive-landscape.md`):**
   - **Decision:** Build an **AI-native OPD Clinic OS for 1–5 doctor paper-first clinics**, priced per-clinic (**₹1,499–₹2,499/mo** + fair-use scribe tiers) to undercut per-doctor SaaS lock-in (HealthPlix/Eka) and avoid 18% non-creditable GST sticker shock.
   - **Fallback:** Standalone **"Scribe Mode"** (₹799/doctor/mo) for doctors locked into an existing EMR.

2. **MVP Scope — Cut Hard (`02-feature-gaps.md`, `08-mvp-plan.md`):**
   - **Decision:** Move **quick vitals/allergies**, **multi-patient per phone (family linking)**, **pre-printed letterhead margin calibration**, **1-click Repeat Last Rx**, **20-sec Quick Dictation**, and a **simple Cash/UPI fee toggle** into MVP. Cut **QR self-check-in, full billing/refunds, wait-time ETAs, template marketplaces, ABHA APIs, and TOTP 2FA** to V1.
   - **Fallback:** Single-screen **Solo Doctor Mode** if Pilot #1 has no receptionist.

3. **ASR & Audio Economics (`03-asr-evaluation.md`):**
   - **Decision:** Run a 30-clip noisy Hinglish benchmark in Week 1 pitting **Gemini 2.5 Flash Native Audio** (~₹0.85/consult; Vertex AI `asia-south1`) against **Sarvam AI Saaras v4** (~₹4.13/consult diarized @ ₹0.59/min PAYG) + **client-side VAD silence trimming**. Default to Gemini 2.5 Flash Native Audio if it hits ≥ 92% drug accuracy—otherwise use Sarvam Saaras v4 with aggressive VAD + Quick Dictation nudges to protect margins.
   - **Fallback:** **Deepgram Nova-3** (pre-recorded diarized) for outage resilience, **Whisper Large v3 Turbo on Groq** (~₹0.40/consult) for 20-sec single-speaker Quick Dictation.

4. **LLM Extraction & Hallucination Prevention (`04-llm-pipeline.md`):**
   - **Decision:** Use **Gemini 2.5 Flash** (Vertex AI Mumbai, Zero Data Retention) in **Strict JSON Schema** mode as an *extractive compiler only*. Enforce `null` for unspoken doses, mandatory verbatim `source_quote` verification in deterministic code, speaker-role gating (ignore patient/relative prior meds), and RED UI blockers preventing approval of ungrounded or incomplete prescriptions.
   - **Fallback:** **Claude Haiku/Sonnet** on AWS Bedrock (`ap-south-1` Mumbai) or **GPT-4o mini** with enterprise ZDR.

5. **Evaluation Harness First (`04-llm-pipeline.md`):**
   - **Decision:** Build a 50-case Hinglish gold-transcript eval harness in Week 2 with **0% hallucinated doses** as a hard CI gate and **Doctor Edit Rate (≥ 75% approved with ≤ 2 edits)** as the production north-star metric.
   - **Fallback:** Manual clinician audit of 100% of first-week shadow transcripts before going live.

6. **Indian Drug Master & Clinical Safety (`05-drug-database.md`):**
   - **Decision:** Never scrape 1mg/PharmEasy in production and never use an LLM for safety checks. Combine **NRCeS CDCI / SNOMED CT India Drug Extension** (canonical generics + ATC classes) with a clean, pharmacist-reviewed **Top-3,000 OPD brand table** (preloading 100% of Pilot #1's favorite brands), Postgres `pg_trgm` + `dmetaphone` + personal-formulary fuzzy matching, and **100% deterministic allergy, duplicate-salt, Schedule H1/X, and max-dose checks**. Upgrade to licensed **CIMS India** or **DrugBank Clinical** in V1.
   - **Fallback:** 1-click **"Add Custom Brand to My Clinic"** so rare local brands never stall a live consultation.

7. **Full-Stack Architecture (`06-architecture.md`):**
   - **Decision:** Single **TypeScript modular monolith** (**Next.js PWA + Fastify/Hono + BullMQ + PostgreSQL 16 with RLS + Redis + SSE**) hosted 100% in **Mumbai (`ap-south-1` / `asia-south1`)**. Capture audio as 15-sec **24kbps Opus chunks** buffered in **`Dexie.js` IndexedDB** for flaky-Wi-Fi survival. Render letterhead-calibrated PDFs via Playwright; deliver WhatsApp directly via **Meta Cloud API** (₹0.115 + 18% GST per utility message).
   - **Fallback:** Supabase Mumbai + Vercel Mumbai + single worker container for < ₹4,000/mo pilot infra; `wa.me` 1-click WhatsApp Web share while Meta WABA approves.

8. **Compliance, Privacy & SaMD Boundary (`07-compliance-and-security.md`):**
   - **Decision:** Design for **DPDP Rules 2025** (enforced **May 13, 2027**) now: unbundled bilingual consent (recording separate from WhatsApp), desk notice card, **72-hour raw audio auto-deletion**, 100% India residency, immutable audit logs, and **NMC/IMC mandatory Rx fields** (`Brand (GENERIC SALT)`, doctor reg no., Schedule H1/X tags). Keep the product strictly **clinical documentation only** (no AI diagnosis/dosing suggestions) to stay outside **CDSCO SaMD (`CDSCO/MD/GD/MDSW/01/2026`)**.
   - **Fallback:** In-memory transient audio processing (zero audio persisted to S3) for privacy-sensitive clinics.

9. **10-Week Pilot Strategy (`08-mvp-plan.md`):**
   - **Decision:** Target **1 friendly GP clinic** (25–45 patients/day, 1 receptionist), supply a ₹2,000 directional USB desk mic, run 2 days of shadow mode in Week 8, and sit physically inside the clinic Days 1–3 of Week 9 iterating nightly on edit diffs.
   - **Fallback:** Launch Week 9 live with **Quick Dictation + Repeat Last Rx + Print/WhatsApp** if chaotic clinic acoustics delay ambient accuracy.

10. **Pre-Launch Legal Review (`07-compliance-and-security.md`):**
    - **Decision:** Before charging Clinic #1, spend ₹25k–₹50k on an Indian health-tech privacy lawyer to vet your **clinic DPA**, **bilingual recording consent for multi-speaker rooms**, **state OPD record retention period**, **CDSCO SaMD boundary**, and **OTP-gated WhatsApp PDF links**.
    - **Fallback:** Keep initial friendly-doctor pilot under a written pilot agreement with explicit patient opt-in and zero audio storage until counsel signs off.

---

## The 5 Things to Do This Week

1. **Shadow 3 Real Clinics & Run the 15 Discovery Questions (`09-risks-and-questions.md`):** Sit inside 2–3 GP/physician clinics for 30 minutes each, observe check-in and prescription writing, collect answers to all 15 questions, and recruit **1 friendly pilot doctor**.
2. **Collect Your Pilot Doctor's Real Formulary & Stationery:** Ask your pilot doctor for (a) a blank sheet of their current letterhead (measure exact mm margins) and (b) 30 anonymized/de-identified past prescriptions so you know their top 60 brands and dosage shorthand.
3. **Record 30 Noisy Hinglish Benchmark Clips (`03-asr-evaluation.md`):** Record 20–30 realistic Hinglish consults (with ceiling fan noise, interruptions, and top Indian brands) using browser `MediaRecorder` + a ₹2,000 USB desk mic.
4. **Run the Head-to-Head ASR/LLM Bake-Off:** Test **Gemini 2.5 Flash Native Audio (Vertex AI Mumbai)** vs. **Sarvam AI Saaras v4 + Gemini 2.5 Flash** on those 30 clips; measure **drug entity F1, dose hallucination rate, p95 latency, and INR cost/consult**.
5. **Apply for Prerequisite Accounts Early (Avoid Week 7 Blockers):** Start verification for **Meta WhatsApp Business Cloud API** (takes 1–2 weeks), register for **NRCeS / SNOMED CT India Drug Extension** access, and set up **GCP Mumbai (`asia-south1`) / AWS Mumbai (`ap-south-1`)** billing accounts.

---

## Document Index

- [01-competitive-landscape.md](./01-competitive-landscape.md) — Global & Indian competitors, pricing, and small-clinic gaps
- [02-feature-gaps.md](./02-feature-gaps.md) — Review of your feature list, impact/effort ranking, and delight features
- [03-asr-evaluation.md](./03-asr-evaluation.md) — Hinglish ASR engine comparison, unit economics, and benchmark plan
- [04-llm-pipeline.md](./04-llm-pipeline.md) — JSON schema, anti-hallucination guardrails, model tiering, and eval harness
- [05-drug-database.md](./05-drug-database.md) — Indian drug master sourcing, licensing, fuzzy matching, and safety checks
- [06-architecture.md](./06-architecture.md) — Full stack, Mermaid diagram, Postgres schema, audio/offline, and fan-out
- [07-compliance-and-security.md](./07-compliance-and-security.md) — DPDP Rules 2025, NMC, ABDM, CDSCO SaMD, and lawyer checklist
- [08-mvp-plan.md](./08-mvp-plan.md) — 10-week solo-dev build schedule, cuts, Wizard-of-Oz, and pilot playbook
- [09-risks-and-questions.md](./09-risks-and-questions.md) — Top risks with mitigations and 15 pre-build discovery questions
