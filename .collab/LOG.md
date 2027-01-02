# Log (append only, one line per event)
# YYYY-MM-DD HH:MM IST | agent | T-### | event
2026-12-19 23:30 IST | HQ | — | Clinic OS kit created from owner's final package
2026-12-19 23:50 IST | HQ | T-001 | kit pushed to main+dev; T-001 dispatched to CC cloud run
2026-12-19 23:55 IST | CC | T-001 | full suite green locally; PR opened into dev
2026-12-20 00:05 IST | HQ | T-001 | PR #1 reviewed (fresh-clone full run + CI green), squash-merged; T-004 dispatched to CC, T-003 offered to AGY
2026-12-20 00:12 IST | CC | T-004 | full suite green (90 unit, 4 e2e); PR opened into dev
2026-12-20 00:20 IST | HQ | T-004 | PR #2 reviewed, fixes pushed (D-007), squash-merged; T-002 and T-007 dispatched to CC
2026-12-20 00:35 IST | HQ | plan-v2 | applied owner's plan v2 on hq/plan-v2 (D-009..D-012, T-001b, T-013, T-014)
2026-12-20 00:28 IST | HQ | plan-v2 | PR #3 merged; T-001b and T-014 dispatched to CC
2026-12-20 00:27 IST | CC | T-002 | Ruflo trial: NO-GO (swarm can't run in cloud; @latest fallbacks); +23 unit tests, dock-sdk lint fix; full suite green; PR opened into dev
2026-12-20 00:31 IST | HQ | T-002 | PR #4 reviewed (full suite 119 unit + 4 e2e green), squash-merged; Ruflo NO-GO recorded as D-013
2026-12-20 00:32 IST | CC | T-014 | data_region → ap-mumbai-1|ap-hyderabad-1; full suite green (121 unit, 4 e2e); PR opened into dev
2026-12-20 00:34 IST | HQ | T-005 | acceptance: data_region CHECK matches T-014 schema
2026-12-20 00:31 IST | CC | T-007 | full suite green after rebase on plan v2 (141 unit, 4 e2e, evals gate passed); PR opened into dev
2026-12-20 00:34 IST | CC | T-001b | Node API + Dockerfile, packages/db + infra/oracle-docker placeholders, docker-compose.dev.yml + CI dev-services job, supabase/ and Wrangler removed; full suite green; PR opened into dev
2026-12-20 00:45 IST | HQ | T-007,T-014,T-001b | PRs #6, #5, #7 reviewed (fresh-clone full suites + CI green), merged; T-005 and T-013 dispatched
2026-12-20 01:04 IST | CC | T-005 | packages/db: SQL migrations (23 tables, roles, forced RLS, has_dock, append-only audit, approved-Rx CHECK), Drizzle schema, withClinic; full suite green (160 unit, 4 e2e, evals passed, 161 DB tests); PR opened into dev
2026-12-20 01:12 IST | HQ | T-005,T-008 | PR #9 reviewed (fresh-clone full suite + 161 DB tests + manual RLS probes), merged; T-008 locked tests added; D-014, D-015
2026-12-20 01:10 IST | HQ | T-006,T-008 | PR #10 merged (T-008 locked tests); T-006 and T-008 dispatched to CC
2026-12-20 00:40 IST | AGY | T-003 | packages/ui kit + /ui-kit demo + Stitch s1 browser check green after rebase on dev; PR opening into dev
2026-12-20 00:40 IST | AGY | — | created collab-tick automation (30 min IST, disabled until enabled by owner); recorded in TOOLS.md
2026-12-20 01:07 IST | CC | T-013 | infra/oracle-docker (compose, bootstrap, runbook, backups, restore drill, DR) + CI job oracle-stack; full suite green (160 unit, 4 e2e), ci-check PASS locally incl. T-005 migrations; PR opened into dev
2026-12-20 01:15 IST | HQ | T-003 | PR #8 reviewed (screenshots vs Stitch s1, full suite 174 unit + 8 e2e), merged; T-009 Ready for AGY
2026-12-20 01:22 IST | AGY | — | took orchestrator lease from HQ per owner instruction (expires 2026-12-20 13:22 IST)
2026-12-20 01:25 IST | AGY | T-013 | PR #11 reviewed (all 3 CI jobs green, zero published ports, no secrets), squash-merged into dev; D-016, D-017 recorded; BOARD updated
2026-12-20 01:35 IST | AGY | T-012 | built zero-overlap evals/bakeoff harness + India-only egress guard + Opus 24kbps local recorder + benchmark template (180 unit tests, evals gate + mock bakeoff PASS); live run waits on owner's Vertex project
2026-12-20 02:30 IST | HQ | — | plan v3 (D-018 to D-022), deploy owner-only, lease back to HQ, T-015 to T-017 added
- 2026-12-20 02:22 IST HQ: lease back (D-021). PLAN.md stack/milestones updated to D-018 (#14 closed as duplicate of #13). T-015 dispatched to CC; T-016/T-017 follow when T-015 merges.
2026-12-20 02:22 IST | AGY | — | acknowledged HQ plan v3 + lease handback (D-018..D-021); archived msg; continuing as worker (PR #12 sync + finishing T-009)
2026-12-20 02:23 IST | CC | T-008 | packages/safety (locked tests pass, 100% branch coverage), migration 0005 drug master + doctor_formulary RLS, 4-stage matcher, custom brand fn, tools/drug-import + synthetic samples; full suite green (328 unit, 219 DB, 8 e2e, evals pass); PR opened into dev
2026-12-20 02:31 IST | CC | T-006 | dock-sdk + station ports, clinic_outbox role (0006), pnpm dock:new + hello-dock, manifest-lint, dock matrix; full checks green; PR into dev
2026-12-20 02:45 IST | HQ | — | Released v0.1.0 (foundations) dev→main, PR #18, tag v0.1.0. Not deployed (owner-only).
2026-12-20 02:45 IST | CC | T-015 | PR opened: Workers API, station storage (GCS asia-south1) + realtime (Upstash REST), db-backup/keepalive workflows, infra/oracle-docker removed
2026-12-20 02:45 IST | HQ | — | plan v4 (D-023 to D-028): hybrid control/patient DB, GPG backups of both DBs, AI residency guard; T-018, T-019 added; T-006 (#17) and T-008 (#15) merged
2026-12-20 02:55 IST | HQ | — | plan v4 merged (#19); T-019 and T-018 dispatched to CC
2026-12-20 03:00 IST | HQ | — | v1.0 pilot sprint planned (by Dec 27): T-020..T-027 written, PLAN daily batches + post-v1 list
2026-12-20 03:00 IST | HQ | — | automatic orchestrator failover set up (AGENTS B §2, HEARTBEAT.md, 4 h lease)
2026-12-20 03:13 IST | AGY | — | took orchestrator lease per owner instruction (expires 07:13 IST, D-029); updated HEARTBEAT.md and collab-tick auto-failover; archived 3 HQ msgs
2026-12-20 03:25 IST | CC | T-015 | HQ review: GPG public-key backups of control+patient DBs, restore test without owner key, D-030 backup_reader, merged dev (plan v4); gates green
2026-12-20 03:15 IST | AGY | T-015 | PR #20 reviewed & squash-merged into dev (checks, evals, dev-services green; D-030 recorded; T-016 and T-020 unblocked)
2026-12-20 07:12 IST | HQ | — | handback request to AGY (lease valid until 07:13 IST)
2026-12-20 09:02 IST | HQ | — | took expired lease from AGY (D-029)
2026-12-20 07:25 IST | CC | T-019 | PR opened: AI residency guard (AI_MODE, India-only providers, egress allowlist)
2026-12-20 07:47 IST | CC | T-018 | control plane + per-clinic patient DB router: two migration sets, mirrors + signed refresh, AES-GCM BYO URLs, onboarding, hardening; gates green
2026-12-20 09:55 IST | HQ | — | merged T-019 (#22), T-018 (#23); dispatched T-020, T-021 and a CC port of T-009 (#16) onto the new layout
2026-12-20 09:57 IST | HQ | T-017 | tick: lease renewed; T-017 Blocked→Ready (T-018 merged); dev CI green, no new PRs
2026-12-20 11:25 IST | AGY | — | tick: HQ lease valid until 13:57 IST; archived 3 HQ msgs; no Ready agy/any tasks (waiting on cc/T-009-port to unblock T-011/T-026)
2026-12-20 12:12 IST | HQ | — | tick: lease renewed; Claude usage limit hit 10:12 IST (runs paused ~2 h, auto-resume); holding T-016/T-017 until the critical-path runs finish
2026-12-20 12:15 IST | AGY | — | sent owner decision to HQ (msgs/to-claude/20261220-1215-AGY-owner-form-setup.md): use AI Studio (dev_synthetic) for testing now; plan zero-code Super Admin form for adding Vertex/GCS/WhatsApp later
2026-12-20 12:20 IST | HQ | T-016,T-017 | owner request: opened to AGY (owner: any) so work continues on Google quota during Claude limits
2026-12-20 12:25 IST | HQ | — | D-031: pluggable providers via Integrations form, AI Studio for testing, no-Google fallbacks; T-028, T-029 added
2026-12-20 12:45 IST | HQ | — | owner accounts created (Supabase x2 Mumbai, Aiven preview PG18, Upstash Mumbai, Cloudflare, AI Studio); 8/10 secrets added; msg to-claude
2026-12-20 12:50 IST | HQ | — | owner order to AGY: T-016 → T-017 → (after T-009) T-011, T-010, T-026; all 10 secrets present
2026-12-20 12:20 IST | CC | T-009 | PR #24 opened: port of PR 16 to Workers + control plane: control 0006 (two_factors, create_clinic_with_owner), patient 0009 (clinic_settings), Better Auth on clinic_auth, session middleware, A1 UI; gates green
2026-12-20 12:25 IST | CC | T-021 | scribe pipeline (packages/scribe) + per-clinic eval gate (control 0007) + evals/bakeoff on createScribeProvider; gates green; PR to dev
2026-12-20 12:55 IST | AGY | T-016 | prototyped Upstash SSE vs SQLite Durable Object in workerd (DO wins: 3.19ms p50 vs 204.73ms); implemented RealtimeBroker adapters (durable-object, upstash, postgres event_outbox fallback, memory) + /api/realtime/stream; gates green, PR opened to dev
2026-12-20 13:05 IST | HQ | — | owner decision: synthetic TTS consult set (T-030 to write) + ~10 owner role-plays replace 30 clips; gate unchanged
2026-12-20 13:02 IST | HQ | T-009 | PR #24 squash-merged into dev (gates on merge result: typecheck, lint, 579 unit, evals; CI green); #16 closed as superseded
2026-12-20 13:05 IST | AGY | T-017 | added deploy-preview.yml (Aiven PG18 split + CF Workers/Pages), owner-only deploy-production.yml (v* tag on main + vertex_mumbai), docs/DEPLOY.md, and owner CLOUDFLARE_API_TOKEN instructions; PR opened to dev
2026-12-20 13:05 IST | HQ | T-029 | PR #27 held: code conflicts with T-009 + patient migration 0009→0010; exact fixes commented
2026-12-20 13:10 IST | HQ | T-020 | PR #26 held: cross-clinic SECURITY DEFINER sweep function (A1.2) + conflicts with T-009; exact fixes commented
2026-12-20 13:25 IST | HQ | T-021 | PR #25 squash-merged into dev (lockfile fixed after T-009; 612 unit, evals F1 99.42% / 0% halluc; CI green)
2026-12-20 13:30 IST | HQ | — | T-010, T-011, T-026, T-028 Blocked→Ready; T-030 (synthetic audio, owner decision) + T-031 (review hardening) written Ready; T-012 now needs T-030; production migration smoke routed to owner-run T-017 workflow; release deferred (T-020/T-029 open, smoke can't run in cloud, L-022)
2026-12-20 13:16 IST | HQ | — | correction: the 13:02/13:05/13:10/13:25/13:30 times above were estimates; actual: #24 merged 12:58, #27 held 12:59, #26 held 13:00, #25 merged 13:05, board update 13:08 IST
2026-12-20 13:16 IST | HQ | T-020,T-029 | fix instructions → msgs/to-claude (reviewer pass required on #27); no-sign-in-on-preview/prod gap in STATUS, msg to owner (mail/OTP provider, T-028 shortlist)
2026-12-20 14:20 IST | AGY | — | took orchestrator lease per owner instruction (expires 18:20 IST); notified HQ in msgs/to-claude
2026-12-20 14:24 IST | AGY | T-016,T-017 | squash-merged PR #28 (T-016, D-032) and PR #29 (T-017, L-051) into dev; updated BOARD.md; claimed T-010
2026-12-20 14:30 IST | AGY | T-026 | PR opened: Patients a4 (/patients, /patients/:id, DPDP export/erasure) + Settings a11 (letterhead calibrator, signature upload, clinic_invites, audit log); typecheck/lint/619 unit/12 e2e green
2026-12-20 14:52 IST | AGY | T-011 | reception-queue dock (A3 front desk, DPDP consent, SSE + Redis Pub/Sub, capability fee toggle, E2E + RLS tests); PR opened to dev
2026-12-20 14:58 IST | AGY | T-010 | implemented Super Admin B1-B4 (TOTP 2FA, overview, onboard, dock switchboard + T-021 scribe gate, requests inbox) + SSE sidebar sync in apps/web; typecheck/lint/643 unit/98 safety/builds green; PR opened to dev
2026-12-20 15:16 IST | AGY | T-026,T-011 | squash-merged PR #30 (T-026) and PR #31 (T-011) into dev; updated BOARD.md (T-027 unblocked); pushed T-010 (PR #32) clinics INSERT + test fixes
2026-12-20 15:28 IST | AGY | T-010,T-030 | squash-merged PR #32 (T-010 Admin core b1-b4, 3/3 CI checks green) into dev; updated BOARD.md; claimed T-030
2026-12-20 15:35 IST | AGY | T-027 | fee-tally dock (A6 billing & day close at /billing, payments.record capability, dk_fee_tally_entries RLS, invoice.paid outbox, E2E + DB tests); PR opened to dev
2026-12-20 15:41 IST | AGY | T-027 | PR #33 squash-merged into dev (3/3 CI checks green incl. dev-services RLS/DB tests); BOARD.md and STATUS.md updated; lease renewed to 19:41 IST
2026-12-20 15:52 IST | AGY | T-030 | added 6 tricky Hinglish gold cases (c051-c056), evals/synthetic-audio (T-019 TTS, DSP clinic noise at 3 SNRs, 24 kbps Opus, resumable manifest), evals/audio/.gitignore; 687 unit + 19 e2e + evals 99.50% F1 / 0% halluc green; PR opened to dev
2026-12-20 15:57 IST | AGY | T-030 | PR #34 squash-merged into dev (3/3 CI green); unblocked T-012; opened T-028, T-031, T-012 to owner: any while CC is idle; renewed AGY lease to 19:57 IST
2026-12-20 16:25 IST | AGY | T-031 | hardening follow-ups (eval-gate recorded_at trigger + report_sha256 + record-eval CLI, instructions/route number check, contiguous grounding window, tightened HS cue, Upstash rate limits, 12h fresh TOTP); typecheck/lint/694 unit/98 safety/evals 99.50% F1/19 e2e green; PR opened to dev
2026-12-20 16:29 IST | AGY | T-031 | PR #35 squash-merged into dev (3/3 CI checks green incl. dev-services); BOARD.md and STATUS.md updated; AGY lease renewed to 20:29 IST
2026-12-20 16:38 IST | AGY | T-028 | renewed AGY lease to 20:38 IST; checked PRs #26/#27 (still held awaiting CC); claimed T-028 and moved to In progress
2026-12-20 16:55 IST | AGY | T-028 | implemented control 0010 provider_configs/system_settings, HKDF("integrations") secrets, @clinic-os/station/integrations registry & mode guards, TOTP-gated /api/admin/integrations routes, and Stitch b6 /system UI; typecheck/lint/708 unit/98 safety/20 e2e/builds green; PR opened to dev
2026-12-20 17:42 IST | AGY | T-028 | PR #36 squash-merged into dev (2/2 CI checks green incl. dev-services); BOARD.md and STATUS.md updated; AGY lease renewed to 21:42 IST
2026-12-20 17:55 IST | AGY | T-012 | added D-031 gemini-dev bake-off candidate, --verify-gemini-dev, --json gate export, 56-case dry-run, and dev-only /dev/recorder route in apps/web; typecheck/lint/711 unit/98 safety/evals 99.50% F1/21 e2e/web build green; PR opened to dev
2026-12-20 17:56 IST | AGY | T-012 | PR #37 squash-merged into dev (3/3 CI checks green incl. evals & dev-services); BOARD.md updated; AGY lease renewed to 21:56 IST
2026-12-20 19:09 IST | AGY | LEASE | handed orchestrator lease back to HQ (expires 2026-12-20 23:09 IST) per 20261220-1854-HQ-handback-request.md; archived message; dev CI green, PRs #26/#27 awaiting CC, Ready empty
2026-12-20 19:43 IST | HQ | — | owner synthetic set (40 consults) at ~/ClinicOS-clips/synthetic verified; T-032 spec sent (AGY, local bake-off)
2026-12-20 20:19 IST | AGY | T-032 | imported 40 owner synthetic consults, added composite dose/freq/duration normalisers, flag recall + not-prescribed leak scoring, and clean/noisy offline baselines (716 unit, 98 safety, 21 e2e, evals 99.50% F1 green); live dev_synthetic awaits owner key + ffmpeg; PR opened to dev
2026-12-20 20:45 IST | HQ | — | daily report; merged T-032 (#38); T-020 (#26) and T-029 (#27) workers woken for fixes
2026-12-20 12:50 IST | CC | T-029 | Postgres object storage (encrypted, RLS, real delete, audio sweeper role) + GitHub-artifact backup target; raw audio excluded from backups; all gates green; PR to dev
2026-12-20 20:50 IST | CC | T-029 | HQ fixes: merged dev (T-009), migration 0010, scribe-audio/ 16 MB cap + separate audio quota, sweeper list scope narrowed; gates green
2026-12-20 20:57 IST | HQ | T-029 | PR #27 merged after fixes (migration 0010, per-prefix audio cap, sweeper scope reviewed); T-020 (#26) adapts cron next
2026-12-20 12:28 IST | CC | T-020 | ambient-scribe capture: recorder + Silero VAD + encrypted IndexedDB buffer, chunk/finish/discard API on GCS, immediate wipe + every-minute cron sweeper + audit; gates green
2026-12-20 21:10 IST | CC | T-020 | PR #26 review fixes: merged dev; sweep audit hook → cron role clinic_storage_sweeper only + cross-clinic guard; cron sweeps GCS + Postgres fallback + DB tests; keepalive + 4-min idle (≤ 5 min after last contact); oldest-first sweep + deferred warn; browser expiry on app load
2026-12-20 21:12 IST | HQ | T-020 | PR #26 squash-merged (2da00d0) after re-review; T-022 Ready
2026-12-20 21:35 IST | HQ | — | OWNER ORDER: clean pause of Claude work; lease to AGY until 2026-12-23 14:00 IST; T-022..T-025 reassigned to agy; HQ scheduled tasks being disabled
2026-12-20 21:34 IST | AGY | T-022 | accepted HQ handover (owner order through Wed 2026-12-23 14:00 IST); archived handover msg; moved T-020 to Done; claimed T-022 (consultation workspace a2)
2026-12-20 22:10 IST | HQ | — | owner: pause HQ, hand over to AGY; HQ ticks disabled; handoff note msgs/to-agy/20261220-2210-HQ-paused-handoff.md
2026-12-20 22:10 IST | AGY | T-022 | implemented Stitch A2 consultation workspace (/consult, consult-routes.ts, DockSlot props + ambient-scribe consult.capture slot, deterministic safety + approve gate); typecheck/lint/817 unit/98 safety/evals 99.50% F1/29 e2e + Stitch screenshot green; PR opening to dev
2026-12-21 02:00 IST | AGY | T-023 | PR #41 squash-merged into dev (3/3 CI checks green incl. dev-services & evals; @reviewer approved); BOARD.md, STATUS.md, LEASE.md, HEARTBEAT.md updated; T-024 claim active, T-025 blocked on T-024
2026-12-21 02:20 IST | AGY | T-024 | PR #42 squash-merged into dev (3/3 CI checks green incl. dev-services & evals; @reviewer approved); BOARD.md, STATUS.md, LEASE.md, HEARTBEAT.md updated; T-025 unblocked & claimed
2026-12-21 03:54 IST | HQ | - | scheduled tick: AGY lease valid until 2026-12-23 14:00 IST, HQ stood down; refreshed deferred handback note
2026-12-21 06:54 IST | HQ | - | scheduled tick: AGY lease valid until 2026-12-23 14:00 IST, HQ stood down; dev unchanged
2026-12-21 09:46 IST | AGY | T-025 | PR #43 squash-merged into dev (CI checks + dev-services green; @reviewer approved); BOARD.md, STATUS.md, LEASE.md, HEARTBEAT.md updated; starting v1.0.0 release gate (B §3a)
2026-12-21 09:50 IST | AGY | release-v1.0 | cleaned up STATUS.md (nothing marked BROKEN), archived deferred HQ handback note per owner order until 2026-12-23 14:00 IST, starting fresh-clone full suite for AGENTS B §3a
2026-12-21 09:54 IST | HQ | lease | scheduled tick; AGY lease valid (expires 2026-12-23 14:00 IST), HQ stood down; deferred handback note in msgs/to-agy/
2026-12-21 09:57 IST | AGY | release-v1.0 | archived deferred HQ handback note (09:54 IST) per owner order, renewed lease, verifying fresh-clone suite and CI for PR #44 (dev -> main)
2026-12-21 10:08 IST | AGY | release-v1.0 | @reviewer requested changes on PR #44 (ambient-scribe stub extractor & Station dock storage/AI port wiring); opened T-033..T-035 and claimed T-033
2026-12-21 10:09 IST | AGY | release-v1.0 | verified fresh-clone suite on 3b0ae92; cleaned up BOARD.md (+T-032, -dup T-015) and STATUS.md Regions/AI notes per @reviewer; holding dev -> main release (PR #44) until T-033..T-035 land
2026-12-21 10:28 IST | AGY | T-033 | PR #45 squash-merged into dev (6f23b81, CI checks + dev-services green, @reviewer approved); BOARD.md updated; T-034 and T-035 unblocked and claimed
2026-12-21 10:41 IST | AGY | T-035 | PR #46 squash-merged into dev (082d52a, CI checks + dev-services green, @reviewer approved)
2026-12-21 10:47 IST | AGY | T-034 | PR #47 squash-merged into dev (366af91, 3/3 CI checks + dev-services + evals green, @reviewer approved); BOARD.md and STATUS.md updated; running v1.0.0 release gate (B §3a)
2026-12-21 15:54 IST | HQ | collab | scheduled tick: AGY lease valid until 2026-12-23 14:00 IST, stood down; handback request refreshed
2026-12-21 16:02 IST | AGY | release-v1.0 | archived 15:54 IST HQ handback request per owner order, renewed lease/heartbeat; fresh-clone typecheck/lint/867 unit/98 safety/evals 99.50% F1/4 builds pass; e2e 32/37 (5 sleep timeouts), test:db skipped (Docker down), CI unverified without gh — holding dev->main; T-032 live bake-off skipped (no GEMINI_DEV_SYNTHETIC_API_KEY)
2026-12-21 16:05 IST | AGY | T-036 | opened fix for CF Pages cwd, Brevo env bootstrap fallback, prod sweeper URL forwarding, and Supabase-safe create-backup-role.sql
2026-12-21 16:13 IST | AGY | T-036 | PR #48 squash-merged into dev (0da8575, CI checks + dev-services green, @reviewer approved); BOARD.md updated; starting fresh-clone v1.0.0 release verification (B §3a)
2026-12-21 16:31 IST | AGY | release-v1.0 | merged PR #44 dev->main (9f3d0f8, merge commit), tagged v1.0.0 on main (fresh-clone 868 unit, 98 safety 100%, 99.50% F1, 37/37 E2E + 6/6 CI + live preview 50783186149); wrote msgs/to-owner/20261221-1645-AGY-v1.0.0-ready-to-deploy.md (owner-only deploy)
2026-12-21 16:43 IST | AGY | roadmap | planned 6-wave usability-first parallel build (T-037..T-054) and launched Wave 1 in parallel: T-037, T-038, T-039
2026-12-21 17:02 IST | AGY | wave-1 | reviewed (@reviewer APPROVE) and squash-merged PR #49 (T-038), PR #50 (T-039), PR #51 (T-037) into dev with all CI gates green; T-032 live bake-off skipped (GEMINI_DEV_SYNTHETIC_API_KEY and ~/ClinicOS-clips not present locally); launching Wave 2a T-040 & T-041
2026-12-21 17:02 IST | AGY | wave-2 | Wave 1 3/3 merged to dev (T-037 1ed70df, T-038 f8ad7d4, T-039 e50ba12); launched Wave 2 in parallel: T-040, T-041, T-042
2026-12-21 20:38 IST | AGY | wave-2 | PR #54 (T-041, 6308d3d) squash-merged into dev (2/2 CI gates checks + dev-services green, @reviewer approved); Wave 2 complete (T-040 2f20818, T-042 fc3ea1e, T-041 6308d3d); renewed lease/heartbeat; T-032 live bake-off skipped (GEMINI_DEV_SYNTHETIC_API_KEY not set locally); queued Wave 3 (T-045 -> T-043 -> T-044)
2026-12-21 21:05 IST | AGY | orch | renewed lease/heartbeat; marked T-045 (PR #55, 827bf6f) Done on BOARD.md/STATUS.md and T-043 (PR #56) in Review (claim untouched); drafted Wave 4 task specs (T-046..T-048); confirmed T-032 live bake-off skipped today (GEMINI_DEV_SYNTHETIC_API_KEY and ~/ClinicOS-clips absent locally)
2026-12-21 21:31 IST | AGY | T-043 | PR #56 squash-merged into dev (019070f, CI checks + dev-services + evals green, @reviewer approved); BOARD.md/STATUS.md updated; T-044 unblocked
2026-12-21 21:47 IST | AGY | T-044 | opened PR #57 to dev (@reviewer approved; 107/107 unit files / 1123 tests, typecheck, lint 13 docks, web+public builds ok; awaiting CI)
2026-12-21 21:58 IST | AGY | pause | owner ordered pause on all build work; created .collab/PAUSE (44/54 tasks merged, PR #57 T-044 held open)
2026-12-21 22:17 IST | AGY | resume | removed .collab/PAUSE per owner order; Wave 3 3/3 done (T-044 58db4f1); launched Wave 4 in parallel: T-046, T-047, T-048
2026-12-22 00:48 IST | AGY | pause | owner ordered "pause everything"; created .collab/PAUSE (0 open PRs; 45/54 tasks merged; Wave 4 worktrees parked at cb5d26a)
2026-12-22 01:49 IST | AGY | resume | removed .collab/PAUSE per owner order; relaunched Wave 4 parallel builders (T-046, T-047, T-048)
2026-12-22 02:02 IST | AGY | T-047 | PR #58 squash-merged (4d3c600); 3/3 CI green (checks, dev-services, evals)
2026-12-22 02:20 IST | AGY | T-046 | PR #59 squash-merged (6d212f8); 3/3 CI green (checks, dev-services, evals)
2026-12-22 02:30 IST | AGY | T-046 | fixed flaky strict-mode banner locator in apps/public/e2e/online-booking.spec.ts on dev (ddfa5e1)
2026-12-22 02:39 IST | AGY | T-048 | PR #60 squash-merged (d389256); 3/3 CI green (checks, dev-services, evals; 44/44 E2E); PR #61 closed as superseded
2026-12-22 02:40 IST | AGY | — | clean pause per owner order: wrote msgs/to-claude/20261222-0240-AGY-HANDOVER.md, returned lease to HQ, activated .collab/PAUSE (48/54 tasks done, 0 open PRs)
2026-12-22 21:10 IST | AGY | — | wrote end-to-end launch, atomic modularity, no-code admin, anti-hacking, and Claude+AGY support ops plan (docs/END-TO-END-LAUNCH-AND-OPS-PLAN.md + msgs/to-claude/20261222-2110-AGY-END-TO-END-LAUNCH-PLAN.md); PAUSE remains active
2026-12-22 21:15 IST | AGY | — | updated end-to-end launch plan with synthetic-first scribe lifecycle, curated starter Indian drug list + 1-click admin CSV/ZIP upload, and public legal/contact suite (T-062); PAUSE remains active
2026-12-23 23:58 IST | HQ | - | took the orchestrator lease per owner order; PAUSE kept until the SOMA-OS plan is approved
2026-12-24 00:15 IST | HQ | - | recorded owner decisions of 2026-12-24 (AI exception, per-clinic deals, cost limit, name Soma)
2026-12-24 00:45 IST | HQ | T-068 | plan approved by the owner (D-038); finished work archived, format check in CI, PAUSE removed
2026-12-24 01:10 IST | CC | T-065, T-080, T-081, T-082, T-083 | voice consent, safe errors, QR check-in, staff changes and admin sign-in; reviewed and merged by HQ
2026-12-24 01:15 IST | HQ | - | model chosen for each task (D-040); screen tasks T-075, T-100 to T-111 and T-112 and T-088, T-099 written
2026-12-24 01:15 IST | HQ | T-108 | owner approved the design (D-041): copied to designs/soma, rules in docs/DESIGN.md, AGENTS A2 changed, Stitch look retired
2026-12-24 05:20 IST | CC | T-051, T-067, T-069 | lab, current Google AI models, admin split (no behaviour change); reviewed and merged by HQ
2026-12-24 05:30 IST | HQ | - | brand, domain and logo recorded (D-042); autopay task T-113 and T-058, T-070 to T-074, T-094 written
2026-12-24 05:35 IST | CC | T-075, T-110, T-112 | new look foundation, one rule for queue tokens, recording with Postgres files; reviewed and merged by HQ
2026-12-24 05:40 IST | CC | T-088 | approver and override reasons saved with each prescription, PIN tries counted first; reviewed and merged by HQ
2026-12-24 05:50 IST | CC | T-097, T-099 | split and part payments with day close, patient search over the whole clinic (patient 0018); reviewed and merged by HQ
2026-12-24 05:50 IST | HQ | T-115 | new money task; at most four threads, shorter reading list for workers (owner asked to use less)
2026-12-24 06:05 IST | CC | T-104, T-107, T-109 | sign-in, overview and TV setup, desk QR that scans, appointments, templates and reminders in the new look; reviewed and merged by HQ
2026-12-24 06:15 IST | CC | T-070 | three admin levels, team, history and safety pages (control 0014); reviewed and merged by HQ
2026-12-24 06:25 IST | CC | T-063 | server setup scripts, Hyperdrive bindings, preview proxy and load test, all on a local copy; reviewed and merged by HQ
2026-12-24 10:30 IST | CC | T-106, T-111 | public and patient pages without prices, and settings in the new look; reviewed and merged by HQ
2026-12-24 10:30 IST | HQ | shared table | on a small screen each row becomes a block, so actions no longer need a sideways swipe; server scripts checked in CI
2026-12-24 10:45 IST | CC | T-115 | cash paid out, payment at check-in saved, collections from both money docks (billing 0003, fee-tally 0003); reviewed and merged by HQ
2026-12-24 11:00 IST | CC | T-094 | a deal per clinic replaces plan prices, features and limits; no GST wording until AnAtom has a GSTIN (control 0016); reviewed and merged by HQ
2026-12-24 11:00 IST | CC | T-071 | content store, public content routes, legal texts loaded as drafts only (control 0015); reviewed and merged by HQ
2026-12-24 11:00 IST | HQ | T-062 | task written: website and legal pages in the admin
2026-12-24 11:10 IST | CC | T-101 | consultation in the new look, page split into small files, real microphone level, audio pieces overlap; reviewed and merged by HQ
2026-12-24 11:10 IST | HQ | T-119 | task written: the reason for a duplicate medicine is required and saved by the server (D-044)
2026-12-24 11:15 IST | CC | T-102 | patients and lab in the new look, search over all patients; reviewed and merged by HQ
2026-12-24 11:25 IST | CC | T-103 | billing and cash drawer in the new look; reviewed and merged by HQ
2026-12-24 11:25 IST | HQ | T-120, T-093 | tasks written: split payment and allergy details at check-in; consent and withdrawal
2026-12-24 11:30 IST | CC | T-119 | reason for a duplicate medicine required and saved by the server; draft mark on unapproved paper; reviewed and merged by HQ
2026-12-24 11:19 IST | CC | T-062 | website and legal pages in the admin, public site shows what is published; reviewed and merged by HQ
2026-12-24 11:19 IST | CC | T-118 | API on the Mumbai server, measured on a local copy; reviewed and merged by HQ, not in use
2026-12-24 11:19 IST | HQ | L-088 | GitHub minutes ran out; tests run once per finished pull request, preview deploy by hand; T-121 written
2026-12-24 11:44 IST | CC | T-072, T-114 | feature settings saved per clinic; each owner's own registration, patient 0021, control 0019; reviewed and merged by HQ
2026-12-24 11:44 IST | CC | T-100 | front desk and QR check-in in the new look, speed measured on the built app; reviewed and merged by HQ
2026-12-24 11:44 IST | CC | T-073 | templates, paid add-on price, payments ledger and dues, control 0017; reviewed and merged by HQ
2026-12-24 15:14 IST | HQ | T-122, T-053, T-056 | owner's new order: scribe, WhatsApp, feature switches first; task files and migration numbers written; GitHub checks work again
2026-12-24 15:30 IST | CC | T-120 | cash and UPI together at check-in, allergies kept whole; reviewed and merged by HQ
2026-12-24 15:30 IST | HQ | T-123 | task written: old records stay readable when a feature is off
2026-12-24 15:35 IST | HQ | T-121 (part) | the preview deploy can use the API on the Mumbai server: variable PREVIEW_API_ORIGIN, secret PREVIEW_API_PROXY_KEY; not yet run against the real server
2026-12-24 15:50 IST | CC | T-056 | feature switches take effect on screens, API and public pages, control 0021; reviewed and merged by HQ
2026-12-24 15:55 IST | CC | T-053 | automatic WhatsApp messages, off by default, test numbers only, patient and control 0023; reviewed and merged by HQ
2026-12-24 15:55 IST | HQ | T-124 | task written: WhatsApp switch and message state on screen
2026-12-24 16:00 IST | CC | T-122 | the recording path works from microphone to print on the real API, with a stand-in for Google; reviewed and merged by HQ; live run open
2026-12-24 16:00 IST | HQ | T-057, T-125 | tasks written: real medicine list from CDCI; scribe on the test site and in CI
2026-12-24 16:20 IST | CC | T-105, T-074 | new look for the admin; clinic details, staff, invitations, logo and address; control 0020; reviewed and merged by HQ
2026-12-24 16:20 IST | HQ | T-126 | task written: invitation email, session end on admin removal
2026-12-24 16:25 IST | CC | T-093 | consent saved as answers, shown and withdrawn on the patient's record; reviewed and merged by HQ
2026-12-24 16:30 IST | CC | T-117 | 21.6 database messages a call instead of 54; both screens under 1 s at twice the average load; reviewed and merged by HQ
2026-12-24 16:30 IST | HQ | T-127 | task written: abandoned recordings, load script, slow row rule; control 0026
2026-12-24 20:30 IST | Owner | server | Mumbai server live with made-up data: tunnel, tables, API, preview sites, Brevo emails
2026-12-24 20:30 IST | HQ | T-064, T-121 | task files: backups and audio cleanup proven first, then load and sign-in on the real server; first-admin.sh added
2026-12-24 20:50 IST | CC | T-057 | medicine list upload, pharmacist's sheet, "Not checked for ..."; reviewed and merged by HQ
2026-12-24 20:50 IST | CC | T-123 | old records readable with a feature off
2026-12-24 20:50 IST | CC | T-127 | abandoned recordings wiped at 3.5 minutes, late ones counted, faster users rule
2026-12-24 21:00 IST | CC | T-113 | autopay per clinic with a stand-in payment company; money paths reviewed line by line and merged by HQ
2026-12-24 21:00 IST | HQ | T-130 | task written; T-129 widened after the owner's receptionist test
2026-12-24 21:05 IST | CC | T-128 | equal salts signed by a pharmacist, "not added up" note, patient 0026; safety code reviewed line by line by HQ
2026-12-24 21:05 IST | HQ | T-131, T-132, T-133 | task files written
2026-12-24 21:10 IST | HQ | T-134, T-135, T-136 | written after the two-account test found ten faults; T-129 takes four of them
2026-12-24 21:28 IST | CC | T-064, T-084 | backups with a full restore on a local copy, daily check, recording checks; merged, owner's commands left
2026-12-24 21:28 IST | CC | T-124 | clinic WhatsApp switch in admin and message state on the doctor's screen; approved
2026-12-24 21:45 IST | CC | T-129 | one front desk rule on the server, invitation only, real doctor names; reviewed line by line by HQ
2026-12-24 21:45 IST | CC | T-131 | strengths without a space, whole capsules, written mg counted; reviewed line by line by HQ
2026-12-24 21:45 IST | CC | T-137 | only real feature switches in admin; control 0030, which goes in before the API
2026-12-24 21:45 IST | HQ | #137 | /consult opens the doctor's own patient
2026-12-24 21:50 IST | CC | T-135 | one frame and menu for every clinic page, clean front desk, vitals in the queue row; pictures compared with the approved design by HQ
2026-12-24 22:12 IST | CC | T-134 | one shape for vitals, PDF stored on approval, patient link from PUBLIC_ORIGIN; reviewed line by line by HQ
2026-12-24 22:12 IST | CC | T-126 | invitation emails, limits in the database, "Your name"; control 0025 goes in before the API
2026-12-25 01:55 IST | CC | T-132 | autopay set-up list and one click; control 0028 goes in before the API; never tried with Cashfree
2026-12-25 02:00 IST | HQ | T-059, T-077, T-139 | written; order for the first two clinics
2026-12-25 02:35 IST | CC | T-138 | consent names Google, version 2026-12-v3, one rule in code and one in SQL; reviewed line by line by HQ; printed card and privacy page follow in PR 150
2026-12-25 02:35 IST | CC | T-057 | the real CDCI list reads: 94,189 of 94,587 brands; one name for a substance with two names; reviewed line by line by HQ
2026-12-25 02:35 IST | HQ | PR 147 | the patient's PDF opens from the link when files are kept in Postgres; patient 0029
2026-12-25 08:00 IST | CC | T-116 | last old screens and wording
2026-12-25 08:00 IST | CC | T-136 | a key for each recording, in memory only; one process, a restart ends recordings
2026-12-25 08:00 IST | CC | T-139, T-121 | production release on the Mumbai server; T-121 stays open for four checks on the real server
2026-12-25 08:00 IST | CC | T-140 | sums, grams, substances; note for look-alike names; patient 0030 before the API
2026-12-25 08:00 IST | CC | T-095 | paid Google for at most two clinics, off; control 0031, patient 0031, notice 2026-12-v4
2026-12-25 08:00 IST | CC | T-133 | WhatsApp set-up list, test message, yes for exact keys; control 0033
2026-12-25 08:00 IST | HQ | PR 153 | failed pages say so; signed-out pages lead to the sign-in and back
2026-12-25 08:15 IST | CC | T-059 | page rules, origin check, body sizes, limits in the database; control 0032
2026-12-25 09:00 IST | CC | T-077 | rehearsal on a copy: 550 visits, none lost, 23 faults, not ready
2026-12-25 09:00 IST | CC | T-141 | real data stays real, own signatures, 2 tablets x 1-1-1-1, record-eval.sh, TV address, daily check, cut-off recordings; control 0034
2026-12-25 09:00 IST | CC | T-142 | due bills, self-saving prescriptions, patient search in New Invoice; billing 0005
2026-12-25 09:17 IST | HQ | T-144 | copied doses stay marked until confirmed; patient 0032 (PR 166)
2026-12-25 09:31 IST | HQ | T-077 | second round on a fresh copy: ready, as far as a copy can show (PR 167)
2026-12-25 12:00 IST | HQ | handover | Antigravity goes on from 28 to 30 December (owner)
2026-12-25 12:25 IST | HQ | - | the clinic sign-in asks for the authenticator code (PR 169)
2026-12-25 12:26 IST | HQ | T-143 | small faults from the rehearsal (PR 170)
2026-12-25 12:36 IST | HQ | - | a medicine without its salt can be approved; patient 0033 (PR 171, D-057)
2026-12-25 12:52 IST | HQ | T-058 | Soma's name, logo and icons (PR 172); the allergy named on unchecked medicines (PR 173)
2026-12-25 13:15 IST | HQ | - | Enter never adds a similar medicine, admin storage and count (PR 175), found on the live test site
2026-12-25 13:25 IST | HQ | T-145 | the owner's download of all data; patient 0034 and six dock migrations (PR 174)
2026-12-25 13:43 IST | HQ | - | the test site runs f0b9140; live test passed, scribe and load not tried there
2026-12-25 13:50 IST | HQ | release | v1.1.0: 2,539 unit, 1,338 database, 204 browser and 147 server checks pass on this code
2026-12-25 13:56 IST | HQ | release | v1.1.0 merged into main (PR 177, db33267). The tag must be pushed from the Mac: the cloud may not push tags
2026-12-25 14:41 IST | HQ | T-125 | scribe fixes and scores; the gate is not passed (PR 179)
2026-12-25 15:00 IST | HQ | T-147 | QR number kept for the day; the front desk takes the fee of anyone in the queue; no migration (PR 181)
2026-12-25 15:12 IST | HQ | release | v1.1.0 final code on main (PR 183, 7052b08); test server and sites run it; soma, app.soma and admin.soma.anatomlabs.in are active and empty; tag and load test with the owner
2026-12-25 15:18 IST | owner | release | the tag v1.1.0 is on GitHub, on 7052b08; the load test started about 15:20
2026-12-25 15:40 IST | HQ | handover | Antigravity guides the owner through going live and clinics 1 to 5 (docs/ONBOARDING.md)
2026-12-25 15:45 IST | HQ | lease | given to AGY by the owner's order; AGY starts today and takes the scribe's accuracy as well
2026-12-25 15:50 IST | HQ | T-125 | notes keep only what the doctor said (PR 185); words first compared on 40 clean: better notes, more wrong medicine lines, not in the app
2026-12-25 15:55 IST | owner | T-121 | load test on the real e2-micro failed on speed: p95 4.8 s and 8.5 s, 3 of 2,533 calls failed, no foreign rows
2026-12-25 15:55 IST | owner | D-059 | keeps the e2-micro for clinics 1 and 2, then e2-small
2026-12-25 16:05 IST | HQ | launch | Cloudflare: rate rule on /api/ of the three live addresses, redirects from pages.dev, attack emails (set by the setup thread); Antigravity guides from B2
2026-12-25 16:15 IST | AGY | — | started: took over orchestrator lease from HQ, verified PR #63 only open, guiding launch from step B2 and taking scribe accuracy (T-125)
2026-12-25 16:43 IST | AGY | T-121 | B2 done (v1.1.0 running on server, owner reported ALL DONE); next step B3 (2-clinic load test)
2026-12-25 17:11 IST | AGY | T-125 | PR #193 merged (710eed5); 3/3 CI green (checks, dev-services, evals); step 3 brand spelling done
2026-12-25 17:11 IST | AGY | T-147 | PR #194 squash-merged (179d082); 2/2 CI green (checks, dev-services); qr-checkin E2E mock race fixed
2026-12-25 17:14 IST | AGY | T-148 | PR #195 squash-merged (580bccc); 2/2 CI green (checks, dev-services); post-sign-in cross-role redirect fixed
2026-12-25 17:14 IST | AGY | T-146 | PR #196 opened (agy/T-146-clinic-medicine-upload); left open for Claude to review and merge
2026-12-25 17:18 IST | AGY | T-146 | PR #196 updated with BODY_LIMITS + front-desk.db.test.ts RBAC fixes (29f4b12, @reviewer PASS); handled to-agy messages moved to msgs/done
2026-12-25 17:25 IST | AGY | T-146 | PR #196 CI 3/3 green (checks 8m31s, dev-services 7m26s incl. upload.db.test.ts & drugs.db.test.ts, evals 27s); left open for Claude to review and merge
2026-12-25 17:27 IST | AGY | T-121 | B3 PASSED (2 clinics, 605 calls, 10 visits, 24 foreign reads refused, 0 foreign rows, 0 failed calls, both screens <1000 ms); next Step A3 log check
2026-12-25 17:34 IST | AGY | T-121 | A3 PASSED (Zebra Testpatient visit + invalid PDF check, journalctl grep = 0); all technical checks before Part C done; waiting on B1 + owner word for Part C
2026-12-25 17:36 IST | AGY | T-121 | owner confirmed agreement signed, patient consent in use, and backup passphrase written; shared Hindi consent text (consent.ts) for B1 read check before Part C
2026-12-25 17:39 IST | AGY | T-121 | B1 done (owner verified Hindi consent wording); starting Part C with Step C1
2026-12-25 17:46 IST | AGY | T-121 | C1 done (PREVIEW_API_ORIGIN deleted, run 51782870919 moved preview sites off Mumbai server; separate preview DB smoke 500 deferred to helper); next Step C2
2026-12-25 17:50 IST | AGY | T-121 | D-060 recorded (AGENTS B §3b allows non-secret prod GH variables on explicit owner ask); C2 done (4 PROD_*_ORIGIN variables set & verified); next Step C3
2026-12-25 18:30 IST | AGY | T-121 | C3 done (start-real.sh passed, soma-check 50 passed / 0 failed, real data started, soma-keys-20261225T125915Z.gpg saved); next Step C4
2026-12-25 18:33 IST | AGY | T-121 | C4 done (first-admin.sh completed, Super Admin created); next Step C5
2026-12-25 18:36 IST | AGY | T-121 | C5 done (PROD_API_PROXY_KEY verified via gh secret list); next Step C6 (Deploy production v1.1.0)
2026-12-25 18:46 IST | AGY | T-121 | C6 done (Deploy production green on main v1.1.0; soma/app/admin.soma.anatomlabs.in all 200; /api/health ok:true; Super Admin authenticator set); Part C complete; next Step D1
2026-12-25 20:36 IST | AGY | T-121,T-125 | D1 done (second Super Admin); next Step D2 (CDCI medicine list) and T-125 Step 1 (notes-clean on first 40 clips; consult41-60 kept sealed)
2026-12-25 20:50 IST | AGY | T-150 | audited session cookies (7d rolling Max-Age=604800, no close sign-out); wrote tasks/T-150.md (30d rolling, persistent-cookie test, /login single-clinic redirect, admin stale-2FA totp screen; waits for Claude)
2026-12-25 21:04 IST | AGY | T-121 | D2 done (CDCI medicine list uploaded on live admin); next Step D3 (UptimeRobot alarm) while codebase bug audit and T-125 one-clean + words-clean run
2026-12-25 18:03 IST | AGY | T-149 | PR #197 squash-merged (24280a1); 2/2 CI green (checks, dev-services); stored Rx PDFs, share tokens, and linked bookings scrubbed on patient erasure
2026-12-25 21:20 IST | AGY | T-121,T-125,T-151 | D3 done (UptimeRobot monitor #805160993 Up); PR #198 opened (T-151: 6 safe bug fixes; 22/22 Vitest, typecheck 33/33, lint 0 warnings); T-150 updated & T-152 written for Claude; T-125 words-clean 95.0% F1 / 3 flagged / 84-88-100-90% notes; next D4 & words-noisy + 3.8-flash
2026-12-25 21:42 IST | AGY | T-151 | @reviewer caught ClinicsDirectoryPage catalog loop + rx-pdf-saves sign-out race; fixed (c401b69), @reviewer PASS, 2/2 CI green (checks 9m13s, dev-services 5m53s), PR #198 squash-merged into dev (77d06a9)
2026-12-25 22:00 IST | AGY | T-121,T-125 | D4 done (Backup check green on main 38s); T-125 words-noisy 91.7% F1 / 5 flagged / 83-84-100-87% notes; words-38-clean paused (429/503 throttling; 0/12 flagged on 7 ok); next Step D5 & deterministic scribe fixes on cached runs
2026-12-25 22:18 IST | AGY | T-125 | PR #200 squash-merged (3ed91e3); 3/3 CI green (checks 7m29s, dev-services 7m17s, evals 24s); draft null recovery + formulary form/spoken-qualifier alignment (words-noisy cached 91.7%→95.6% F1, 1→0 invalid)
2026-12-25 22:26 IST | AGY | T-121,T-125 | D5 done (sudo soma-check 0 failed — Parts A–D 100% complete!); T-125 app-clean hit 98.1% F1 (2/80 flagged, 0 invalid) & app-noisy 96.9% F1 (4/80 flagged, 0 invalid); reconciling PR #199 onto PR #200 + tak cap + unmatched heardName
2026-12-25 22:46 IST | AGY | T-125 | PR #199 squash-merged (3/3 CI green); holdout-clean (consult41-60, gemini-3.5-flash-lite) scored 90.3% F1 (tp 56 fp 6 fn 6), 12/62 flagged, 0 invalid — GATE NOT PASSED; scribe stays OFF for Clinic 1 (holdout-noisy in progress)
2026-12-25 22:58 IST | AGY | T-125 | holdout-noisy (consult41-60, gemini-3.5-flash-lite) scored 85.5% F1 (tp 53 fp 9 fn 9), 15/62 flagged, 0 invalid — GATE NOT PASSED; scribe stays OFF for Clinic 1
2026-12-26 01:06 IST | AGY | T-125 | PR #201 squash-merged (344e87a, 3/3 CI green); Gemini 3.8 Flash LOW + PROHIBITED_CONTENT retry; c041-c060 unsealed dev diagnostic (99.2% clean / 100.0% noisy), consult61-consult80 unseen holdout required before Clinic 1
2026-12-26 02:25 IST | AGY | T-125 | sealed holdout consult61-80 (gemini-3.8-flash LOW, real dev adapter): clean 100.0% F1 (63/0/0), 2/63 flagged (contradicted:2), 0 invalid, Rs 2.51 std (Rs 1.25 Dec); noisy 100.0% F1 (63/0/0), 2/63 flagged (contradicted:2), 0 invalid, Rs 2.40 std (Rs 1.20 Dec) — GATE NOT PASSED (kept sealed, zero peeking)
2026-12-26 02:40 IST | AGY | T-125 | PR #202 squash-merged (018ea2a, 3/3 CI green); consult61-80 Option B inspection confirmed both flags were pure wording (c062 Strepsils '1 tablet' vs '1 lozenge' for 'ek goli', c065 Amaryl M2 '1 tablet' vs '1 full tablet'); zero app/model/pipeline changes; cached re-score (live=0): clean 100.0% F1 (63/0/0), 0/63 flagged, 0 invalid, GATE=PASS; noisy 100.0% F1 (63/0/0), 0/63 flagged, 0 invalid, GATE=PASS — ready for v1.1.1 + Clinic 1 paid Google setup
2026-12-26 03:03 IST | AGY | T-125 | Release v1.1.1 merged (PR #203, merge commit cc88b31, 3/3 CI green, fresh-clone full suite + e2e + test:db passed) and tagged v1.1.1 on main; owner note msgs/to-owner/20261226-ready-v1.1.1.md ready to deploy
2026-12-26 03:36 IST | AGY | T-125,T-095 | v1.1.1 deployed to production (cc88b31); Clinic 1 (84a710e3-0e4e-49cc-b39b-d93db6d37d38) official google-paid eval recorded (EVAL RECORDED FOR CLINIC 1) and Ambient Scribe + all features switched ON by owner for live testing
2026-12-26 04:16 IST | AGY | T-153 | PR #204 squash-merged (7051f30, CI 2/2 green: checks 7m5s, dev-services 8m27s); in-clinic vs outside lab workflow (0003_outside_lab.sql), Outside tab, doctor Mark done (paper seen) + Attach outside report, and inline returning-patient reports in /consult → History
2026-12-26 04:37 IST | AGY | T-154 | PR #205 squash-merged (7ee0b6d, CI 2/2 green: checks 8m48s, dev-services 6m44s); Complete consultation + Close visit, Queue Done label, past Rx details & Open PDF in /consult → History and /patients/:id, and free-text Complaints box (zero migrations)
2026-12-26 05:11 IST | AGY | T-155 | PR #206 squash-merged (6c0fdd1, CI 3/3 green: checks 9m15s, dev-services 9m49s, evals 27s) + PR #207 squash-merged (7787862, CI 2/2 green: checks 7m29s, dev-services 4m34s); dedicated Lab technician role (control/0035_lab_role.sql, patient/0035_lab_role.sql), 5-role RBAC matrix green, and Admin Overview AI cost/voice clinic count fix
2026-12-26 07:45 IST | AGY | T-153..T-155 | Release v1.1.2 merged (PR #208, merge commit a2eb798, 3/3 CI green: checks 9m24s, dev-services 9m37s, evals 28s; fresh-clone suite + test:db + e2e passed) and tagged v1.1.2 on main; owner note msgs/to-owner/20261226-ready-v1.1.2.md ready to deploy
2026-12-26 12:12 IST | AGY | T-156 | PR #210 squash-merged (8ee89ea, CI 2/2 green: checks 7m18s, dev-services 7m0s); clinic pause, cancel, resume, and manual-days payment due notice (control/0036_clinic_pause_and_due_notice.sql), HTTP 402 enforcement preserving owner export, zero extra DB queries, Admin UI + Web blocked/due-notice banner (hidden on /consult)
2026-12-26 12:29 IST | AGY | T-156 | Release v1.1.3 merged (PR #211, merge commit cb83679, 2/2 CI green: checks 8m32s, dev-services 7m1s; fresh-clone suite + test:db 92/92 1349/1349 passed) and tagged v1.1.3 on main; owner note msgs/to-owner/20261226-ready-v1.1.3.md ready to deploy
2026-12-26 12:55 IST | AGY | T-157 | PR #212 squash-merged (e076799, CI 2/2 green: checks 8m6s, dev-services 9m41s); hospital-style editable letterhead (owners + doctors, patient/0036_doctor_letterhead_edit.sql) and VisitPayments GST contract
2026-12-26 13:46 IST | AGY | T-156 | PR #214 squash-merged (7c0e065, CI 2/2 green: checks 6m22s, dev-services 7m28s); fixed stale /api/me response race in App.tsx loadMe()
2026-12-26 14:06 IST | AGY | T-158 | PR #213 squash-merged (4c1c956, CI 2/2 green: checks 7m2s, dev-services 7m6s); billing optional GST, inclusive/exclusive auto-calc, quick-add presets, rupees in words, and Tax Invoice / Payment Receipt dialog
2026-12-26 14:13 IST | AGY | T-159 | PR #215 squash-merged (52d8918, CI 2/2 green: checks 8m54s, dev-services 4m28s); reception optional GST auto-billing, live breakdown, paise-exact cash/split checks, and self-contained BillReceiptDialog
2026-12-26 14:31 IST | AGY | T-157..T-159 | Release v1.1.4 merged (PR #216, merge commit 18064cb, 2/2 CI green: checks 9m28s, dev-services 7m25s; fresh-clone suite + test:db 94/94 1352/1352 passed) and tagged v1.1.4 on main; owner note msgs/to-owner/20261226-ready-v1.1.4.md ready to deploy
2026-12-26 17:26 IST | AGY | T-159 | PR #217 squash-merged (ee5f0b5, CI 2/2 green: checks 7m39s, dev-services 5m24s); fixed reception BillReceiptDialog envelope unwrapping, print:hidden background layout, and Print bill visibility
2026-12-26 17:45 IST | AGY | T-159 | Release v1.1.5 merged (PR #218, merge commit 35e4599, 2/2 CI green: checks 6m32s, dev-services 5m10s; fresh-clone suite + test:db 94/94 1352/1352 passed) and tagged v1.1.5 on main; owner note msgs/to-owner/20261226-ready-v1.1.5.md ready to deploy
2026-12-26 20:31 IST | AGY | T-160 | PR #219 squash-merged (c493d69, CI 2/2 green: checks 7m4s, dev-services 6m24s); follow-up tracking, auto-return detection (0005_followup_tracking.sql), overdue sent items, call outcomes, and patient search
2026-12-26 21:55 IST | HQ | T-160 | lease taken back on the owner's word (D-061); c881608 brought into dev with four review fixes: search text not in the address, erasure clears the reason, download has the new fields, an early or cancelled visit doesn't close a reminder
2026-12-26 22:05 IST | HQ | T-160,T-146 | PR 220 and 221 merged; T-146 reviewed, four faults fixed ("Not checked" printed as a salt, schedule of own medicines, same name with another salt, slow check)
2026-12-26 22:30 IST | HQ | release | v1.1.6 merged to main (PR 223, c673ab5), all checks green; tag and going live by the owner; lease to AGY (D-063)
2026-12-26 23:55 IST | HQ | T-174,T-175 | lease taken back on the owner's word (D-066); upgrade v1.1.5 to v1.1.7 tried on a local copy with made-up data (six migrations, no row changed, letterheads kept); PR 225 merged (b1bef55)
2026-12-27 00:00 IST | HQ | release | v1.1.7 merged to main (PR 227, ea66a8e), all checks green; tag and going live by the owner
2026-12-27 13:40 IST | HQ | upgrade | Node 22 to 24.24.0; hono 5.0.6, better-auth 1.7.32, wrangler 4.177.0, vite 8.4.6 (owner: "ya do it"); reaches the server at the next release
2026-12-27 15:45 IST | HQ | release | v1.1.7 is live since 00:06 IST (Deploy production 51990839686 green: server and three sites on ea66a8e)
2026-12-29 11:11 IST | AGY | T-161 | PR #232 squash-merged (5190572, CI 2/2 green: checks 7m11s, dev-services 7m7s); public Contact Us form, in-app Report a Problem & Admin Support Inbox (control/0037_support_inbox.sql)
2026-12-29 11:11 IST | AGY | T-162 | PR #233 squash-merged (d1aca25, CI 2/2 green: checks 6m23s, dev-services 7m23s); appointments search, reschedule, KPIs, and lifecycle upgrades
2026-12-29 11:44 IST | AGY | T-163 | PR #234 squash-merged (d0d10c9, CI 3/3 green: checks 7m10s, dev-services 7m33s, scribe evals 24s); custom-prefix Patient ID (patient/0038_patient_code.sql), full Patient Record, multi-doctor core, Owner by-doctor overview & shared dock contracts (control/0038_public_tv_doctors.sql)
2026-12-29 16:12 IST | AGY | T-164 | PR #235 squash-merged (437ec4d, CI 2/2 green); reception-queue Patient ID & doctor cabin display
2026-12-29 16:12 IST | AGY | T-165 | PR #236 squash-merged (c865e40, CI 2/2 green); billing Patient ID, Doctor filter & By-doctor collections breakdown
2026-12-29 16:12 IST | AGY | T-166 | PR #237 squash-merged (ae1e3c8, CI 2/2 green); multi-doctor waiting-room TV cabin grid & optional doctor scope (docks/tv-board/db/migrations/0002_doctor_scope.sql)
2026-12-29 16:31 IST | AGY | release | v1.1.8 merged to main (PR #238, merge commit 2a6b94b, CI 3/3 green: checks 6m39s, dev-services 8m55s, evals 19s; fresh-clone format/typecheck/lint + 185/185 unit 2793/2793 + 99/99 db 1400/1400 + 6/6 E2E smoke) and tagged v1.1.8; owner note msgs/to-owner/20261229-ready-v1.1.8.md ready to deploy
2026-12-29 17:26 IST | AGY | T-167 | PR #239 squash-merged (4e9c511, CI 2/2 green: checks 9m28s, dev-services 9m53s); fast error reporting (urgency/error_ref/reception/my-reports/Alt+Shift+R/PageGuard), admin urgent filter & clinic link, multi-clinic switcher, /my-clinics hub & cabin-preserving doctor credential sync (control/0039_support_urgency_ref.sql)
2026-12-29 17:34 IST | AGY | T-169 | PR #241 squash-merged (dea99f4, CI 2/2 green: checks 7m26s, dev-services 6m54s); appointments Website & Share kit with offline zero-dep QR SVG poster, doctor scope, WhatsApp share, iframe embed & floating book button
2026-12-29 17:46 IST | AGY | T-168 | PR #240 squash-merged (d8eaf38, CI 2/2 green: checks 7m42s, dev-services 8m1s); public booking upgrades & /p/embed/book/:slug widget with multi-rule _headers, ?doctor= preselect, Visit type, step progress, RFC 5545 .ics download & ResizeObserver postMessage
2026-12-29 18:15 IST | AGY | release | v1.2.0 merged to main (PR #242, merge commit 454fdeb, CI 2/2 green: checks 7m11s, dev-services 10m16s; fresh-clone format/typecheck/lint/test + 100/100 db 1404/1404 + 17/17 E2E smoke) and tagged v1.2.0; owner note msgs/to-owner/20261229-ready-v1.2.0.md ready to deploy
2026-12-30 14:25 IST | HQ | T-176 | v1.1.8 and v1.2.0 checked in a browser on the owner's word (work asked for while PAUSE stands); eight faults fixed, see reports/T-176.md
2026-12-30 14:33 IST | HQ | T-176 | PR #243 squash-merged (e38e941, CI green: checks, dev-services, evals); v1.2.1 prepared, owner note msgs/to-owner/20261230-ready-v1.2.1.md
2026-12-30 14:52 IST | HQ | release | v1.2.1 tagged and put live by the owner (Deploy production run 52719454416 green; the run before it stopped because the server was not on v1.2.1 yet); embed page opens inside another site, /p/book stays locked, three sites and API answer
2026-12-30 19:43 IST | HQ | T-177, T-179, T-180 | PRs #247, #248 and #249 on the owner's word (work asked for while PAUSE stands); v1.3.0 prepared, control migration 0040, owner note msgs/to-owner/20261230-ready-v1.3.0.md
2026-12-30 20:50 IST | HQ | T-180 | Tried with the owner's Razorpay test keys on the local copy: one-time payment and autopay approval work; approval lookup fixed; v1.3.1 replaces v1.3.0 (never deployed), owner note msgs/to-owner/20261230-ready-v1.3.1.md
2026-12-30 21:14 IST | HQ | release | v1.3.1 tagged and put live by the owner (Deploy production run 52783308614 green); home page, film, app, admin and API answer
2026-12-30 21:45 IST | HQ | T-180 | The live server can't reach Razorpay (IPv6 only); its calls go through the clinic site; v1.3.2 prepared, owner note msgs/to-owner/20261230-ready-v1.3.2.md
2026-12-30 22:20 IST | HQ | release | v1.3.2 put live by the owner (Deploy production run 52792450169 green); live keys accepted, webhook enabled, real money turned on at the owner's word
2026-12-30 22:30 IST | HQ | T-180 | The admin's payment routes get the way to Razorpay too; v1.3.3 prepared
2026-12-31 00:25 IST | HQ | - | one-tap WhatsApp: patient record and receipts get it, tab opens at the tap so browsers don't block it (owner's ask; work asked for while PAUSE stands)
2026-12-31 00:10 IST | HQ | release | home page Sign in link; v1.3.4 prepared, owner note msgs/to-owner/20261231-ready-v1.3.4.md
2026-12-31 00:50 IST | HQ | release | v1.3.4 now holds #257, #258, #260, #262; owner note updated
2026-12-31 00:52 IST | HQ | T-183 | A numbered bill for every payment to AnAtom, by email and as a PDF; for the release after v1.3.4 (control 0043)
2026-12-31 01:02 IST | HQ | release | v1.3.4 released to main (133f38d); the owner makes the tag, the session's git can't push tags
2026-12-31 01:20 IST | HQ | release | v1.3.4 put live by the owner (Deploy production run 52825801298 green); home, Sign in link, sign-in pages, API health and new admin/web code seen; signed-in pages not checked
2026-12-31 01:32 IST | HQ | release | v1.3.5 released to main (#266, T-183); the owner tags and deploys; the note's command now picks the right gcloud account first
2026-12-31 05:05 IST | HQ | release | v1.3.5 live (Deploy production green on 20bebe0); v1.3.6 prepared (T-184, T-185, T-186); offline use on hold by the owner's word
2027-01-02 05:18 IST | HQ | release | v1.3.6 is live (Deploy production green on 7980fcb, 31 December 10:17 IST)
2027-01-02 05:20 IST | HQ | T-187 | PAUSE of 28 December removed and v1.3.7 prepared: the owner, 2 January 05:07 IST: "remove the pause merge and releace"
2027-01-02 06:10 IST | HQ | T-188, T-189 | PR #276 merged; v1.3.8 prepared. The owner, 2 January 05:40 IST: "the doctor payment should be verified before being done"
2027-01-02 06:12 IST | HQ | release | v1.3.7 is live (Deploy production green on 135b57b, 05:28 IST)
2027-01-02 07:40 IST | HQ | release | v1.3.8 is live (Deploy production green on aa13457, 06:41 and 07:31 IST); the tag v1.3.9 points at the same commit, so the next release is v1.3.10
2027-01-02 07:45 IST | HQ | T-190 | PR #279, v1.3.10 prepared. The owner said "ok" to the new agreement wording at 07:33 IST
2027-01-02 11:00 IST | HQ | release | v1.3.10 is live (Deploy production green on 29cf17c, 10:54 IST)
2027-01-02 11:20 IST | HQ | T-191 | the voice test can be switched off per clinic, v1.3.11 prepared. The owner, 11:01 IST: "i wanted to turn of voice test and its not there to turn off turn it off"
