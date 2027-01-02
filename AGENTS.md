# AGENTS.md — Clinic OS: rules for every agent (Claude Code, Antigravity, HQ)

Read this whole file at the start of every session, before touching code.
- **Part A**: product engineering laws (architecture, clinical safety, privacy, design). These are non-negotiable.
- **Part B**: how the agents coordinate through `.collab/` in git.
- Source of truth for the product: `docs/MASTER-PLAN.md` (it wins over docs 00–09 when they disagree, see `.collab/DECISIONS.md`). Visual truth: `designs/stitch/`. Screen behaviour: `docs/FRONTEND-DESIGN-SPEC.md`.
- Wherever older docs say "merge to `main`", read it as **`dev`**. `main` only receives releases (B §3a).
- **Test and synthetic data only.** Real patient data, real audio or real prescriptions never go into the repo, CI, logs, fixtures or any free AI tier.

---

# PART A — Product engineering laws
## A1. Core Architectural Laws (Non-Negotiable)

1. **Modular "Main Station + Docks" Monolith:**
   - Core kernel lives in `packages/station/`. Optional/metered features live in `docks/<dock-id>/`.
   - **NEVER edit `packages/station/` inside a Dock PR.** If a dock needs a new port or UI slot, merge a small Station PR to `dev` first.
   - **NEVER import one dock from another dock** (`docks/A/*` importing `docks/B/*` is forbidden by ESLint). Communicate **only** through `event_outbox` events or `capability('...')`.
   - Create every new dock using `pnpm dock:new <id>`. Never hand-wire sidebar items or routes outside a dock manifest.

2. **Three-Layer Entitlement & RLS Security:**
   - Never write `if (plan === 'pro')` in application code. Always query entitlements via `packages/dock-sdk`.
   - Every dock table MUST be prefixed `dk_<dock>_*`, include `clinic_id uuid not null`, enable Postgres RLS using `has_dock(clinic_id, '<dock>')`, and ship an automated cross-clinic isolation test proving Clinic A cannot read/write Clinic B rows.

3. **Clinical Safety & Anti-Hallucination Laws:**
   - The AI Scribe is strictly **extractive documentation only**—never suggest diagnoses, never recommend unspoken drugs, and never guess unspoken doses/frequencies/durations. Unspoken values MUST remain `null` and disable `Approve, Print & Send` until resolved by the doctor (the only exception: D-067, below).
   - All allergy, duplicate-salt (FDC), Schedule H/H1/X, and max-daily-dose checks MUST be **100% deterministic TypeScript/SQL**—never LLM-based.
   - **Switching a check off (D-067):** every check is on by default. Only a Super Admin can switch off the allergy, duplicate, Schedule H1/X, max-dose or missing-dose check, for one clinic, with a saved reason. The doctor sees what is off, and the prescription keeps it. A missing dose then stays `null` and is printed as "Not written", never guessed. Nothing switches off patient consent, the doctor's approval or the audio wipe.
   - **Switching the voice test off (D-068):** voice needs a passed accuracy test for each clinic. Only a Super Admin can lift that for one clinic on paid Google, with a saved reason. The doctor then sees that voice is untested there. Everything else stays: unspoken values stay `null`, every voice line waits for the doctor, and the patient agrees first.
   - **5-Minute Audio Wipe:** Never persist raw patient audio long-term. Process ephemerally and delete within 5 minutes of consultation finish.
   - **Zero PII/Audio Logging:** Never log patient names, phone numbers, transcripts, prescriptions, or audio buffers to console, Sentry, or Worker traces.

4. **India Data Residency & No-Credit-Card, Zero-Lock-In Stack (plan v4, D-023 to D-028):**
   - **No credit card anywhere.** Oracle Cloud, Cloudflare R2, WAL-G and `infra/oracle-docker` are removed. Pick providers only after checking payment requirements and India-region availability.
   - **Vendor-Agnostic Rule (Swappable in 15 Mins):** NEVER import proprietary Supabase/Firebase/AWS DB or Auth SDKs (no `@supabase/supabase-js`, no Supabase Auth/Realtime/Storage). Use standard **PostgreSQL 16** (Drizzle ORM / `postgres.js`) via connection URLs, **Better Auth** (Email/WhatsApp OTP + Admin TOTP 2FA), **SSE + Upstash Redis** (`packages/station/realtime`), and `packages/station/storage` → **GCS Mumbai `asia-south1`** (UPI-prepaid GCP India).
   - **Hybrid DB topology (D-024):** a **control plane DB** with zero PHI (clinics with AES-256-GCM-encrypted `patient_db_url`, users, Better Auth tables, memberships, plans/docks/entitlements, meters, flags) and a **patient DB per clinic** reached only via `getClinicDb(clinicId)` (patients, consents, encounters, prescriptions, audit_logs, event_outbox, drug master, formulary, every `dk_<dock>_*` table). Default = shared Mumbai patient DB; a clinic may bring its own Mumbai Postgres. Same schema, RLS (`clinic_id` + `has_dock()`) and isolation tests on both. The patient DB mirrors dock entitlements (`clinic_docks_cache`) and active memberships so RLS stays SQL-only. PHI never goes in the control plane.
   - **Placement:** control plane DB and shared patient DB = two databases in the Postgres 16 on our own server in Mumbai (`soma-db`, D-053, `infra/server/`). Made-up data only until `start-real.sh` has run there.
   - **Hosting & realtime:** Cloudflare Pages (web/admin/public) + the Hono API on the same server behind a Cloudflare tunnel, as **one process** (T-136 keeps recording keys in its memory). The API also builds for Workers; the scribe must not run there. SSE. Production deploys are owner-only (D-020).
   - **Storage & backups:** GCS asia-south1 holds signatures and Rx PDFs. 6-hourly GPG-encrypted `pg_dump` of the control plane + shared patient DB made on the server → its own backup bucket, a daily check, and a monthly restore by the owner (D-051).
   - **DB Access Hygiene:** no browser-to-DB path. Every query flows through `apps/api` with verified Better Auth sessions + Postgres RLS (`clinic_id` + `has_dock()`). App roles are NOSUPERUSER/NOBYPASSRLS.
   - **India-Only AI Inference (Zero Data Retention, D-027):** Primary = **Vertex AI Mumbai (`asia-south1`) `gemini-2.5-flash` via `generateContent` with ephemeral Opus audio** (never the retired native-audio Live endpoint). `AI_MODE` = `mock` | `dev_synthetic` | `vertex_mumbai`; `GEMINI_DEV_SYNTHETIC_API_KEY` works only in `dev_synthetic` and is hard-blocked (throws) under `vertex_mumbai`. Fallback ASR = **Azure OpenAI `centralindia`** (`gpt-4o-transcribe`); fallback LLM = **AWS Bedrock India (`in.anthropic.claude-*`)**. Production Workers block `api.openai.com`, `api.anthropic.com`, `api.elevenlabs.io` and `generativelanguage.googleapis.com` through a tested egress allowlist. **Exception (D-033, D-056):** at most two clinics that a Super Admin switched on may use paid Google Cloud outside India (`google-clinic.ts`). Google doesn't train on it, but may keep a flagged recording for up to 90 days and its staff may listen to it. "Zero data retention" is not true for this path.
   - **WhatsApp:** `wa.me` links in pilot week 1, then the direct Meta Cloud API.
   - **Testing Gate:** T-001 (monorepo scaffolding) has no locked tests; automated unit, RLS isolation, and dock-matrix tests start from **T-004**.
   - **Browser Compute Rule:** Run Silero VAD silence trimming and `@react-pdf/renderer` PDF generation **in the browser** (keeps the small server free).
   - Never scrape 1mg/PharmEasy for the drug master. Use NRCeS CDCI / SNOMED CT India + pharmacist-reviewed brand CSV.

---

## A2. Visual, UX & Motion Laws (`docs/DESIGN.md`, screens in `designs/soma/`)

- Follow `docs/DESIGN.md`: flat blue areas, underlined fields, one filled button per area, plain words instead of icons, pills and cards. Approved by the owner on 2026-12-24 (D-041).
- The old Stitch look (`designs/stitch/`, teal, Inter, lucide icons) is retired. A screen keeps it only until its own task moves it. Do not mix the two looks on one screen.
- All styles come from `packages/ui`. Fonts are bundled; nothing loads from another site.
- **Anti-clutter:** no `slot:` or debug text, no trial or quota banners on clinical screens, no "Verified" badges (silence means verified), strictly **ONE language at a time** on prescription views.
- **Motion:** only `transform` and `opacity`, zero layout shift, long lists draw 20 rows at a time, and `prefers-reduced-motion` is always respected.

---

## A3. Multi-Agent GitHub Workflow (Claude Code + Antigravity)

- **Contract-First Locking:** Merge changes to `packages/schemas/`, `packages/db/`, and `packages/ui/` into `dev` before starting parallel dock branches.
- **1 Dock = 1 Branch = 1 PR:** Keep work cleanly separated by dock folder so Claude Code and Antigravity work in parallel without merge conflicts.
- **Verification Split:** Every PR must pass `pnpm typecheck`, `pnpm lint` (incl. dock-isolation rule), RLS isolation tests, dock combination matrix tests, and (for scribe changes) `evals/` with **0% hallucinated doses & ≥ 92% drug F1**. Antigravity runs browser visual & offline E2E verification against `designs/stitch/`.
- Secrets live strictly in environment variables (`.env.local` / Cloudflare secrets), never committed.

---

# PART B — Agent coordination protocol

Read this file first on every session, before touching code. It applies to:
- **HQ**: Claude in the "Buildstation" chat project (orchestrator)
- **CC**: Claude Code cloud sessions (claude.ai/code), workers
- **AGY**: Google Antigravity on the owner's Mac, worker and backup orchestrator
- **OWNER**: Aditya, the human

The repo is the single source of truth. Agents talk **only through files in `.collab/`**, committed to git. If it isn't in git, it didn't happen.

---

## 1. Roles

| Role | Can | Cannot |
|---|---|---|
| OWNER | Everything. Sign-ups, typing passwords/keys, accepting terms, paying, and **every production deployment** | — |
| Orchestrator (HQ by default, AGY when it holds the lease) | Write the plan, create/assign tasks, edit `BOARD.md`, review PRs, merge worker PRs into `dev`, **release `dev → main`** (B §3a), write `DECISIONS.md`, `STATUS.md`, `LESSONS.md` | Type passwords/keys, accept terms, pay |
| Worker (CC, AGY) | Claim a task, code on its own branch, run tests, open a PR to `dev`, write its report | Edit `BOARD.md`, edit locked tests, merge anything, touch another agent's branch |

## 0. Read before any work
1. `.collab/STATUS.md`: what works right now, tool versions, environment. With a named task, search it and `LESSONS.md` for the parts you touch: they are long.
2. `.collab/LESSONS.md`: every problem already hit and its fix. **Check it before debugging anything.**
When you hit a new problem and solve it, add it to `LESSONS.md` in the same PR (symptom → cause → fix → how to prevent).
When you change what works, update `STATUS.md`.

## 2. Orchestrator lease + automatic failover (so work never stops)
`.collab/LEASE.md` names the current orchestrator and an expiry time (IST). Only the lease holder orchestrates.
- **Heartbeat:** every time the lease holder acts (each session, each automation tick), it renews the lease, setting `expires` to **now + 4 h**, and commits `.collab/HEARTBEAT.md` (`agent, time, what it did`). Keep it to one small commit per session.
- **Automatic takeover (pre-approved by the owner, D-023):** if the lease has **expired**, the other agent takes it at its next run, with no owner message needed. It updates LEASE.md, logs it, and writes a short `msgs/to-<other>/` note.
- **Running out of usage/quota:** before stopping, the holder writes `msgs/to-<other>/…-handover.md` (what's in flight, next steps) and sets `expires` to now, so the other agent takes over at once.
- **Handback:** HQ is the default. When HQ runs and AGY holds a valid lease, HQ writes `msgs/to-agy/…-handback-request.md`. At its next tick, AGY finishes its current step, sets the lease to HQ and logs it. HQ never takes a valid (unexpired) lease by force.
- Both agents follow the same rules while holding the lease: B §3a release gate, B §3b no production deploys.

## 3. Git rules
- Branches: `main` (released by the orchestrator, §3a), `dev` (integration), and workers on `cc/T-###-slug` or `agy/T-###-slug`.
- Always `git pull --rebase origin dev` before reading `.collab/` and before pushing.
- Small commits; message format `T-###: what changed`.
- Commit identity: `AdityaEvilIncorporated <64796505+AdityaEvilIncorporated@users.noreply.github.com>`.
- PRs go into `dev` only. Title `T-###: <task title>`. Body links the task file and the report.
- Never force-push to `dev` or `main`. Never rewrite another agent's commits.

### 3a. Releasing to main (orchestrator only)
Release by PR `dev → main` only when all of these hold:
1. CI is green on `dev`.
2. The full test suite (`docs/TESTING.md`) passes on a fresh clone of `dev`.
3. The app starts and the smoke test passes.
4. `STATUS.md` is updated, with nothing marked BROKEN on a released feature.
Merge with a merge commit, tag `vX.Y.Z`, and log it. If anything fails, don't release: open a task.

### 3b. Deployment (owner only)
- Agents may merge to `dev`, release `dev → main` (§3a), and run **preview** deploys. They must **never** deploy to production, trigger the production deploy workflow, or change production secrets. Non-secret production GitHub Actions variables (such as `PROD_*_ORIGIN`) may be set by the orchestrator only when the owner explicitly asks in the session (D-060).
- Production deploys run only from `.github/workflows/deploy-production.yml` (manual `workflow_dispatch`, guarded to the owner's GitHub account, from a `main` tag). After a release, the orchestrator writes `msgs/to-owner/` with the tag, the changelog and "ready to deploy".

## 4. Claiming a task (git is the lock)
1. Pick a task in `.collab/BOARD.md` under **Ready** whose `owner:` is you or `any`.
2. Create `.collab/claims/T-###` containing `<agent> <ISO time IST>`. Commit and push to `dev` **alone, immediately**.
3. If the push is rejected: pull, then check. If someone else's claim file exists, the task is theirs: pick another.
4. A claim older than 6 hours with no commits on its branch is stale. The orchestrator may delete it.

## 5. Doing a task
1. Read the task file `.collab/tasks/T-###.md` fully: goal, acceptance, files in scope.
2. Branch from latest `dev`.
3. Acceptance tests listed under **Locked tests** must not be edited by workers. If one is wrong, write `msgs/to-<orchestrator>/` and stop that part.
4. Run the full test command from `docs/TESTING.md` (or the task), including `pnpm format:check`, before opening the PR.
5. Write `.collab/reports/T-###.md` (template below) and include it in the PR.
6. Open the PR to `dev`, once, when it is finished: every push to an open PR costs about 8 of the month's GitHub minutes, a draft costs none (L-088). Put anything for `LOG.md`, `STATUS.md` or `LESSONS.md` in your report under "For HQ"; the orchestrator copies it over after the merge, so parallel PRs don't conflict.
7. If you made a claim file, delete it in the same PR. Tasks HQ dispatches directly need no claim.

## 6. Messages
- A file in `.collab/msgs/to-<who>/` named `YYYYMMDD-HHMM-<from>-<topic>.md`.
- Content: what you need, the task id, options if a choice is needed.
- The recipient handles it, then moves it to `.collab/msgs/done/` in a commit.
- Finished tasks, reports and old messages move to `.collab/archive/`.
- `to-owner/` is for things only a human can do: sign-ups, secrets, payments, approvals, decisions. Keep these short and give exact steps.

## 7. Files in `.collab/`
| File | Who writes | What |
|---|---|---|
| `LEASE.md` | orchestrator | current orchestrator plus expiry |
| `BOARD.md` | orchestrator only | Backlog / Ready / In progress / Review / Done |
| `PLAN.md` | orchestrator | milestones, order, architecture summary |
| `DECISIONS.md` | orchestrator | dated, numbered decisions (never deleted, only superseded) |
| `tasks/T-###.md` | orchestrator | one task each |
| `claims/T-###` | worker | lock |
| `reports/T-###.md` | worker | what was done, test output, known gaps |
| `msgs/to-*/` | anyone | async messages |
| `LOG.md` | anyone, **append only**, one line each | `YYYY-MM-DD HH:MM IST | agent | T-### | event` |
| `STATUS.md` | anyone (keep it true) | what works / broken / untested, pinned versions, environments |
| `LESSONS.md` | anyone, add-only | problem → cause → fix → prevention |
| `TOOLS.md` | anyone | installed tools/MCP/plugins and automations |
| `PAUSE` | owner (or orchestrator) | exists = everyone stops |
| `ACCOUNTS.md` | orchestrator | which services exist, who owns them, where the secret lives. **Never the secret itself.** |

## 8. Secrets and accounts (hard rules)
- Never write a password, API key, token or connection string with a password into any file, commit, PR, log or message.
- Secrets live only in GitHub Actions secrets, the cloud environment's secret settings, or a local `.env` that is git-ignored, entered by the OWNER.
- Code reads secrets from env vars named in `.env.example` (names only, no values).
- Account sign-ups: the orchestrator may open the page and fill in non-secret fields. The owner types the password, accepts the terms and pays. Ask via `msgs/to-owner/` with exact steps, then keep working on something else.
- Use test data only. No real customer or patient data.

## 9. Quality bar for a PR
- Clinic OS gates (Part A §A3): `pnpm typecheck`, `pnpm lint` (incl. dock isolation), RLS isolation tests, dock matrix tests, and `pnpm evals` for scribe changes (0% hallucinated doses, ≥ 92% drug F1). UI PRs include screenshots compared with the matching `designs/stitch/` screen.
- No PII in logs, test names or fixtures. Synthetic data only.
- Tests pass (paste the summary line into the report).
- Lint/typecheck pass.
- No unrelated files changed.
- Any new env var is added to `.env.example` and `ACCOUNTS.md`.
- UI changes: a screenshot path or short description in the report.

## 9a. Speed and tools
Parallel worktrees, automations, MCP servers, plugins and installs follow `docs/AGENT_POWERS.md`. Record every tool and automation in `.collab/TOOLS.md`. **Kill switch:** if `.collab/PAUSE` exists, all agents and automations stop.

## 10. Templates

**Task (`tasks/T-###.md`)**
```
# T-###: <title>
owner: any | cc | agy        size: S | M | L        depends: T-###, …
## Goal
## Acceptance (must all be true)
- [ ] …
## Locked tests
- tests/acceptance/<file>   (workers must not edit)
## In scope (files/dirs)
## Out of scope
## Notes
```

**Report (`reports/T-###.md`)**
```
# Report T-### — <agent> — <date>
## Done
## Test output (summary lines)
## Not done / known gaps
## Follow-ups suggested
```
