# Board (orchestrator edits only)

## Backlog
- M3–M5 tasks: written when M2 completes (see PLAN.md)

## Ready
- T-029 — No-Google fallbacks: Postgres object storage + GitHub-artifact backups — owner: cc — M — D-031
- T-016 — Realtime spike on Workers (SSE) — owner: any (AGY preferred while Claude usage is limited) — M — unblocked by T-015
- T-017 — Preview (Aiven) + owner-only production (Supabase ×2) deploy workflow — owner: any (AGY preferred while Claude usage is limited) — M — unblocked by T-018 (merged #23); preview needs owner's Aiven account, workflow can be written now

## Blocked (waiting on dependencies)
- T-028 — Integrations settings: no-code provider config + data mode — owner: cc — L — needs T-009 port (D-031)
- T-022 — Consultation workspace a2 — owner: cc (AGY screenshots) — L — needs T-009, T-020, T-021 (day 3–4)
- T-023 — Quick Dictation + Repeat Last Rx — owner: cc — M — needs T-021, T-022 (day 4)
- T-024 — Rx PDF, print, wa.me + c2 PIN page — owner: cc — M — needs T-022 (day 4)
- T-025 — Pilot hardening + v1.0 release — owner: cc — M — needs T-020..T-024, T-011, T-017 (day 5–6)
- T-026 — Patients a4 + Settings/Letterhead/Audit a11 — owner: agy — M — needs T-009 (day 3–4)
- T-027 — fee-tally dock a6 — owner: agy — M — needs T-011 (day 5)
- T-010 — Admin core b1–b4 (+ scribe gate display) — owner: agy — L — needs T-009 (day 3–5)
- T-011 — reception-queue dock (a3) + consent — owner: agy — L — needs T-009 (day 2–3)
- T-012 — Verify GA Flash model ID in asia-south1 + ASR/LLM bake-off (synthetic) — owner: cc — M — needs T-019; AI Studio key + 30 synthetic clips (owner) (day 2; D-031)

## In progress
- T-021 — Scribe extraction → RxDraft (nulls, grounding, drug match, safety) + per-clinic eval gate — owner: cc — L — needs T-019 (day 2–3) — dispatched to CC 2026-12-20 09:55 IST (builds in packages/scribe)
- T-020 — ambient-scribe capture: recording, offline buffer, VAD, 5-min wipe — owner: cc — L — unblocked by T-015 (day 2) — dispatched to CC 2026-12-20 09:55 IST
- T-009 — Auth, roles, onboarding (a1) — owner: agy → CC port — M — PR #16 (AGY) ported onto T-015/T-018 layout by CC run 2026-12-20 09:55 IST (branch cc/T-009-port)

## Review

## Done
- T-018 — Control plane + per-clinic patient DB router — PR #23 merged 2026-12-20 09:50 IST (369 DB tests on both DBs)
- T-019 — AI residency guard — PR #22 merged 2026-12-20 09:20 IST
- T-015 — Zero-card infra (Workers API, GCS storage, Upstash, GPG backups of both DBs, D-030) — PR #20 merged 2026-12-20 03:18 IST (AGY)
- T-015 — Zero-card infra (Workers API, GCS storage, Upstash realtime, GPG pg_dump backups, Oracle/R2 removed) — PR #20 reviewed & squash-merged 2026-12-20 03:15 IST (AGY orchestrator; D-030)
- T-006 — dock-sdk, station ports, `pnpm dock:new`, manifest-lint, dock matrix — PR #17 merged 2026-12-20 02:44 IST (HQ: outbox migration renumbered 0006, reviewed by hand)
- T-008 — Drug master + matcher + deterministic safety checks — PR #15 merged 2026-12-20 02:33 IST (100% branch coverage; SOS max-dose gap noted for the Rx dock)
- (note) T-013 Oracle infra is superseded by D-018/D-023. T-015 removes it. No new Oracle/R2 work.
- T-013 — infra/oracle-docker (compose, bootstrap, WAL-G backups, restore drill, CI `oracle-stack`) — PR #11 reviewed & squash-merged 2026-12-20 01:25 IST (AGY orchestrator; D-016, D-017)
- T-003 — packages/ui kit + /ui-kit (s1) — PR #8 merged 2026-12-20 01:15 IST (AGY; screenshots match Stitch s1)
- T-005 — Postgres schema, RLS, isolation tests — PR #9 merged 2026-12-20 01:10 IST (161 DB tests; D-014)
- T-001b — Node API, packages/db, dev compose — PR #7 merged 2026-12-20 00:42 IST
- T-014 — clinic data_region for India regions — PR #5 merged 2026-12-20 00:38 IST
- T-007 — Eval harness and CI gate — PR #6 merged 2026-12-20 00:37 IST (mock F1 99.42%, 0% hallucinated doses; gate proven to fail on a planted dose)
- T-002 — Ruflo trial — NO-GO (D-013); PR #4 squash-merged 2026-12-20 00:31 IST (+23 unit tests, dock-sdk lint fix)
- T-004 — packages/schemas: Zod contracts — PR #2 squash-merged 2026-12-20 00:15 IST (HQ review fixes included; schemas now locked)
- T-001 — Monorepo skeleton, tooling and CI — PR #1 squash-merged 2026-12-20 00:00 IST
