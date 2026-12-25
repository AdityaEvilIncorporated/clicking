# Tools for scoring the scribe (T-125)

Made-up recordings only. What they do, and the exact commands: `../reports/T-125-next.md`.

- `_score.ts`, `_cache.mjs`, `_way.mjs`: copy them to `evals/bakeoff/` to run, and remove them there before a commit.
- `sheet40.py`, `notes_score.py`: the answer sheet for the short notes of the first 40 recordings, and the scorer. `sum.py` counts the medicines, `show.py` and `diag.py` show misses.
- `way.sh`, `all.sh`: how the runs were started in Claude's cloud. The paths `/tmp/w`, `/home/user/clicking` and `/mnt/project-files`, and the key `placeholder`, exist only there. On the Mac use your own folders, and the owner's own free Google key, which the owner puts in the environment.
- `prompt-new-20-recordings.md`: the prompt with which the owner makes consult41 to consult60.
- The recordings and saved answers are not in the repository. The owner has the zip files.
