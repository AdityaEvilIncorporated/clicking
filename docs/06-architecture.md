# 06 — System Architecture & Full-Stack Blueprint

*Checked: December 19, 2026*

> **Summary:** Optimize for **one solo developer shipping fast with AI coding agents**, **India-resident data (`ap-south-1` / `asia-south1`)**, and **graceful survival of flaky clinic Wi-Fi**. Use a **TypeScript modular monolith** (**Next.js PWA** + **Fastify/Next API + BullMQ worker** + **Supabase/Managed PostgreSQL 16 with RLS** + **Redis**) plus a small **Python FastAPI AI sidecar** only if needed (or keep extraction inside Node/TS workers to avoid two languages in MVP!). Print reliably via server-rendered HTML→PDF (Playwright/WeasyPrint) with client-side browser print dialog + optional local print agent later.

---

## 1. System Architecture Diagram

```mermaid
flowchart TB
    subgraph Clinic["Clinic Local Network (Flaky Wi-Fi Tolerant)"]
        Rec["Receptionist Browser (Next.js PWA)"]
        Doc["Doctor Laptop/Tablet (Next.js PWA + IndexedDB Audio Buffer)"]
        Print["Clinic Laser/Thermal Printer"]
    end

    subgraph Edge["Cloud Edge — India Region (Mumbai: ap-south-1 / asia-south1)"]
        API["Core API & Realtime Gateway (TypeScript / Fastify + SSE/WS)"]
        Queue["Job Queue (Redis + BullMQ)"]
        Worker["AI & Fan-Out Worker (Audio -> ASR/LLM -> Drug Validator -> PDF/WA)"]
    end

    subgraph Data["Data & Storage — India Region"]
        PG[("PostgreSQL 16 (RLS Multi-Tenant, pg_trgm, Audit Log)")]
        Obj[("Object Storage (S3/GCS Mumbai — Encrypted Audio & Rx PDFs)")]
    end

    subgraph External["External APIs"]
        AI["Vertex AI Gemini 2.5 Flash (asia-south1) / Sarvam Saaras v4"]
        WA["WhatsApp Business Cloud API (Meta India)"]
        ABDM["ABDM Gateway (V1: M1/M2)"]
    end

    Rec <-->|"HTTPS + SSE Realtime Queue"| API
    Doc <-->|"HTTPS + Chunked Audio Upload (10-15s Opus)"| API
    Doc -->|"1-Click Print PDF"| Print
    Rec -->|"Instant Approved Rx Pop-up -> Print"| Print

    API <--> PG
    API --> Obj
    API --> Queue
    Queue --> Worker
    Worker <--> PG
    Worker <--> Obj
    Worker <--> AI
    Worker --> WA
    Worker -.->|"V1"| ABDM
```

---

## 2. Full-Stack Recommendations (With Reasons & Fallbacks)

| Layer | Recommended Choice | Why (For a Solo Dev + AI Agents) | Fallback |
| :--- | :--- | :--- | :--- |
| **Frontend (PWA)** | **Next.js (App Router) + React + TypeScript + Tailwind + shadcn/ui + Serwist (PWA)** | Best AI coding-agent fluency; installs on doctor iPads/laptops & reception PCs; IndexedDB (`Dexie.js`) gives rock-solid offline buffering. | Vite + React SPA (simpler routing if you don't need SSR). |
| **Backend API & Workers** | **Single TypeScript Modular Monolith (Fastify or Hono + BullMQ on Redis)** | One language across frontend, backend, and Zod schemas; eliminates microservices tax and cuts dev time by 40%. | Python FastAPI (if you want heavier ML/audio tooling in Python). |
| **Database** | **PostgreSQL 16+ (AWS RDS `ap-south-1` or Supabase Mumbai)** | Rock-solid ACID transactions, Row-Level Security (RLS) for multi-tenancy, `pg_trgm` + `fuzzystrmatch` for drug matching, `JSONB` for Rx drafts & diffs. | Neon Postgres (only if Mumbai region meets latency & DPDP needs). |
| **Realtime Queue** | **Server-Sent Events (SSE) backed by Redis Pub/Sub** (or Supabase Realtime) | Receptionist drag-reorder and doctor "Approve" fan-out are mostly server→client push; SSE auto-reconnects cleanly over flaky Indian Wi-Fi without WebSocket proxy headaches. | WebSockets (`Socket.io` / Supabase Realtime). |
| **Audio Capture & Chunked Upload** | **Web Audio API + `MediaRecorder` (`audio/webm;codecs=opus` @ 24kbps) + 15-sec chunk upload to S3/GCS presigned URLs + IndexedDB local fallback** | 7 min of 24kbps Opus ≈ **1.25 MB** (tiny even on 4G!). Chunked upload means a browser crash or power cut loses at most 15 seconds, never the whole consultation. | Single-file upload on Finish (only acceptable for 20-sec Quick Dictation). |
| **Offline Buffering** | **`Dexie.js` (IndexedDB) + Background Sync Queue** | If broadband drops mid-consult, audio chunks and manual Rx edits persist locally in IndexedDB and auto-flush when Wi-Fi or mobile hotspot reconnects. | Local clinic Edge Mini-PC (overkill for MVP; reserve for V2 polyclinics/hospitals). |
| **PDF & Print Service** | **Server-side HTML/CSS → PDF via Playwright (or `@react-pdf/renderer`)** | Exact millimeter margins (`@page { size: A4; margin-top: 42mm; }`) for pre-printed clinic letterheads, crisp Devanagari/regional Unicode fonts (Noto Sans), instant browser `window.print()` or silent kiosk print via Chrome `--kiosk-printing`. | WeasyPrint (Python) or browser-only `@media print` CSS (less consistent across clinic PCs). |
| **WhatsApp Delivery** | **Meta WhatsApp Business Cloud API (Direct, no BSP markup)** | Direct Meta India utility template rate is **₹0.1150 + 18% GST** (~₹0.136/msg) ([SMStake / Meta India rate card](https://business.whatsapp.com/products/platform-pricing)); zero ₹2,500/mo BSP SaaS markup. | Interakt / AiSensy / Gupshup (if you want faster managed WABA onboarding during pilot). |

---

## 3. Core PostgreSQL Schema (Multi-Tenant + Audit-Ready)

Every tenant-scoped table includes `clinic_id UUID NOT NULL` enforced by **Postgres Row-Level Security (RLS)** via `SET LOCAL app.clinic_id = '...'` inside every DB transaction—preventing cross-clinic data leaks even if an application query misses a `WHERE` clause.

```sql
-- Tenancy & Identity
clinics (id, name, address, phone, letterhead_config jsonb, settings jsonb, created_at)
users (id, phone, email, name, auth_provider_id, created_at)
clinic_memberships (id, clinic_id, user_id, role -- owner|doctor|receptionist|nurse
  , doctor_profile jsonb -- qualification, reg_no, council, signature_url, token_prefix
  , active bool)

-- Patients (Supports multiple family members per phone!)
patients (id, clinic_id, phone, full_name, dob, age_years, sex, weight_kg,
  abha_number, abha_address, allergies jsonb, chronic_conditions jsonb, created_at)
-- Index: (clinic_id, phone), trigram index on full_name

-- Consent Records (DPDP Act 2023)
consents (id, clinic_id, patient_id, purpose -- 'ambient_recording'|'whatsapp_rx'|'abdm_share'
  , granted bool, version text, language text, captured_by uuid, captured_at timestamptz, withdrawn_at timestamptz)

-- Live Queue & Visits
encounters (id, clinic_id, patient_id, doctor_id, token_number text, status -- waiting|in_consult|completed|skipped|cancelled
  , queue_position int, vitals jsonb, fee_amount_inr int, payment_mode text -- cash|upi|card|unpaid
  , started_at, finished_at, created_at)

-- Ambient Scribe & Immutable Prescriptions
scribe_sessions (id, clinic_id, encounter_id, audio_object_keys text[], duration_sec int,
  asr_provider text, transcript jsonb, ai_draft_rx jsonb, status text, audio_expires_at timestamptz)
prescriptions (id, clinic_id, encounter_id, patient_id, doctor_id, version int,
  structured_rx jsonb, approved_at timestamptz, approved_by uuid, pdf_object_key text,
  edit_diff jsonb, delivery_status jsonb) -- Immutable once approved_at IS NOT NULL!

-- Drug Master & Doctor Personal Formulary
drugs_master (id, brand_name, generic_salts jsonb, strength, form, schedule -- OTC|H|H1|X
  , snomed_cdci_code, max_daily_dose_mg, search_phonetic text)
doctor_formulary (clinic_id, doctor_id, drug_id, usage_count int, default_sig jsonb)
templates (id, clinic_id, doctor_id, name, trigger_tags text[], template_rx jsonb, is_system bool)

-- Append-Only Audit Log (No UPDATE/DELETE grants for app role!)
audit_logs (id bigserial, clinic_id, actor_user_id, action text, entity_type text,
  entity_id uuid, metadata jsonb, ip_address inet, created_at timestamptz)
```

---

## 4. Fan-Out Workflow on Doctor "Approve & Sign"

When the doctor clicks **Approve**:
1. **Atomic DB Commit:** Write immutable `prescriptions` row + `audit_logs` entry + increment `doctor_formulary.usage_count` + update `encounter.status = 'completed'`.
2. **Immediate UI Feedback (< 300ms):** Render print-ready PDF (or stream via BullMQ priority queue in < 1.5s) and trigger SSE event `prescription.approved` to the clinic's reception channel.
3. **Parallel Async Jobs (BullMQ with retries + dead-letter queue):**
   - **Job A — PDF Generation:** Render clinic-branded (or letterhead-calibrated) A4/A5 PDF + bilingual patient dosage sheet → save to encrypted S3/GCS Mumbai (`ap-south-1`).
   - **Job B — Reception Fan-Out:** Push signed PDF link via SSE to receptionist dashboard (audible ping + 1-click **Print / Reprint** button).
   - **Job C — Patient Fan-Out:** Send WhatsApp Utility template with secure time-limited PDF link (or media attachment) if patient granted `whatsapp_rx` consent; fallback to SMS link if WhatsApp undelivered.
   - **Job D — Audio Deletion Schedule:** Tag `scribe_sessions.audio_expires_at` per retention policy (e.g., 24h–7d auto-purge via S3 lifecycle rule).

---

## 5. Opinionated Recommendation

- **Recommended Infrastructure:** Host on **AWS Mumbai (`ap-south-1`)** (ECS Fargate / Railway or Render Mumbai if available, RDS Postgres 16, ElastiCache Redis, S3 with KMS encryption) + **Google Vertex AI (`asia-south1`, Mumbai)** for Gemini 2.5 Flash. Every byte of PHI stays inside India from Day 1.
- **Fallback (Faster Solo MVP Launch):** **Supabase (Mumbai region `ap-south-1`)** for Postgres + Auth + Realtime + Storage, **Vercel (Mumbai edge)** for Next.js PWA, and a single **DigitalOcean Bangalore / AWS Mumbai** container for BullMQ workers + Playwright PDF rendering. Monthly pilot infra cost: **< ₹4,000/month**.
