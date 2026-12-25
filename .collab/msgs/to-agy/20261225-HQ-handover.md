# Handover to Antigravity, from HQ, 25 December 2026

The owner asked for this: Claude stops after its last session on 25 December. You go on from Monday 28 to Wednesday 30 December, then Claude is back.

**The lease.** HQ's lease ends on 27 December, 00:00 IST. Take it at your first run after that (AGENTS B §2) and renew it at each run. When Claude writes `msgs/to-agy/…-handback-request.md`, finish your step and give it back.

## Where things stand (25 December, 15:40 IST)
Read `BOARD.md` and "Known broken right now" in `STATUS.md`.

- **v1.1.0 is final:** on `main` at 7052b08, with its tag. The test server and test sites run the same code. It is not in production.
- `soma`, `app.soma` and `admin.soma.anatomlabs.in` are active and empty until production is published.
- The new backup key works: the owner saw `RESTORE OK`.
- **The load test was running** when this was written (result about 15:52). Ask the owner for its last 30 lines.
- Clinics start with typed prescriptions. The scribe did not pass its test (`reports/T-125-score.md`) and stays off. Its notes could also name a diagnosis that the doctor never said; pull request 185 fixes that and is not in v1.1.0.
- Autopay and automatic WhatsApp wait for Cashfree and Meta accounts. "Not checked" notes on medicines are right (D-057).

## What you do, in this order
The owner asked on 25 December to be guided from here through the first five clinics. Give them **one step at a time**: say it plainly, wait, check the result, go on. Their short version is `owner-guide-first-5-clinics.md` in the project's files.

1. **The load test's result.** Passed: go on. Failed: `docs/ONBOARDING.md`, "If the load test fails". Another clinic's rows seen means stop, whatever else it says.
2. **Going live**, by `msgs/to-owner/20261225-go-live.md`. Parts A and B now. **Part C only when the first clinic has signed and the patient consent is in use**: `start-real.sh` makes the owner type exactly that. Never advise them to type it before it is true. You prepare and check; the owner runs, types and presses.
3. **The first clinic, and then clinics 2 to 5**, by `docs/ONBOARDING.md`. Before clinic 2 the owner has decisions to make; put them on the table while clinic 1 runs, not on the day.
4. **The test site in the browser**, with made-up patients only: the doctor's account, the front desk's and a third one in another clinic. After part C the live server holds real data: never test there. The test site then needs its own test database and keys on GitHub, which nobody has checked yet.
5. **The scribe's accuracy, the owner's first wish now.** Read `reports/T-125-next.md` (in pull request 185).
   You may: help the owner make the 20 new recordings (consult41 to consult60, prompt in the project's files under `scribe-test/`), check that the zip has every file and answer sheet, and keep it safe for Claude. Nobody looks at them to improve the scribe: they are only for scoring, once, with the final version.
   Claude does on Wednesday: the comparison of ways, any change to the prompts, the checks or the model, the score, and the owner's question if the notes must pass a test too (`reports/T-125-notes.md`).
6. **The small open faults** under "Small, open" in `STATUS.md`: the first is yours, the second waits for Claude.
7. **T-146, a clinic uploads its own medicines** (`tasks/T-146.md`). Build it and open the pull request, but leave it open: Claude reviews and merges it.
8. **Other open tasks on the board** marked for you. Small screen and wording faults: one task file each, branch `agy/T-###-slug`, one pull request into `dev`.

## What waits for Claude
Write a task file and leave it open. Do not merge a change to:
- safety checks, doses, allergies, or the block on an empty dose;
- consent, recording, the scribe and its test, or the score's gate;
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
- Merge into `dev` only your own small pull requests, with every GitHub check green.
- Release to `main` only what fixes a fault that blocks the first clinic, by AGENTS B §3a.
- The name is "Soma", "Soma by AnAtom" in footers. It is clinic management software, never "medical software".
- Keep `BOARD.md` and `LOG.md` true. Before Claude returns, write `msgs/to-claude/20261230-handover.md`: what you did, what failed, what is open.
