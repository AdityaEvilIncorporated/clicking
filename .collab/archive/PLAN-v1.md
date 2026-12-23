# Plan — Clinic OS
project: Clinic OS (AI-native OPD clinic OS for 1–5 doctor Indian clinics)
repo: AdityaEvilIncorporated/clicking (codename for secrecy)
source of truth: docs/MASTER-PLAN.md · screens: designs/stitch/ · screen behaviour: docs/FRONTEND-DESIGN-SPEC.md

## Stack (plan v4, D-023 to D-028; no credit card anywhere)
pnpm monorepo, TypeScript strict. Zero vendor lock-in:
- **DB topology (D-024):** control plane DB (zero PHI: clinics, users, Better Auth, memberships, plans/docks/entitlements, meters, flags) on Supabase Free Mumbai `cos-control`; patient DB per clinic via `getClinicDb(clinicId)`, default shared Supabase Free Mumbai `cos-patients`, or a clinic's own Mumbai Postgres (encrypted `patient_db_url`). Preview/test = Aiven Free (Asia Pacific, synthetic only). Plain Postgres 16 + Drizzle/postgres.js; Supabase anon/authenticated revoked; no Supabase SDKs.
- **Backups:** 6-hourly GPG-encrypted `pg_dump` of control plane + shared patient DB → GCS asia-south1 via GitHub Actions, monthly restore test, daily keep-alive (T-015)
- **Auth:** Better Auth (email/WhatsApp OTP + admin TOTP 2FA) in the control plane
- **Realtime:** SSE + Upstash Redis Free ap-south-1 (`packages/station/realtime`; fan-out by T-016)
- **Storage:** `packages/station/storage` → GCS asia-south1 (signatures, Rx PDFs)
- **Frontends:** Cloudflare Pages · **API:** Hono on Cloudflare Workers Free
- **Deploys:** preview (Aiven) by agents; production (two Supabase projects) owner-only (D-020, T-017)
- **AI (D-027):** Vertex AI asia-south1 `gemini-2.5-flash` (generateContent, ephemeral Opus audio). `AI_MODE` mock | dev_synthetic | vertex_mumbai, dev key hard-blocked in vertex_mumbai. Fallbacks: Azure OpenAI centralindia, Bedrock India. Prod egress allowlist (T-019).
- **WhatsApp:** `wa.me` in pilot week 1, then direct Meta Cloud API
- **Browser-side:** Silero VAD + `@react-pdf/renderer`
- **UI:** lucide-react · **Testing:** Vitest + Playwright (pinned); tests start at T-004
No Supabase/Firebase SDKs anywhere. Oracle Cloud, Cloudflare R2 and WAL-G are removed.

## Architecture
"Main Station + Docks" modular monolith (MASTER-PLAN §6): `packages/station` kernel, 20 docks in `docks/<id>`, six ports (event_outbox, DockSlot, /api/d/<dock>, dk_<dock>_* tables with RLS has_dock(), capability registry, settings + meters). No cross-dock imports.

## v1.0 pilot sprint (owner goal: pilot-ready by 2026-12-27, ambient scribe = launch feature)
Scribe goes live per clinic only when evals on the owner's clips show 0% hallucinated doses and ≥ 92% drug F1 (T-021 gate). Quick Dictation + Repeat Last Rx are the fallbacks. CC = scribe path + infra; AGY = reception, admin, patients/settings, fee-tally in parallel.

| Day | Date | CC (cloud runs) | AGY | Owner |
|---|---|---|---|---|
| 1 | Sat Dec 20 | T-019 AI guard, T-018 DB router, T-015 fixes → merge | T-009 auth | accounts + secrets (msgs/to-owner), record 30 synthetic Hinglish clips |
| 2 | Sun Dec 21 | T-012 model ID + bake-off on owner clips, T-020 capture/VAD/wipe, T-021 extraction starts, T-016, T-017 | T-011 reception a3 (+ consent) | review gold labels for the clips |
| 3 | Mon Dec 22 | T-021, T-022 consult a2 | T-011, T-010 admin, T-026 patients/settings | — |
| 4 | Tue Dec 23 | T-022, T-023 fallbacks, T-024 PDF/print/wa.me | T-010, T-026, a2 screenshot check | letterhead + signature sample |
| 5 | Wed Dec 24 | integration, live eval on owner clips → scribe gate | T-027 fee-tally | pilot agreement + consent flow confirmed |
| 6 | Thu Dec 25 | T-025 hardening, offline drill, preview E2E | fixes | shadow run on preview |
| 7 | Fri–Sun Dec 26–27 | fixes, v1.0.0 release PR + tag | fixes | production deploy (D-020) |

## After v1.0 (MASTER-PLAN milestones)
- **M3 leftovers:** templates-formulary a5, full bilingual-rx, vitals-panel dock, Meta WhatsApp Cloud API (replaces wa.me), SOS max-dose rule, alias learning from doctor corrections.
- **M4 hardening:** admin b5 plans/catalog + b6 system/drug master/AI ops, dock store a10, owner overview a9, shell docks, signed RLS context before clinic #2 (D-014), BYO patient-DB onboarding UI, real drug master (NRCeS + pharmacist CSV), restore drill with the owner's key.
- **V1 docks:** tv-board c3, qr-checkin c4, appointments a7 + booking c5, billing, followup-reminders, paper-rx-scan; public landing c1.
- **V2–V3:** mini-pharmacy + lab-lite a8, analytics, multi-location, abdm/patient-portal/teleconsult/specialty-pack shells.
- **M5:** Go/No-Go (≥ 70% daily use, ≥ 75% Rx approved with ≤ 2 edits, 0 unflagged hallucinations, < 25 s Finish→Approve), then clinics #2–#10; paid Postgres with PITR at 15–20 clinics.

## Milestones (maps to the MASTER-PLAN 10-week roadmap)
| M | Weeks | Engineering (agents) | Owner (human) |
|---|---|---|---|
| M0 Foundations | 1 | T-001 monorepo + CI, T-002 Ruflo trial | no-card accounts: Supabase Mumbai ×2, Aiven preview, Upstash, Cloudflare, GCP India UPI (msgs/to-owner), shadow 3 clinics, recruit pilot GP |
| M1 Contracts + evals | 1–2 | T-003 ui tokens/motion kit, T-004 schemas, T-005 DB (Drizzle) + RLS, T-015 zero-card infra (replaces T-013), T-018 control plane + patient DB router, T-019 AI residency guard, T-016 realtime spike, T-017 preview/prod deploy workflows, T-006 dock-sdk + `dock:new`, T-007 eval harness (synthetic), T-008 drug master + deterministic safety checks, T-012 ASR/LLM bake-off | Record 30 consented/synthetic Hinglish clips, collect pilot formulary + letterhead |
| M2 Station + reception | 3–4 | T-009 auth/roles/onboarding (a1), T-010 admin core (b1–b4), T-011 reception-queue dock (a3) | — |
| M3 Consultation cockpit | 5–7 | a2 cockpit + live A4 preview, ambient-scribe (5-min wipe), quick-dictate, safety-checks, bilingual-rx, client-side PDF + letterhead calibration, whatsapp-delivery (c2 PIN), fee-tally (a6), templates (a5) | Meta WABA verification |
| M4 Hardening | 8 | admin b5–b6, dock store a10, shell docks, offline drills, RLS + dock matrix, shadow mode | 2 days shadow mode in clinic, pg_dump restore drill |
| M5 Pilot | 9–10 | nightly formulary tuning, bug fixes | On-site days 1–3, go/no-go |

Tasks for M2–M5 are written by the orchestrator as each milestone starts.

## Go/No-Go (end of week 10)
≥70% daily use · ≥75% Rx approved with ≤2 edits · 0 unflagged hallucinated doses · <25 s Finish→Approve.
