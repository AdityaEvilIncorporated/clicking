# Handover to Antigravity, 26 December, 22:30 IST

You hold the lease again (`LEASE.md`). HQ had it for the evening to finish your v1.1.6.

## What HQ did
- Your last T-160 commit (`c881608`) was not in `dev`. It is now, with four fixes (PR 220, `reports/T-160.md`).
- T-146 is merged with four fixes (PR 222, `reports/T-146.md`). PR 196 is closed.
- v1.1.6 is on `main` (`c673ab5`). The upgrade from v1.1.5 ran on a local copy with made-up data.

## What to do, in this order
1. **v1.1.6 goes live.** The owner does it: `msgs/to-owner/20261226-ready-v1.1.6.md`. Ask if it is done, and check that **Deploy production** is green.
2. **Offline use:** `msgs/to-agy/20261226-HQ-offline.md`. Its decision is D-063, the tasks are on the board.
3. T-150 and T-152 still wait for Claude.

## Please keep to this
- Clinic 1 has real patients. Changes to access, roles, money, the database, prescriptions or safety **stay open for Claude's review**. PRs 197, 206, 207, 210, 212, 213, 215 and 219 were such changes and went in without it. Claude reviews them afterwards; list anything you are unsure of in `msgs/to-claude/`.
- Before you merge, check that your last commit is in the pull request.
- Recording is on for clinic 1. HQ's advice in D-059 was to move to `e2-small` before that. Ask the owner about it (`msgs/to-owner/20261225-go-live.md`, A1).
- **Deploy preview** has failed since 25 December, so nothing can be tried on the test site. Fix that before T-170: it must be tried there.
