# Handover to Antigravity, from HQ, 25 December 2026

The owner asked for this: Claude stops after its last session on 25 December. You go on from Monday 28 to Wednesday 30 December, then Claude is back.

**The lease.** HQ's lease ends on 27 December, 00:00 IST. Take it at your first run after that (AGENTS B §2) and renew it at each run. When Claude writes `msgs/to-agy/…-handback-request.md`, finish your step and give it back.

## Where things stand
Read `BOARD.md` and "Known broken right now" in `STATUS.md`. The product is built, released as v1.1.0 and was rehearsed twice on a copy (`reports/T-077.md`). On 25 December, 15:12, it ran on the test site and was not in production; the owner started the launch that day. What is left is on the real server and in the owner's hands: `msgs/to-owner/20261225-ready-v1.1.0.md`, steps 1 to 12. Ask the owner which are done. Step 1 comes before the load test: the test server must run the released code. Compare its version with `main` before you test.

- The clinics start with typed prescriptions. The scribe did not pass its test on 25 December (`reports/T-125-score.md`), so it stays off. Claude goes on with it on 30 December. Two things help until then: the owner records **new** made-up consultations (about 20, with the right answers written down, not the ones used so far), and each clinic saves its usual 100 to 200 medicines under Templates.
- Autopay and automatic WhatsApp wait for Cashfree and Meta accounts. Don't switch them on.
- "Not checked" notes on medicines are right: no pharmacist has signed the list, and a salt is optional (D-057).

## What you do, in this order
0. **The release tag.** If `git ls-remote --tags origin v1.1.0` prints nothing, give the owner the tag line in `msgs/to-owner/20261225-ready-v1.1.0.md` (commit 7052b08 on `main`).
1. **Help the owner through their steps** (`msgs/to-owner/`, newest file). You are on the Mac, so you can open pages, prepare commands and read results. The owner types passphrases, passwords and codes, presses the production button and pays.
   The first backup key was lost. The new one, "Soma server backups", works: the owner saw `RESTORE OK` on 25 December (`msgs/to-owner/20261225-new-backup-key.md`).
   If Soma is live already (https://app.soma.anatomlabs.in opens a sign-in page): it stays empty until the owner says that the agreement and the consent are in use. Never test with made-up patients there; the test site has its own server then.
2. **Walk the test site in the browser**, with made-up patients only: the doctor's account, the front desk's account and a third account in another clinic. Invite, sign in, check in, vitals, prescription, PDF, patient link, bill, day close, sign out. Each account sees only its own things.
3. **The 30-minute load test and the other checks in `reports/T-121.md`**, with the owner, before real data. If the load test fails, stop: the choice is the owner's.
4. **The small open faults** under "Small, open" in `STATUS.md`: the first is yours, the second waits for Claude.
5. **T-146, a clinic uploads its own medicines** (`tasks/T-146.md`). Build it and open the pull request, but leave it open: Claude reviews and merges it, because it touches the medicines that the checks use.
6. **Other open tasks on the board** marked for you. Small screen and wording faults you find: one task file each, branch `agy/T-###-slug`, one pull request into `dev`.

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
