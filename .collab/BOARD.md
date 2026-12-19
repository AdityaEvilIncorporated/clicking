# Board (orchestrator edits only)

## Backlog
- M3–M5 tasks: written when M2 completes (see PLAN.md)

## Ready

## Blocked (waiting on dependencies)
- T-010 — Admin core b1–b4 — owner: agy — L — needs T-003, T-006
- T-011 — reception-queue dock (a3) — owner: any — L — needs T-006, T-009
- T-012 — Verify gemini-2.5-flash ID + ASR/LLM bake-off (synthetic) — owner: cc — M — needs T-007; Vertex account (owner)

- T-016 — Realtime spike on Workers (SSE) — owner: cc — M — needs T-015
- T-017 — Preview deploys + owner-only production deploy workflow — owner: cc — M — needs T-015

## In progress
- T-015 — Move infra to the zero-card stack (plan v3, D-018) — owner: cc — L — dispatched to CC 2026-12-20 02:22 IST
- T-006 — dock-sdk, `pnpm dock:new`, manifest-lint, dock-matrix-test — owner: cc — L — dispatched to CC 2026-12-20 01:15 IST
- T-008 — Drug master + matcher + deterministic safety checks — owner: cc — L — locked tests: tests/locked/T-008 — dispatched to CC 2026-12-20 01:14 IST
- T-009 — Auth, roles, onboarding (a1) — owner: agy — M — claimed by AGY 2026-12-20 01:17 IST (`agy/T-009-auth`)

## Review

## Done
- (note) T-013 Oracle infra is superseded by D-018. T-015 removes it.
- T-013 — infra/oracle-docker (compose, bootstrap, WAL-G backups, restore drill, CI `oracle-stack`) — PR #11 reviewed & squash-merged 2026-12-20 01:25 IST (AGY orchestrator; D-016, D-017)
- T-003 — packages/ui kit + /ui-kit (s1) — PR #8 merged 2026-12-20 01:15 IST (AGY; screenshots match Stitch s1)
- T-005 — Postgres schema, RLS, isolation tests — PR #9 merged 2026-12-20 01:10 IST (161 DB tests; D-014)
- T-001b — Node API, packages/db, dev compose — PR #7 merged 2026-12-20 00:42 IST
- T-014 — clinic data_region for India regions — PR #5 merged 2026-12-20 00:38 IST
- T-007 — Eval harness and CI gate — PR #6 merged 2026-12-20 00:37 IST (mock F1 99.42%, 0% hallucinated doses; gate proven to fail on a planted dose)
- T-002 — Ruflo trial — NO-GO (D-013); PR #4 squash-merged 2026-12-20 00:31 IST (+23 unit tests, dock-sdk lint fix)
- T-004 — packages/schemas: Zod contracts — PR #2 squash-merged 2026-12-20 00:15 IST (HQ review fixes included; schemas now locked)
- T-001 — Monorepo skeleton, tooling and CI — PR #1 squash-merged 2026-12-20 00:00 IST
