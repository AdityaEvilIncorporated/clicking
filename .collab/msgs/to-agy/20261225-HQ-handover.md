# Handover to Antigravity, from HQ, 25 December 2026

The owner asked for this on 25 December, 15:42 IST: **you start today**, you take over the scribe as well, and you guide them through the launch and the first five clinics. Claude's session ends today; Claude is back on Wednesday 30 December.

**The lease is yours now** (`LEASE.md`). Your first act: commit `HEARTBEAT.md` to `dev` (who, when, "started"). From then on Claude merges nothing into `dev`. Then look at the open pull requests: only 63 (legal drafts) should be open, and it stays open. When Claude writes `msgs/to-agy/…-handback-request.md`, finish your step and give the lease back.

## Where things stand (25 December, 15:45 IST)
Read `BOARD.md` and "Known broken right now" in `STATUS.md`.

- **v1.1.0 is final:** on `main` at 7052b08, with its tag. The test server and test sites run the same code. It is not in production.
- `soma`, `app.soma` and `admin.soma.anatomlabs.in` are active and empty until production is published.
- The new backup key works: the owner saw `RESTORE OK`.
- **The load test failed on 25 December, on speed only** (`e2-micro`, 12 clinics at twice their average, 30 minutes): no foreign rows, 3 failed calls of 2,533 (pieces of a recording, 504); 95% of the screens opened within 4.8 s (reception) and 8.5 s (consultation), the limit is 1 s. Half of them opened within 0.5 s. **The owner decided (D-059): this server for clinics 1 and 2, then `e2-small`.**
- Clinics start with typed prescriptions. The scribe did not pass its test (`reports/T-125-score.md`) and stays off. Its notes could also name a diagnosis that the doctor never said; that is fixed in `dev` (pull request 185), not in v1.1.0.
- Autopay and automatic WhatsApp wait for Cashfree and Meta accounts. "Not checked" notes on medicines are right (D-057).

## What you do, in this order
The owner asked on 25 December to be guided from here through the first five clinics. Give them **one step at a time**: say it plainly, wait, check the result, go on. Their short version is `owner-guide-first-5-clinics.md` in the project's files.

1. **The server's size** is decided (D-059). Before part C, ask if the shorter proof was done: the same load test with only two clinics (`msgs/to-owner/20261225-go-live.md`, step B3). After part C no load test can run on this server, because it holds real data. If two clinics were too slow, the owner decides again before going live. Move to `e2-small` before clinic 3, before recording is on, or when screens often take over 2 seconds. You guide the launch from B2 on; the owner has not reported B2 as done. Cloudflare's flood protection is set (same file, "Protection against floods"): after C6, walk one whole visit on the live address to see that it blocks nobody.
2. **Going live**, by `msgs/to-owner/20261225-go-live.md`. Claude's setup thread guides the owner through it today, as long as its session lasts. **Only one of you works on the launch.** Ask the owner: "Is Claude's setup thread still guiding you?" If yes, leave the launch alone and do step 5. If it has stopped, or the owner wants you to take over, let them tell that thread so, and go on at the first step that is not done. Find it with the table below, not from memory. If the owner can open `setup/go-live.md` in the Claude project, its "Progress" list shows it too.
   **Part C only when the owner says in their own words that the first clinic has signed and the patient consent is in use**: `start-real.sh` makes them type exactly that. "We are signing today" is not enough. Never advise them to type it before it is true. You prepare and check; the owner runs, types and presses.

   | Step in go-live.md | It is done when (you only read, never change) |
   |---|---|
   | A1 load test | done: failed for 12 clinics, the owner keeps the server for 1 to 2 (D-059) |
   | B1 papers | the owner says so |
   | B2 v1.1.0 on the server | the owner's output says `ok: …-7052b08ab8 is running` |
   | C1 test site off the server | `gh variable list` has no `PREVIEW_API_ORIGIN`, and the newest **Deploy preview** run is later than that |
   | C2 variables | `gh variable list` shows the four `PROD_*_ORIGIN` |
   | C3 real start | a file `~/soma-keys-*.gpg` is on the Mac, and the owner saw `ok: the API runs with real data`. **If in doubt, ask; never let it run a second time to find out** |
   | C4 admin login | the owner saw `Done. … is the Super Admin.` |
   | C5 key | `gh secret list` shows `PROD_API_PROXY_KEY` (you see the name only) |
   | C6 production | `gh run list --workflow deploy-production.yml` shows a green run for `v1.1.0`, and `https://app.soma.anatomlabs.in/api/health` says `"ok":true` |
   | D | the owner shows each one |
3. **The first clinic, and then clinics 2 to 5**, by `docs/ONBOARDING.md`. Before clinic 2 the owner has decisions to make; put them on the table while clinic 1 runs, not on the day.
4. **The test site in the browser**, with made-up patients only: the doctor's account, the front desk's and a third one in another clinic. After part C the live server holds real data: never test there. The test site then needs its own test database and keys on GitHub, which nobody has checked yet.
5. **The scribe's accuracy, the owner's first wish. It is yours now.** Start with `reports/T-125-next.md` (scores, the ways to compare, the exact next step) and `scribe-tools/README.md`. Branch `agy/T-125-…`.
   - **You may** change the prompts, the model, the way (one step, or words first), the name matching, the spelling list and the clinic's own list, score them, and merge your pull request into `dev` when every GitHub check is green, `evals` too.
   - **These stay as they are.** You may make them stricter, never looser: the gate (92% of medicines, no made-up dose: `packages/scribe/src/gate.ts`), the checks that a value was really spoken (`support.ts`, `grounding.ts`, `notes.ts`), an unspoken value stays empty and blocks Approve, no diagnosis that the doctor didn't name, all of `packages/safety`, consent, the deletion of recordings within 5 minutes, and the right answers in `evals/`. If one of them seems wrong, write it down for Claude.
   - **The 20 new recordings** (consult41 to consult60; prompt in `scribe-tools/`) are for scoring only. Score them once, with the version you think is final. Don't look at their misses to improve it; a second score on the same 20 is no longer a fair test. Improve on the first 40.
   - **Known so far** (40 clean): writing the words first finds many more notes (complaints 91% instead of 73%, diagnosis 81% instead of 62%, advice 90% instead of 75%), but makes 3 wrong medicine lines instead of 1. So it is not in the app. Next: the report's step 1.
   - Report every score as it is, medicines and notes, clean and noisy, with what you changed and the cost for one visit. If words or numbers got worse anywhere, say so.
   - Made-up recordings only on the free Google key. The key is the owner's: they put it in the environment, never in a file or the chat.
   - **Off for every clinic until the gate is passed**, and then still the owner's steps: paid Google, the clinic's yes, and the score entered with `record-eval.sh` from the real report. Ask the owner if the notes must pass a test too (`reports/T-125-notes.md`).
6. **The small open faults** under "Small, open" in `STATUS.md`: the first is yours, the second waits for Claude.
7. **T-146, a clinic uploads its own medicines** (`tasks/T-146.md`). Build it and open the pull request, but leave it open: Claude reviews and merges it.
8. **Other open tasks on the board** marked for you. Small screen and wording faults: one task file each, branch `agy/T-###-slug`, one pull request into `dev`.

## What waits for Claude
Write a task file and leave it open. Do not merge a change to:
- safety checks, doses, allergies, or the block on an empty dose;
- consent and recording; in the scribe only what step 5 lists as staying as it is;
- sign-in, roles, access between clinics;
- the database: no new migration;
- payments, bills, autopay;
- `infra/server`, the deploy workflows, the locked tests.

If such a fault can hurt a patient, leak data or lose money, tell the owner at once and advise them to stop using that part.

## Never
- Run **Deploy production**, `start-real.sh` or `first-admin.sh`, or change production secrets, variables or settings. They are the owner's.
- Ask for a password, key or code in chat, or write one into a file.
- Use real patient data or real recordings before the owner says that the agreement and the consent are in use. Never send real audio to a free Google key.
- Switch on the scribe for a clinic whose test has not passed (92% of medicines, no made-up dose), or write its score by hand.
- Skip, weaken or delete a test to get green. Merge with a red check. Force-push `dev` or `main`.

## How you work
- `git pull --rebase origin dev` first; stop if `.collab/PAUSE` exists. Search `LESSONS.md` before you debug.
- Merge into `dev` only your own small pull requests and scribe accuracy changes (step 5), one at a time, with every GitHub check green.
- Release to `main` only what fixes a fault that blocks the first clinic, by AGENTS B §3a.
- The name is "Soma", "Soma by AnAtom" in footers. It is clinic management software, never "medical software".
- Keep `BOARD.md` and `LOG.md` true. Before Claude returns, write `msgs/to-claude/20261230-handover.md`: what you did, what failed, what is open.
