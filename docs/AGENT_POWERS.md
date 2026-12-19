# Agent powers: parallel work, automations, tools, MCP, plugins
Applies to AGY (Antigravity) and to Claude Code, both local and cloud. Always follow AGENTS.md; this file only adds how to go faster.

## 1. Parallel work (the safe way)
**Rule: one task = one claim = one branch = one worktree = one agent.** Two agents never share a working folder.

```bash
# from the main clone (~/Projects/<repo>), for each task you run in parallel:
git fetch origin
git worktree add ../<repo>-T-007 -b agy/T-007-slug origin/dev
# when merged:
git worktree remove ../<repo>-T-007
```
- Claim every task first (AGENTS.md §4) and push each claim before starting.
- Maximum **3 parallel tasks per agent** on this Mac (16 GB RAM). Cloud CC runs don't count.
- Pick tasks that touch **different files**, i.e. the "In scope" sections don't overlap. If they overlap, run them one after another.
- Shared files (lockfile, DB migrations, `.collab/BOARD.md`) are changed by one task at a time. Migrations get a timestamped filename to avoid clashes.

**Antigravity options:**
- Agent Manager: one conversation per worktree, side by side.
- Subagents: define helpers in `.agents/agents/<name>.md` (e.g. `tester`, `reviewer`) and call them with `@name`.
- `/swarm`: named agents plus a verifier on a shared message board. Good for splitting one large task.
- `/run-workflow`: a Python script that runs agents in parallel and sequential phases.

**Claude Code options:**
- Subagents in `.claude/agents/<name>.md` for test-writing and review.
- Separate sessions in separate worktrees.
- Cloud: HQ dispatches one cloud run per task.

## 2. Automations (recurring loops)
Antigravity: `/automation` (Automations tab, recurring background task) or `/schedule` (wake this conversation later or on repeat).
Recommended automations, created only by the agent holding the role:

| Name | Who | Every | Does |
|---|---|---|---|
| `collab-tick` | AGY worker | 30 min | pull dev → handle `msgs/to-agy/` → if under 3 tasks running, claim the next Ready `agy`/`any` task |
| `pr-watch` | Orchestrator | 30 min | review open PRs into dev, merge the good ones, comment on the rest |
| `health` | Orchestrator | 6 h | fresh clone of dev → full tests → update STATUS.md; a failure becomes a task |

- Every automation must stop if `.collab/PAUSE` exists. The owner can create that file to stop everything.
- Log each automation's start, stop and changes in `LOG.md`, and list it in `.collab/TOOLS.md`.
- Automations must never take the orchestrator role or release to `main`. Those need a live session.

## 3. Installing tools, MCP servers, plugins and skills
Allowed when a task needs it. Rules:
1. **Trusted sources only:** official vendor packages, the Antigravity/Claude marketplaces, or GitHub repos of the vendor or of well-known projects. No random scripts piped into a shell.
2. **Project-scoped first:** prefer repo-local config (`.agents/`, `mcp_config.json` in the workspace, `.mcp.json` for Claude Code, `npx`/dev dependencies) over global installs, so every agent and CI gets the same setup.
3. **No secrets in config:** MCP configs reference env vars, e.g. `"env": {"SUPABASE_ACCESS_TOKEN": "${SUPABASE_ACCESS_TOKEN}"}`. The owner sets the values.
4. **Pin versions** (see LESSONS L-001), and record every addition in `.collab/TOOLS.md`: name, version, why, scope, who added it.
5. **Don't stack sandboxes** (LESSONS L-004). Never launch `agy --sandbox` from inside another sandbox.
6. Global installs on the Mac (`brew`, `npm -g`, `pipx`) go under user **adi** and get noted in TOOLS.md.

**Where things go:**
| | Antigravity | Claude Code |
|---|---|---|
| Rules | `.agents/rules/*.md`, `AGENTS.md` | `CLAUDE.md` (points to AGENTS.md) |
| MCP servers | `mcp_config.json` (workspace) or `~/.gemini/config/` | `.mcp.json` in repo, or `claude mcp add` |
| Subagents | `.agents/agents/<name>.md` | `.claude/agents/<name>.md` |
| Skills | `.agents/skills/<name>/SKILL.md` | `.claude/skills/<name>/SKILL.md` |
| Plugins | `.agents/plugins/<folder>/` | Claude Code plugin marketplace |
| Hooks | `hooks.json` | `.claude/settings.json` hooks |

**Useful MCP servers** (add when needed, from the vendor's official docs):
- GitHub (PRs and issues)
- A Postgres MCP pointed at the local dev database (never production) for migrations and queries
- Playwright/browser for UI checks
- The docs servers of your frameworks

## 4. Accounts and services
Agents may open sign-up pages and prepare everything else. The **owner** types passwords, accepts terms, pays and approves permission prompts (AGENTS.md §8). Ask through `.collab/msgs/to-owner/` with exact steps, then keep working.

## 5. Claude Code on the Mac (optional third worker)
If the owner installs Claude Code locally (`npm i -g @anthropic-ai/claude-code`, as adi, then `claude` and sign in), it works like AGY:
- Open it in its own worktree and give it the task id. It reads CLAUDE.md, which points to AGENTS.md.
- Headless one-off: `claude -p "Do T-012 per AGENTS.md"` in that worktree.
- It uses branches `cc/T-###`, the same as cloud runs.

## 6. Claude Code advisor (`/advisor`), on by default for CC workers
**What it is:** while working, Claude consults a second, stronger model at key moments: before committing to an approach, when stuck on a repeating error, and before declaring a task done. The advisor sees the whole conversation and returns guidance before Claude continues.

**How it's set up here:**
- `.claude/settings.json` in the repo sets `"advisorModel": "opus"`, so every Claude Code session on this repo (cloud runs and the Mac) inherits it. Subagents inherit it too.
- Recommended pair: **Sonnet main + Opus advisor**. You get near-Opus judgement on the hard decisions at closer to Sonnet cost. The advisor must be at least as capable as the main model, otherwise Claude Code doesn't attach it.
- In a session: `/advisor` opens a picker, `/advisor opus` sets it, and `/advisor off` turns it off. For headless/one-off runs, `--advisor opus`.
- Needs a recent Claude Code version. If the advisor doesn't attach, update Claude Code and note it in STATUS.md.

**Rules:**
- Use it for M/L tasks, debugging after the first failed test run, and the final check before a PR.
- For trivial S tasks (typos, docs), `/advisor off` saves usage. Advisor calls count against Claude usage.
- If you're stuck after 3 full test runs even with advisor help, stop as AGENTS.md says. The advisor doesn't lift that limit.
- Antigravity has no `/advisor`. Its equivalent is `@reviewer` before each PR, and `/boost` for hard bugs if the plan includes it.

## 7. Ruflo (github.com/ruvnet/ruflo, formerly "claude-flow"): trial first, contained
**What it is:** an agent "meta-harness" for Claude Code, Codex and Antigravity. It brings swarms (agent teams with a queen/hierarchy and consensus), vector memory, hooks, skills and a very large MCP server.

**Why it's contained:** it has its own coordination, memory and hooks, and writes `.claude/`, `.claude-flow/`, `CLAUDE.md` and settings. Run unchecked, it could overwrite our rules and become a second coordinator, which is exactly the "fix the factory" trap (LESSONS L-012). Its MCP server is also huge, which can crowd an agent's context.

**Where it's allowed:**
- ✅ **Inside one claimed task**, to split that task among sub-agents (a swarm), search the codebase or remember context.
- ❌ Never for claiming tasks, editing BOARD.md, merging, releasing or anything in `.collab/`. Our `.collab/` protocol stays the only source of truth.

**How to install (only after T-002 passes):**
- Claude Code, preferred, because the plugin route writes no files into the repo:
  `/plugin marketplace add ruvnet/ruflo` → `/plugin install ruflo-core@ruflo`
- Antigravity: `npx ruflo@<pinned-version> init --antigravity` on a **branch**, then review the diff. Keep our `.agents/rules/collab.md` and `AGENTS.md` unchanged and on top. Drop anything that conflicts.
- MCP (optional): `claude mcp add claude-flow -- npx ruflo@<pinned-version> mcp start`.
- **Pin the exact version** (no `@latest`, L-001). **Never** use the `curl … | bash` installer. Record everything in `.collab/TOOLS.md`.
- If it's ever run with `init`, restore our `CLAUDE.md` and `AGENTS.md` afterwards if it changed them.

**Remove it if:** it slows agents, fills their context, fights the `.collab` rules, or breaks twice. Uninstall, log a lesson, and carry on without it.
