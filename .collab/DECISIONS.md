# Decisions (append only; supersede, never delete)

D-001 — 2026-12-19 — Agents coordinate only through `.collab/` in git. HQ orchestrates by default, with AGY as backup via LEASE.md. The orchestrator may release dev→main after the AGENTS B §3a checklist.
D-002 — 2026-12-19 — **MASTER-PLAN.md wins over research docs 00–09 wherever they differ:**
  - Stack: Cloudflare Pages/Workers (Hono) + Supabase Mumbai + R2. *Not* Fastify/BullMQ/Redis/Vercel/RDS (from 06-architecture).
  - PDF: rendered **in the browser** with `@react-pdf/renderer`. *Not* server-side Playwright (06/08).
  - Raw audio: deleted **≤ 5 minutes** after consultation finish. *Not* 72 h (00/07/08).
  - ASR primary: Gemini 2.5 Flash Native Audio on Vertex asia-south1. Sarvam/Whisper are not primary; T-012 benchmarks the fallbacks.
  - MVP dock set: the 9 MVP docks in MASTER-PLAN §6.
D-003 — 2026-12-19 — Branching: `dev` is integration and `main` = releases. Where the original rules say "merge to main first" (contracts, station PRs), that means merge into `dev` first.
D-004 — 2026-12-19 — Synthetic or test data only in repo, CI, logs and fixtures. No real patient data anywhere until the owner confirms the pilot agreement and consent flow are live. Real audio never goes to free AI tiers.
D-005 — 2026-12-19 — `evals/` may be Python (as planned, `evals/run_eval.py`); the rest of the repo is TypeScript.
D-006 — 2026-12-19 — Clinical-safety checks are deterministic TS/SQL with unit tests. The LLM is an extractive compiler only (null for unspoken values).
