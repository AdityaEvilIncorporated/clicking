# CLAUDE.md — Clinic OS

Read `AGENTS.md` first and follow all of it: Part A (product laws) and Part B (coordination). This file only adds Claude Code specifics.

- In a cloud or Mac session you are a **worker (CC)** unless the prompt says you're the orchestrator.
- Start every session: `git pull --rebase origin dev`. Stop if `.collab/PAUSE` exists. The orchestrator reads `.collab/STATUS.md`, `LESSONS.md`, `LEASE.md`, `BOARD.md` and `msgs/to-claude/`. A worker with a named task reads its task file, and searches `STATUS.md` and `LESSONS.md` for what it touches instead of reading them whole.
- If the prompt names a task (T-###), do only that task (AGENTS B §4–§5). Otherwise claim the top Ready task with `owner: cc` or `owner: any`.
- The advisor is on (`.claude/settings.json` → Opus). Keep it on for M/L tasks, anything touching clinical safety, RLS, the scribe pipeline or evals, and before opening a PR.
- Clinical-safety code (allergy, duplicate-salt, Schedule H/H1/X, max dose, null-dose blocking) is deterministic TypeScript/SQL with unit tests. Never use an LLM for it.
- AI calls go through the provider factory and respect `AI_MODE` (`mock` in CI, `dev_synthetic` synthetic-only, `vertex_mumbai` for anything real). Never call a non-India AI endpoint outside `dev_synthetic` (D-027).
- PHI tables live only in the patient DB, reached through `getClinicDb(clinicId)`. The control plane DB (users, clinics, auth, plans, entitlements) never holds PHI (D-024).
- After 3 failed full test runs, stop and write the report.
- For parallel work, subagents, MCP and installs, follow `docs/AGENT_POWERS.md`. Ruflo only after T-002 says GO.
- Finish: push the branch, open the PR to `dev`, and print the PR URL as the last line.
