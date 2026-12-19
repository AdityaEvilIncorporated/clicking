# Board (orchestrator edits only)

## Backlog
- M3–M5 tasks: written when M2 completes (see PLAN.md)

## Ready

## Blocked (waiting on dependencies)
- T-002 — Ruflo trial (contained) — owner: cc — M — needs T-001
- T-003 — packages/ui: tokens, motion.css, lucide, states kit (s1) — owner: agy — L — needs T-001
- T-004 — packages/schemas: Zod contracts (locked) — owner: cc — M — needs T-001
- T-005 — Supabase schema, RLS, has_dock(), audit log, isolation tests — owner: cc — L — needs T-001, T-004; Supabase account (owner)
- T-006 — dock-sdk, `pnpm dock:new`, manifest-lint, dock-matrix-test — owner: cc — L — needs T-004, T-005
- T-007 — Eval harness (50 synthetic Hinglish cases, CI gate) — owner: cc — M — needs T-004
- T-008 — Drug master + matcher + deterministic safety checks — owner: cc — L — needs T-005
- T-009 — Auth, roles, onboarding (a1) — owner: agy — M — needs T-003, T-005
- T-010 — Admin core b1–b4 — owner: agy — L — needs T-003, T-006
- T-011 — reception-queue dock (a3) — owner: any — L — needs T-006, T-009
- T-012 — ASR/LLM bake-off script (synthetic clips) — owner: cc — M — needs T-007; Vertex account (owner)

## In progress
- T-001 — Monorepo skeleton, tooling and CI — owner: cc — L — dispatched to CC cloud run 2026-12-19 23:50 IST

## Review

## Done
