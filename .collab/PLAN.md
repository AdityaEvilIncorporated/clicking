# Plan — Clinic OS
project: Clinic OS (AI-native OPD clinic OS for 1–5 doctor Indian clinics)
repo: AdityaEvilIncorporated/clicking (codename for secrecy)
source of truth: docs/MASTER-PLAN.md · screens: designs/stitch/ · screen behaviour: docs/FRONTEND-DESIGN-SPEC.md

## Stack (D-002)
pnpm monorepo, TypeScript strict · apps/web, apps/admin, apps/public on **Cloudflare Pages** · apps/api = **Hono on Cloudflare Workers** · **Supabase Mumbai (ap-south-1)**: Postgres 16 + RLS + Realtime · **Cloudflare R2** · **Vertex AI asia-south1**, Gemini 2.5 Flash Native Audio (ZDR) · Meta WhatsApp Cloud API (`wa.me` fallback) · browser-side Silero VAD + `@react-pdf/renderer` · lucide-react · Vitest + Playwright (pinned).

## Architecture
"Main Station + Docks" modular monolith (MASTER-PLAN §6): `packages/station` kernel, 20 docks in `docks/<id>`, six ports (event_outbox, DockSlot, /api/d/<dock>, dk_<dock>_* tables with RLS has_dock(), capability registry, settings + meters). No cross-dock imports.

## Milestones (maps to the MASTER-PLAN 10-week roadmap)
| M | Weeks | Engineering (agents) | Owner (human) |
|---|---|---|---|
| M0 Foundations | 1 | T-001 monorepo + CI, T-002 Ruflo trial | Accounts (msgs/to-owner), shadow 3 clinics, recruit pilot GP |
| M1 Contracts + evals | 1–2 | T-003 ui tokens/motion kit, T-004 schemas, T-005 DB + RLS, T-006 dock-sdk + `dock:new`, T-007 eval harness (synthetic), T-008 drug master + deterministic safety checks, T-012 ASR/LLM bake-off | Record 30 consented/synthetic Hinglish clips, collect pilot formulary + letterhead |
| M2 Station + reception | 3–4 | T-009 auth/roles/onboarding (a1), T-010 admin core (b1–b4), T-011 reception-queue dock (a3) | — |
| M3 Consultation cockpit | 5–7 | a2 cockpit + live A4 preview, ambient-scribe (5-min wipe), quick-dictate, safety-checks, bilingual-rx, client-side PDF + letterhead calibration, whatsapp-delivery (c2 PIN), fee-tally (a6), templates (a5) | Meta WABA verification |
| M4 Hardening | 8 | admin b5–b6, dock store a10, shell docks, offline drills, RLS + dock matrix, shadow mode | 2 days shadow mode in clinic |
| M5 Pilot | 9–10 | nightly formulary tuning, bug fixes | On-site days 1–3, go/no-go |

Tasks for M2–M5 are written by the orchestrator as each milestone starts.

## Go/No-Go (end of week 10)
≥70% daily use · ≥75% Rx approved with ≤2 edits · 0 unflagged hallucinated doses · <25 s Finish→Approve.
