# Tools for scoring the scribe (T-125)

Made-up recordings only. Scores, setup, exact commands and traps: `../reports/T-125-next.md`.

- `run.sh`: one run and its scores. It copies `_score.ts`, `_cache.mjs` and `_way.mjs` to `evals/bakeoff/` and removes them at the end.
- `_way.mjs`: the experiment that changes the question (`notes`, `words`, `two`). No app code uses it.
- `sheet40.py`, `notes_score.py`: the answer sheet for the notes of the first 40 recordings, and the scorer. The answers for the medicines are in the owner's zip, in `ground_truth/`.
- `sum.py` counts the medicines, `diag.py` shows each wrong medicine line, `show.py` puts script, sheet and notes side by side.
- `prompt-new-20-recordings.md`: the prompt with which the owner makes consult41 to consult60.
- The recordings, the saved answers and the key are never in the repository.
