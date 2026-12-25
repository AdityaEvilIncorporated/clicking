# Report T-125 (step 3: brand spelling) — AGY — 2026-12-25

## Done
- Added `packages/scribe/src/spelling.ts` (`isSafeSpellingFix`, `correctBrandSpelling`), pure TypeScript with zero I/O and zero logging.
  - Fixes pure spelling typos (for example `Zental 400` → `Zentel 400`, `Azeetral 500` → `Azithral 500`, `Pantocyd` → `Pantocid`, `Augmenten 625` → `Augmentin 625`, `Glycomat GP2` → `Glycomet GP2`) after extraction against the doctor's `formulary` first, then `COMMON_BRANDS`.
  - Refuses any change that could join two different medicines, strengths, or variant suffixes: requires exact suffix match, compatible strength numbers (preserves heard strength when target is bare), identical consonant skeleton (length ≥ 3), head word(s) length ≥ 4, tight edit distance after Roman `ee→i` / `oo→u` / aspirated-stop folding (≤ 1 for length ≤ 5, ≤ 2 for length ≥ 6), and a single unambiguous `baseKey` winner.
  - Explicitly refuses `Montek LC`↔`Montair LC`, `Ascoril LS`↔`Sporlac LS`, `Pan 40`↔`Pan-D`, `Telma`↔`Telma H`, `Glycomet`↔`GP`↔`GP1`↔`GP2`, `Foracort 200`↔`400`, `Zerodol P`↔`SP`, `Ciplox`↔`Oflox`↔`Norflox`, `Betnovate N`↔`C`, `Doro 650`↔`Dolo 650`, and ambiguous ties.
- Wired into `packages/scribe/src/pipeline.ts` and exported from `packages/scribe/src/index.ts`.
  - `readEncounter` carries `formulary` on `EncounterReading` so `extractEncounter`, `docks/ambient-scribe`, and `docks/quick-dictate` pass it into `postProcess` automatically with zero dock edits.
  - `processRow` runs `correctBrandSpelling` only when `grounding.grounded && !exactBaseInMaster && currentBrand !== ''`. `source_quote` stays verbatim, `generic_salt` stays `null`, and the existing `heardName` check still runs right afterward so corrected spellings remain `AMBER` / doctor-confirmed (`approvable_as_is: false`).
- Added `packages/scribe/test/spelling.test.ts` (unit + `postProcess` integration tests).
- Unchanged: `gate.ts`, `support.ts`, `grounding.ts`, `notes.ts`, `packages/safety`, consent, 5-minute deletion, `evals/` gold answers, `tests/locked/`, and `consult41`–`consult60`.

## Test output (summary lines)
- `vitest run packages/scribe docks/ambient-scribe docks/quick-dictate`: `Test Files  26 passed (26)` | `Tests  375 passed (375)`
- `pnpm evals`: `drug F1 99.50%`, `dose hallucination 0.00% (0/99 rows)`, `null-correctness 100.00%`, `quote verbatim 100.00%`, `evals: GATE PASSED` (stand-in only)
- `pnpm typecheck` / `pnpm lint` / `pnpm format:check`: passed

## Not done / known gaps
- Not yet scored live against Google AI Studio on the first 40 made-up recordings (needs `GEMINI_DEV_SYNTHETIC_API_KEY` set in the owner's terminal; never pasted in chat or files).
- `consult41`–`consult60` untouched (reserved strictly for one final score).
- Scribe remains off for every clinic until the gate is passed and the owner turns it on.

## For HQ
- Follows step 3 of `.collab/reports/T-125-next.md`. Next scribe steps: run `WAY=notes` and `WAY=words` on the first 40 recordings with `GEMINI_DEV_SYNTHETIC_API_KEY`, then noisy + `NOFORM=1`, then score `consult41`–`consult60` once.
