# Board (orchestrator edits only)

## Backlog
- M3–M5 tasks: written when M2 completes (see PLAN.md)

## Ready
- (none)

## In progress
- (none)

## Blocked (waiting on dependencies)
- (none)

## Review
- (none)

## Done
- T-036 — CF Pages deploy cwd fix, Brevo OTP bootstrap, prod sweeper URL, Supabase-safe backup SQL — PR #48 squash-merged 2026-12-21 16:13 IST (`0da8575`; `CI/checks` + `CI/dev-services` green; `@reviewer` approved)
- T-034 — Wire @clinic-os/scribe & Station ports into ambient-scribe — PR #47 squash-merged 2026-12-21 10:47 IST (3/3 CI gates green incl. `checks`, `dev-services`, `evals`; @reviewer approved)
- T-035 — Wire Station AI resolver port into quick-dictate — PR #46 squash-merged 2026-12-21 10:41 IST (CI `checks` + `dev-services` green; @reviewer approved)
- T-033 — Station dock ports for storage and AI provider resolution — PR #45 squash-merged 2026-12-21 10:28 IST (CI `checks` + `dev-services` green; @reviewer approved; unblocks T-034 & T-035)
- T-025 — Pilot hardening + v1.0 release candidate — PR #43 squash-merged 2026-12-21 09:43 IST (2/2 CI checks green incl. `checks` 37/37 E2E & `dev-services`; @reviewer approved)
- T-024 — Rx PDF, print, wa.me + c2 PIN page — PR #42 squash-merged 2026-12-21 02:20 IST (3/3 CI gates green incl. dev-services & evals; @reviewer approved)
- T-023 — Quick Dictation + Repeat Last Rx — PR #41 squash-merged 2026-12-21 02:00 IST (3/3 CI gates green incl. dev-services & evals; @reviewer approved)
- T-022 — Consultation workspace a2 — PR #40 squash-merged 2026-12-20 22:25 IST (3/3 CI gates green incl. dev-services; PR #39 closed as superseded)
- T-020 — ambient-scribe capture — PR #26 merged 2026-12-20 21:12 IST (sweep fn cron-role only + clinic guard; ≤5 min after last contact; 90-min cap)
- T-032 — Owner 40-consult synthetic audio bake-off (`import-owner-set`, normalisers, clean/noisy offline baselines) — PR #38 merged 2026-12-20 20:45 IST (HQ; live `dev_synthetic` awaits owner key + ffmpeg)
- T-029 — No-Google fallbacks (Postgres object storage, GitHub-artifact backups) — PR #27 merged 2026-12-20 20:57 IST (HQ: sweeper INSERT grant to drop in T-020 if unused)
- T-012 — ASR/LLM bake-off harness + dev-only `/dev/recorder` (`gemini-dev` D-031, `--json` gate export, 56-case offline dry-run; live AI Studio/Vertex runs on `~/ClinicOS-clips` await owner keys/clips per `msgs/to-owner/20261220-1755-AGY-t012-live-bakeoff.md`) — PR #37 squash-merged 2026-12-20 17:55 IST (AGY; 3/3 CI checks green incl. `evals` & `dev-services`)
- T-028 — Integrations settings: no-code provider config + data mode (control 0010, HKDF secrets, `@clinic-os/station/integrations`, TOTP-gated `/api/admin/integrations/*`, Stitch b6 `/system` UI) — PR #36 squash-merged 2026-12-20 17:41 IST (AGY; 2/2 CI checks green incl. `dev-services`)
- T-031 — Hardening follow-ups from T-009/T-021 reviews (eval-gate `recorded_at` trigger + `report_sha256` + `record-eval` CLI, `instructions`/`route` number check, contiguous grounding window, tightened `HS` cue, Upstash rate limits, 12h fresh TOTP) — PR #35 squash-merged 2026-12-20 16:29 IST (AGY; 3/3 CI checks green incl. `dev-services`)
- T-030 — Synthetic Hinglish consult audio set (56 cases, T-019 TTS, DSP clinic noise, Opus 24 kbps) — PR #34 squash-merged 2026-12-20 15:57 IST (AGY orchestrator; 3/3 CI green; unblocks T-012)
- T-027 — fee-tally dock a6 — PR #33 squash-merged 2026-12-20 15:41 IST (AGY orchestrator; 3/3 CI checks green)
- T-010 — Admin core b1–b4 (+ scribe gate display + SSE sidebar sync) — PR #32 squash-merged 2026-12-20 15:28 IST (AGY orchestrator; 3/3 CI checks green)
- T-011 — reception-queue dock (a3) + consent — PR #31 squash-merged 2026-12-20 15:16 IST (AGY orchestrator; 3/3 CI checks green; unblocks T-027)
- T-026 — Patients a4 + Settings/Letterhead/Audit a11 — PR #30 squash-merged 2026-12-20 15:09 IST (AGY orchestrator; CI checks + dev-services green)
- T-017 — Preview (Aiven PG18) + owner-only production deploy workflow — PR #29 squash-merged 2026-12-20 14:22 IST (AGY orchestrator; L-051; awaits `CLOUDFLARE_API_TOKEN` for live preview smoke)
- T-016 — Realtime spike on Workers (SSE: SQLite DO hub + Upstash + Postgres fallback) — PR #28 squash-merged 2026-12-20 14:21 IST (AGY orchestrator; D-032)
- T-021 — Scribe extraction → RxDraft + eval gate — PR #25 merged 2026-12-20 13:05 IST (HQ: F1 99.42%, 0% hallucinated doses; follow-ups → T-031)
- T-009 — Auth, roles, onboarding (CC port of AGY's PR #16) — PR #24 merged 2026-12-20 12:58 IST (579 unit tests; #16 closed as superseded; follow-ups → T-031)
- T-018 — Control plane + per-clinic patient DB router — PR #23 merged 2026-12-20 09:50 IST (369 DB tests on both DBs)
- T-019 — AI residency guard — PR #22 merged 2026-12-20 09:20 IST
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
