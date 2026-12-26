# Offline use: yours to build, from HQ, 26 December 2026

The owner, 26 December: "option b" (all four steps, with approving and printing offline), each clinic with its own medicine list offline and the big list online, and "just the plan so that anti gravity can build it". Claude writes no code for this.

**When:** after the paused upgrade is finished and you hold the lease. Not before.

**Read:** `docs/OFFLINE.md`, then one task at a time: `tasks/T-170.md`, `T-171.md`, `T-172.md`, `T-173.md`.

**How:**
1. Add the four tasks to `BOARD.md` in that order, and the owner's choice to `DECISIONS.md` under the next free number.
2. Branch `agy/T-17x-slug` from the newest `dev`, one task per pull request. T-173 begins with a small one that only moves code.
3. Take the next free migration number when you write it; none is reserved.
4. All four touch access, the database, payments or prescriptions. Under the handover of 25 December you build and test them and **leave the pull request open for Claude to review**. Go on with other work, or build the next task on top of the open branch and say so in the pull request.
5. If the code no longer matches a "Today" section, follow the code and the rules in `docs/OFFLINE.md`, and note it in your report. If a rule itself can't be kept, stop and write to `msgs/to-claude/`.

6. Since T-175 every doctor has their own letterhead (`clinic.letterhead` in the consult workspace is the reader's, `prescription.letterhead` the approver's) and may have their own fee (`doctors[].fee_inr` in the front desk state). What works offline must use those, not one per clinic.

**Not for real clinics yet.** Keep it to made-up patients on the test site. Before any clinic switches it on, the privacy policy and the clinic agreement must say that patient data is kept on clinic computers (`docs/OFFLINE.md`, rule 8). The owner decides that.
