# T-125: raising the scribe's accuracy, handover

The owner (2026-12-25) wants the medicines and the short notes more accurate, and allows writing the words down first and then processing them. Antigravity takes this over on the owner's Mac. The gate and the safety rules stay as they are, made-up recordings only, and the scribe stays off for real patients.

## Where it stands
All on the owner's first 40 recordings, `gemini-3.5-flash-lite`, free tier, the doctor's saved medicines sent along (the best case), small medicine list. A note counts when it matches a word pattern in the answer sheet, so read the note scores as good estimates.

| 40 clean recordings, same ones for both | One step (now) | Words first, one answer |
|---|---|---|
| Medicines found (F1) | 96.8% | 96.9% |
| **Medicine lines with a wrong value** | **1 of 76** | **3 of 78** |
| Complaints found | 72 of 98 (73%) | 89 of 98 (91%) |
| Diagnosis found | 20 of 32 (62%) | 26 of 32 (81%) |
| Tests ordered found | 11 of 11 | 11 of 11 |
| Advice found | 130 of 173 (75%) | 156 of 173 (90%) |
| Follow-up days right | 38 of 40, 0 wrong | 38 of 40, 1 not as on the sheet |
| Written but not on the sheet: complaints, diagnosis, tests, advice | 2, 0, 3, 5 | 10, 2, 2, 14 |
| Cost of a visit, today's model | about ₹0.29 | about ₹0.43 |

- **One step (now)** is what the app does, with PR #185. Its notes are rarely wrong but leave out about a quarter: "come back at once if", "stop this", and the diagnosis.
- **Words first** asks the same single question, but the answer starts with the whole conversation, and the rules for the notes are clearer (`_way.mjs`, `WAY=words`). It is **an experiment, not in the app**.
- **Words first is clearly better for the notes, and not good enough to put in the app yet**, because it has more wrong medicine lines, and the gate asks for none:
  - consult17: Meftal Spas "ek goli jab dard zyada ho" became three times a day instead of when needed.
  - consult34: Zentel was spelled "Zental 400", so it counts as another medicine with a dose and days.
  - consult38: ORS got the dose "1 packet in 1 litre" where the sheet says 2 to 3 litres a day. One step has the same line; it is its only wrong one.
  - Left out: ORS in consult07, Calamine in consult09 (it went to advice), Karvol Plus in consult31.
- Most of its "not on the sheet" notes are real words of the visit that the sheet lists elsewhere or spells differently ("pet phula phula" for bloating). Read these three yourself: consult28 "Muscle spasm" and consult19 "post-nasal drip" as diagnoses (the doctor says both words, as a reason), and consult36, where the doctor says "char-paanch din" and the sheet has 4.
- The words-first question was improved once, after I had seen its misses on consult01 to 20 (first version on those 20: medicines 92.5%, 2 of 39 wrong). So its score is a little too good.
- I don't know yet how much comes from writing the words and how much from the clearer note rules: `WAY=notes` has not been run.
- Noisy recordings with words first, two questions, and a stronger model: **not measured**.

Every older number, with the cause of each wrong medicine line: `T-125-score.md`. What the notes got wrong: `T-125-notes.md`.

## Cost
Average tokens in the saved answers, list price, ₹93 a dollar, before tax. These visits last about 1.5 minutes.

| | Tokens in | Tokens out | 3.5-flash-lite | 3.6 or 3.8-flash until 31 December | the same from 1 January |
|---|---|---|---|---|---|
| One step | 4,584 | 681 | ₹0.29 | ₹0.56 | ₹1.11 |
| Words first | 4,095 | 1,365 | ₹0.43 | ₹0.76 | ₹1.52 |

The two columns for the larger models use the token counts of 3.5-flash-lite, so with their thinking tokens they are too low. The answer grows with the visit when the words are written down: measure it on a real length.

Sound is about 25 tokens a second in these runs, so a longer visit costs more. Prices are in `packages/station/src/ai/pricing.ts`; check Google's page before you choose. Two test answers of 3.6-flash also used 3,000 to 5,000 thinking tokens each.

## Next steps, in this order
1. Run `notes` on the 40 clean (about 40 questions). If it finds as many notes as `words` with 1 wrong medicine line or none, take it: it is simpler and cheaper.
2. If `words` is still better, let it write only the notes, and keep today's question for the medicines: two questions at about ₹0.72 a visit together. That is the safest way to gain the notes without touching the medicines.
3. Correct spelling after the answer, in code and not in the question: "Zental 400" against the names the doctor saved. Use `packages/scribe/src/common-brands.ts` and the matcher, and never let a likeness join two different medicines.
4. Run the winner on the 40 noisy, and once with `NOFORM=1` (a new doctor with nothing saved).
5. Only then try `MODEL=gemini-3.6-flash` or `gemini-3.8-flash` with it, or way `two`.
6. Build it in the app: the question is in `packages/station/src/ai/prompt.ts`, the answer's shape in `packages/station/src/ai/adapters/gemini-common.ts`, and the checks on the answer in `packages/scribe/src/pipeline.ts`. The written conversation is patient data: do not store it longer than the words are stored today, and never log it.
7. Score consult41 to 60 **once**, with that final version, and report the numbers as they are.

Keep a change only when the medicines are not worse and the wrong lines do not go up. Whether the gate should also ask for a notes score is the owner's decision (proposal in `T-125-notes.md`).

## Set up on the Mac (once)
1. The zip with the first 40, `ClinicOS_synthetic_clean_consult01_to_consult40.zip`, is the owner's. **The answers for the medicines, advice and follow-up are inside it, in `ground_truth/`.** The answers for the notes are in `.collab/scribe-tools/sheet40.py`; I wrote them from the scripts. Unzip it outside the repo and never commit it.
2. Import, from the repo root. The output folders must be outside the repo:

```bash
pnpm --filter @clinic-os/evals exec tsx bakeoff/import-owner-set.ts \
  --manifest ~/soma-scribe/set40/manifest_consult01_to_consult40.json --out ~/soma-scribe/clean \
  --with-noisy --noisy-dir ~/soma-scribe/noisy-sound --noisy-out ~/soma-scribe/noisy
```

The import makes the noisy sound itself. That needs an Opus encoder (ffmpeg) on the Mac; `--allow-wav-fallback` works without one.

3. **The key.** The owner creates a new key without a payment method in Google AI Studio and types it in the terminal of the run. It shows nothing and lands in no file or history:

```bash
read -rs GEMINI_DEV_SYNTHETIC_API_KEY && export GEMINI_DEV_SYNTHETIC_API_KEY
```

Never paste it in chat, a file, a commit or a log. `placeholder` worked only in Claude's cloud, where the network adds the key.

## Run
```bash
bash .collab/scribe-tools/run.sh one   ~/soma-scribe/clean one-clean      # what the app does
bash .collab/scribe-tools/run.sh words ~/soma-scribe/clean words-clean    # words first
bash .collab/scribe-tools/run.sh words ~/soma-scribe/clean try c001,c002  # two recordings only
python3 .collab/scribe-tools/diag.py ~/soma-scribe/runs/words-clean.jsonl                                  # each wrong medicine line
python3 .collab/scribe-tools/notes_score.py ~/soma-scribe/runs/words-clean.jsonl ~/soma-scribe/clean v     # each missed or extra note
```

`MODEL=gemini-3.8-flash` in front tries another model. Way `two` is written but was never run. The script copies three files to `evals/bakeoff/` and removes them at the end; if it is killed, remove `_score.ts`, `_cache.mjs` and `_way.mjs` there before a commit.

## Traps
- **Never tune on consult41 to 60.** Not one prompt word or rule may come from them. Score them once, with the final version. The importer still drops their `notes` fields, and `sheet40.py` needs the same kind of lines for them; write those from the answer sheets before the scribe has run on them.
- My fixes were written after seeing the first 40, so every score on them is too good.
- Free limit: 500 questions a day for each model, new at about 13:30 IST. A run of 40 is 40 questions. Answers are saved, so changing the checks and scoring again is free; changing one word of the question is not. The saved answers from Claude's cloud are not on the Mac, so the first run there asks again, and its score can differ by a few lines.
- Google often says it is busy (503) in the afternoon. The script waits and tries again; a run can take 30 minutes.
- A score "with the real list" means nothing unless the list is read: `drugs_master` returns nothing, without an error, when `app.user_id` is not set. `_score.ts` with `REAL=1` stops in that case. It needs the local patient database with the real list loaded; that list is licensed and never committed.
- `NOFORM=1` is a new doctor with no saved medicines. It is much worse on medicines (72.8% clean), so check it too.
- A quote that is really in the recording does not prove the note: "TSH 9.4" stood under "Hypothyroidism". Keep the checks in `packages/scribe/src/notes.ts`.
- Compare illness names by sound, never by likeness: "hyperthyroidism" is 50% alike to "hypothyroidism".
- Never lower the gate or loosen a check to get a better score. Report the numbers as they are.
- `apps/api/src/scribe/google.db.test.ts` compares the whole question word for word, so a new prompt changes that test. Do not weaken it.
- After any change: the scribe unit tests, `pnpm evals` and the live test run in CI; `pnpm evals` uses a stand-in and says nothing about Google.
