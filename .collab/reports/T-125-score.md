# Report T-125, scores: CC, 2026-12-25

**In short:** The gate is **not passed**, so the scribe stays off for real patients. For a doctor who has their medicines saved, it reads 95.5% of medicines right on clean recordings and 88.9% on noisy ones. For a new doctor with nothing saved it is much worse (72.8% clean). No value was invented in the final runs, but some lines are still wrong, and the gate allows none.

## Measured on
- Model `gemini-3.5-flash-lite`, Google AI Studio free tier, one step from sound, 2026-12-25 from 13:30 IST.
- The owner's 40 made-up consultations, clean and noisy. No real audio.
- The code of this pull request on dev `3f8a081`. Google's answers were saved, so code changes were scored again on the same answers. One answer per recording: another run can differ by a few lines.
- **The fixes were written after seeing these recordings, so the scores are optimistic.** New recordings are needed for a fair one.

| Doctor | Medicine list | Recordings | Drug F1 | Wrong lines |
|---|---|---|---|---|
| Own medicines saved | real, 94,189 brands | clean | **95.5%** | 2 of 76 |
| Own medicines saved | real | noisy | **88.9%** | 6 of 81 |
| Own medicines saved | small sample | clean | 96.8% | 1 of 76 |
| Own medicines saved | small sample | noisy | 90.1% | 6 of 81 |
| New, nothing saved, before this PR's name list | real | clean | 62.9% | 22 of 78 |
| New, nothing saved, with the name list | real | clean | 72.8% | 19 of 81 |
| New, nothing saved, with the name list | real | noisy | 82.8% | 9 of 76 |
| New, and the test's own medicines taken out of the name list | real | clean | 61.5% | 26 of 75 |

**The live app used to send only a doctor's 50 most used medicines, fewer than this test sends.** It now sends up to 300, so saving a clinic's usual medicines really helps. A list that long has not been scored.

"Own medicines saved" means Google was sent the names of the test formulary, which holds every medicine in the test. That is the best case. "Wrong lines" are what the gate calls made-up rows: any line with a dose, timing or days that the answer sheet does not have for that medicine, so a wrong name counts too.

**A correction:** I first told HQ's thread and the checklist that the real list "holds up" (95.5% and 90.1%). Those runs read an empty list, because `drugs_master` answers only a signed-in user and the scoring script was not one. The table is the repeat, with a check that stops the script when the list can't be read. The repeat found a real fault, fixed here.

## What the last row means
The list of common names helps only for medicines that are on it. With the 52 names from the test taken out, a new doctor gets no gain at all. I wrote the list from memory and checked that it covers the test, so 72.8% is flattering too.

## Every wrong line, real list, doctor with saved medicines
| Recording | Wrong | Cause |
|---|---|---|
| clean c037 | Foracort 200 became Foracort | Google's quote left the name and strength out, so the strength was removed |
| clean c038 | ORS "1 packet in 1 liter" | the sheet wants "2 to 3 liters per day"; both were said |
| noisy c006, c019 | Montair LC became Montek LC (Kid) | name misheard |
| noisy c022 | Ascoril LS became Sporlac LS | name misheard |
| noisy c038 | ORS became Electral | name misheard |
| noisy c032, c037 | Telma H, Asthalin added | the patient's running medicine, taken as an order |

Names wrong, no wrong values: noisy c012 (Dolo 650 came out "doro 650"), c004 Ecosprin 75 and c026 Atorva 10 (running medicines). Left out by Google: clean c007 and c014 ORS, c020 and c036 Volini gel, c036 Crocin; noisy c007 ORS, c012 Volini gel, c016 Pan-D, c031 Karvol Plus.

**With the real list the doctor must pick the product on more than half of the lines** (41 of 76 clean): the list has several strengths or forms of one name, or lacks it (Volini gel, Citralka, Becosules, Isabgol, Limcee). That is safe, but slower than the demo with the sample list.

## Changed
- Times, days and names are read more strictly: spoken Hindi spellings, "at most three times", "once a week", 1-0-1 must fit the times said, a medicine the patient already takes is not an order.
- A quote without a name no longer turns "sachet" or "ek" into the medicine. A strength said with the name is kept.
- The word "null" as a dose now counts as empty and blocks Approve. The model wrote it once.
- A doctor with fewer than 40 saved medicines: 540 common brand names go to Google, for spelling only. Names only, no doses. The quote stays as heard, so the checks still compare the two.
- The consult screen says which medicines were mentioned but not added.

The gate, the India guard, consent and the 5-minute deletion are unchanged.

## Checks
| Command | Result |
|---|---|
| `pnpm test` | 2,553 passed; scribe and both voice docks again after the review fix ("Sat Isabgol" is not a spoken 7): 294 passed, scores unchanged |
| `pnpm test:db` | 1,338 passed before the last fixes; scribe and both voice docks again after them: 63 passed |
| `pnpm e2e` (web) | 159 passed, 10 skipped before the last fixes; consult and scribe again after them: 43 passed |
| `pnpm evals` | passes, on the stand-in only: this says nothing about Google |
| `typecheck`, `lint`, `format:check` | pass |

Not run: the live recorder test (`E2E_SCRIBE_LIVE=1`) with these changes; CI runs it.

## For HQ
- STATUS: scribe gate not passed. Real list, doctor with saved medicines: 95.5% clean (2 of 76 lines wrong), 88.9% noisy (6 of 81). New doctor: 72.8% clean.
- LESSONS: a search in `drugs_master` without `app.user_id` returns nothing and no error, even for a superuser. A script that scores against it must first look up a medicine that is there.
- Next, in this order: (1) save each doctor's usual 100 to 200 medicines before the scribe is tried (`doctor_formulary`; today one at a time in Formulary, there is no file upload for it), because that is worth more than any code change here; the shared list alone does not reach Google; (2) let the pharmacist or doctor extend `packages/scribe/src/common-brands.ts`; (3) score on new recordings nobody has tuned on; (4) try a stronger model on the noisy set.
- Raw results and scripts: `/mnt/project-files/scribe-compare/` (`f-*.jsonl`, `_score.ts`, `_cache.mjs`).
