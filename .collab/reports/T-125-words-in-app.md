# Report T-125: Words-first audio extraction & deterministic scribe fixes — AGY — 2026-12-25

## Done
Implemented Phase A (3 deterministic post-processing & parsing fixes) and Phase B (words-first + notes rules wired directly into the app's audio extraction path):

1. **Coerce malformed `frequency`/`route`/`duration` to `null` (`packages/station/src/ai/draft.ts`)**: prevents free-text values like `"2-3 times a day"` from crashing the entire consultation draft (`DraftFormatError`). Unrecognized values become `null` and keep **Approve** safely blocked until the doctor fills them. Extra keys and invalid JSON still fail strictly.
2. **Hindi Devanagari max-cap / SOS cues (`packages/scribe/src/devanagari.ts`)**: added `zyada`, `se`, `tak`, `mein`, `kam`, `sakte`, `bhi`, `goli` so Devanagari quotes like `"दिन में ज्यादा से ज्यादा तीन बार"` strip `TDS` just like Roman Hinglish.
3. **Canonical brand & spoken-form promotion (`packages/scribe/src/pipeline.ts`)**:
   - Promotes bare brands to a unique form-suffixed master candidate only when the form word (`cream`, `lotion`, `gel`, `syrup`, etc.) was spoken contiguously in the quote.
   - Canonicalizes `GREEN` matched brands to the drug master spelling (e.g. `Ascoril LS syrup` → `Ascoril LS`).
   - Runs `correctBrandSpelling` after `heardName` recovers spoken misspellings when a doctor formulary is provided (while keeping `GREEN` downgraded to `AMBER` for confirmation).
4. **Words-first + notes rules in the app (`packages/station/src/ai/prompt.ts`, `draft.ts`, `adapters/gemini-common.ts`)**:
   - `AUDIO_EXTRACT_PROMPT` now asks for `conversation` first (strictly Roman A-Z, `D:` / `P:` turns), followed by clearer note rules (`chief_complaints`, `diagnosis`, `investigations`, `advice`), single-row repeat-dose rule, formulary-matching brand rule, and all-medicines-in-`medications` rule.
   - `audioJsonSchema` puts `conversation` first in `properties` and `required` (and keeps `source_quote` first in `medications.items.properties`).
   - `parseDraftText` strips `conversation` **only** when called from `extractFromAudio` (`stripConversation: true`) — immediately discarded in memory, never stored, never returned, never logged. `extract(transcript)` still rejects an unexpected `conversation` key.

## Offline cached re-score (40 clips each, `gemini-3.5-flash-lite`, `calls.log` delta = 0)
### Phase A (`words-*`, before prompt wired into app)
| Metric | `words-noisy` (before) | `words-noisy-v2` (after) | `words-clean-v2` |
|---|---|---|---|
| Medicines F1 | 91.7% | **95.6%** (+3.9%) | **95.0%** |
| Flagged rows | 5 / 76 | **3 / 78** | **3 / 79** |
| Invalid drafts | 1 (`c038`) | **0** | **0** |
| Complaints | 83% | **86%** | 84% |
| Diagnosis | 84% | **88%** | 88% |
| Tests ordered | 100% | **100%** | 100% |
| Advice | 87% | **89%** | 90% |
| Follow-up (right/empty/wrong) | 38 / 2 / 0 | **39 / 1 / 0** | 38 / 1 / 1 |
| Other letters | 0 | **0** | 1 |

### Phase B + PR #200 reconciliation + `tak` cap & unmatched `heardName` (`app-*`)
| Metric | `app-clean` (live) | **`app-clean-v2` (cached)** | `app-noisy` (live) | **`app-noisy-v2` (cached)** |
|---|---|---|---|---|
| Medicines F1 | 98.1% | **98.1%** (tp 79, fp 1, fn 2) | 96.9% | **96.9%** (tp 78, fp 2, fn 3) |
| Flagged rows | 2 / 80 | **1 / 80** (`c017` fixed!) | 4 / 80 | **3 / 80** (`c017` fixed!) |
| Invalid drafts | 0 | **0** | 0 | **0** |
| Complaints | 85% | **85%** | 90% | **90%** |
| Diagnosis | 75% | **75%** | 81% | **81%** |
| Tests ordered | 82% | **82%** | 82% | **82%** |
| Advice | 88% | **88%** | 92% | **92%** |
| Follow-up (right/empty/wrong) | 39 / 0 / 1 | **39 / 0 / 1** | 38 / 1 / 1 | **38 / 1 / 1** |
| Other letters | 0 | **0** | 0 | **0** |

## Local verification summary
- `vitest run packages/scribe/test/ packages/station/src/ai/`: **14 passed (14), 286 passed (286)**
- `vitest run evals/bakeoff/__tests__/import-owner-set.test.ts`: see run below
- `pnpm evals`: **99.50% F1, 0.00% dose hallucination, GATE PASSED**
- `pnpm typecheck`: **33/33 workspace projects passed**
- `pnpm lint` (incl. `lint:fixtures` 21/21, `lint:manifests` 17/17): **passed (0 warnings)**
- `prettier --check` on touched files: passed

## Additional hardening merged in this PR
- Reconciled cleanly with PR #200 (`alignFormularyBrand` + `nullUnusableMedFields`).
- Extended `AT_MOST` in `packages/scribe/src/support.ts` to catch Hindi/English upper-bound `"tak"` / `"up to"` caps (`c017` Meftal Spas fixed in both clean & noisy!).
- Added `heardName` fallback for unmatched grounded brands (plus unique verbatim formulary replacement when `name.words === null`).
- Added `normalizeRouteString` in `evals/bakeoff/import-owner-set.ts` so owner route labels (`ear drops`, `eye drops`, `nasal spray`, `inhaler`) map cleanly to `RouteSchema`.

## Remaining before enabling scribe for Clinic 1
1. Run the new built-in app code (`run.sh one`) on `clean` and `noisy` (and `NOFORM=1`).
2. Score the sealed holdout `consult41`–`consult60` **once** with the final version (never tune on it).
3. Gate stays strict: ≥ 92% drug F1 and 0% hallucinated doses on the real report, recorded via `record-eval.sh`, plus paid Google AI configured and clinic consent active.
4. Scribe stays **off** for real patients until those pass.
