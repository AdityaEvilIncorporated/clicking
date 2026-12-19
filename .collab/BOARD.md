# Board (orchestrator edits only)

## Backlog
- M3–M5 tasks: written when M2 completes (see PLAN.md)

## Ready

## Blocked (waiting on dependencies)
- T-006 — dock-sdk, `pnpm dock:new`, manifest-lint, dock-matrix-test — owner: cc — L — needs T-004, T-005
- T-008 — Drug master + matcher + deterministic safety checks — owner: cc — L — needs T-005
- T-009 — Auth, roles, onboarding (a1) — owner: agy — M — needs T-003, T-005
- T-010 — Admin core b1–b4 — owner: agy — L — needs T-003, T-006
- T-011 — reception-queue dock (a3) — owner: any — L — needs T-006, T-009
- T-012 — Verify gemini-2.5-flash ID + ASR/LLM bake-off (synthetic) — owner: cc — M — needs T-007; Vertex account (owner)

## In progress
- T-005 — Postgres schema (Drizzle), RLS, has_dock(), audit log, isolation tests — owner: cc — L — dispatched to CC 2026-12-20 00:45 IST
- T-013 — infra/oracle-docker (IaC + runbook; deploy waits for owner's Oracle VM + Cloudflare) — owner: cc — L — dispatched to CC 2026-12-20 00:46 IST
- T-003 — packages/ui: tokens, motion.css, lucide, states kit (s1) — owner: agy — L — claimed by AGY (agy/T-003-ui-kit)

## Review

## Done
- T-001b — Node API, packages/db, dev compose — PR #7 merged 2026-12-20 00:42 IST
- T-014 — clinic data_region for India regions — PR #5 merged 2026-12-20 00:38 IST
- T-007 — Eval harness and CI gate — PR #6 merged 2026-12-20 00:37 IST (mock F1 99.42%, 0% hallucinated doses; gate proven to fail on a planted dose)
- T-002 — Ruflo trial — NO-GO (D-013); PR #4 squash-merged 2026-12-20 00:31 IST (+23 unit tests, dock-sdk lint fix)
- T-004 — packages/schemas: Zod contracts — PR #2 squash-merged 2026-12-20 00:15 IST (HQ review fixes included; schemas now locked)
- T-001 — Monorepo skeleton, tooling and CI — PR #1 squash-merged 2026-12-20 00:00 IST
