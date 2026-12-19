# Setup — HQ + Claude Code cloud + Antigravity, one repo

## How it fits together
```
              OWNER (Aditya): sign-ups, passwords/keys, terms, payments
                   │
   HQ (Claude chat, "Buildstation" project) ── orchestrator
     • plans, writes .collab/ tasks, reviews PRs, merges into dev, releases to main
     • pushes to GitHub directly; starts Claude Code cloud runs as one-shot scheduled tasks
     • reads the Mac folder through the Claude desktop app link
                   │  GitHub repo = shared bus (.collab/ folder)
        ┌──────────┴───────────┐
   CC (Claude Code cloud)    AGY (Antigravity on the Mac)
   branch cc/T-###           branch agy/T-###, local clone
   PR → dev                  PR → dev; backup orchestrator via LEASE.md
```

## One-time steps for the owner (about 15 minutes)

**1. Create the repo (browser, GitHub).**
Create `AdityaEvilIncorporated/clicking`, private and empty. Then add a branch `dev`. Optional: a ruleset on `main` that requires a PR and green CI. HQ releases through a PR, so this only blocks accidents.

**2. Put the kit in the repo.**
Tell HQ "repo created: <name>". HQ attaches the repo with push access and pushes this kit to `main` and `dev` itself. You approve the access prompt.

**3. Clone it on the Mac (Terminal, as `adi`).**
```bash
mkdir -p ~/Projects && cd ~/Projects
git clone https://github.com/AdityaEvilIncorporated/clicking.git
cd clicking && git checkout dev
git config user.name "AdityaEvilIncorporated"
git config user.email "64796505+AdityaEvilIncorporated@users.noreply.github.com"
```
Git will use your existing GitHub sign-in (Keychain / `gh auth login`). Don't paste tokens into any chat.

**4. Connect the folder to HQ.**
In the Claude desktop app, in this chat, choose **+ → Add folder → ~/Projects/clicking**. HQ can then read what Antigravity writes, even before it is pushed.

**5. Open the same folder in Antigravity.**
Open `~/Projects/clicking` as the workspace and paste the prompt from `docs/ANTIGRAVITY_PROMPT.md` as the first message, or save it as a workspace rule.

**6. Claude Code cloud environment (claude.ai/code).**
Connect the GitHub repo, set the default branch to `dev`, and add secrets (e.g. `DATABASE_URL`) in the environment settings when they exist.

**7. Accounts and databases.**
When a task needs a service such as a Postgres host, HQ writes `.collab/msgs/to-owner/` with the exact page, plan (free tier) and settings. HQ can open the sign-up page in the built-in browser and fill in the non-secret fields. **You** type the password, accept the terms, and paste the key into GitHub or cloud secrets or into `.env`. After that, agents create schemas, migrations and seed data themselves.

## Daily loop
1. Ask HQ, e.g. "status" or "next milestone". HQ updates the board and dispatches tasks: CC runs start in the cloud, and AGY picks up `owner: agy` tasks.
2. Workers open PRs to `dev`. HQ reviews, runs the tests, and merges.
3. At a milestone, HQ runs the release checklist (AGENTS.md §3a), then merges `dev → main` and tags it.
4. If HQ is out of usage, tell Antigravity: "take the lease until <time>".

## What HQ will never do
Type passwords or keys, accept terms, pay, or approve permission prompts. Those stay with you, even with full control, because they are safety rules.
