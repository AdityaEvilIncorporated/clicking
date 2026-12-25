# T-125: raising the scribe's accuracy, where it stands

The owner (2026-12-25) wants the medicines and the short notes more accurate, and allows writing the words down first and then processing them. The gate and the safety rules stay as they are. Made-up recordings only.

## Scores today (`gemini-3.5-flash-lite`, one step from sound, saved medicines sent to Google)
Notes, on the owner's 40, with the fix in this pull request. The answer sheet was written from the scripts; a note counts when it matches a word pattern, so read these as good estimates.

| Note | Clean: found | Clean: written but not on the sheet | Noisy: found | Noisy: not on the sheet |
|---|---|---|---|---|
| Complaints | 72 of 98 (73%) | 2 of 43 | 70 of 98 (71%) | 1 of 44 |
| Diagnosis named by the doctor | 20 of 32 (62%) | 0 of 20 | 18 of 32 (56%) | 0 of 18 |
| Tests ordered | 11 of 11 | 3 of 11 | 9 of 11 | 6 of 17 |
| Advice | 130 of 173 (75%) | 5 of 69 | 137 of 173 (79%) | 1 of 91 |
| Follow-up days | 38 of 40, 0 wrong | | 38 of 40, 0 wrong | |

Medicines: `T-125-score.md`. So the notes are rarely wrong but leave out about a quarter, mostly "come back at once if", "stop this", and the diagnosis.

## Ways to compare
1. **One step** (now): sound in, prescription and notes out.
2. **Words first, one answer:** the same single question, but the answer starts with the whole conversation, then the details. Costs only more output.
3. **Words first, two questions:** a transcript, then a second question that gets the transcript and the sound. An older text-only version scored 79.5% on medicines on 24 December, against 89.7% for one step, before today's checks existed.
4. A stronger model (`gemini-3.6-flash` or `gemini-3.8-flash`) with the best of these.

No result for 2, 3 or 4 yet. **First step: build way 2 as an experiment, run the 40 clean, compare both scores with the tables.** Keep it only if medicines do not get worse and wrong lines do not go up. Then run noisy, then the new 20.

## Rules for the comparison
- **Never tune on consult41 to 60.** The owner is making them (`/mnt/project-files/scribe-test/prompt-new-20-recordings.md`). Score them once, with the final version. `evals/bakeoff/import-owner-set.ts` still drops their `notes` fields.
- Free limit: 500 questions a day for each model, from 13:30 IST. A run of 40 is 40 questions. Answers are saved, so scoring code changes is free.
- Prices, read 2026-12-25 from a stored copy of Google's page of 27 October, per million tokens in and out: 3.5-flash-lite $0.30 and $2.50; 3.6-flash and 3.8-flash $0.75 and $3.75, doubling on 1 January 2027. Check them again before choosing.

## How to run (in `/mnt/project-files/scribe-test/tools/`)
Copy `_score.ts` and `_cache.mjs` to `evals/bakeoff/`, and remove them before a commit. Import the zip with `import-owner-set.ts` first. Then:

```bash
CACHE=/mnt/project-files/scribe-compare/onestep-cache GEMINI_DEV_SYNTHETIC_API_KEY=placeholder \
NODE_USE_ENV_PROXY=1 AI_MODE=dev_synthetic VERTEX_MODEL_ID=gemini-3.5-flash-lite \
CLIPS=<folder of imported clips> OUT=/tmp/run.jsonl \
pnpm --filter @clinic-os/evals exec tsx --import $PWD/evals/bakeoff/_cache.mjs bakeoff/_score.ts
python3 sum.py /tmp/run.jsonl                         # medicines
python3 notes_score.py /tmp/run.jsonl <clips> v      # notes, with every miss
```

`placeholder` works only in a Claude cloud session, where the network adds the key. On a Mac the owner's own key must be in the environment, never in a file. `REAL=1` uses the real medicine list and needs the local patient database with it loaded.
