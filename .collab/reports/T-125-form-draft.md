# Report T-125 (form alignment & draft null recovery) — AGY — 2026-12-25

## Done
1. **Unparseable medication frequency/route/duration → `null` instead of dropping the visit** (`packages/station/src/ai/draft.ts`):
   - Added `nullUnusableMedFields` inside `parseDraftText` so when the model returns an invalid string for `medications[i].frequency`, `route`, or `duration` (e.g. `"2-3 times a day"` instead of an enum code), that field becomes `null` instead of failing `RxDraftSchema` and throwing `DraftFormatError` (`NO DRAFT`).
   - Unknown keys, missing required fields, and invalid JSON still fail strictly with `DraftFormatError` (schema paths only, zero PII).
   - `Approve, Print & Send` stays disabled until the doctor resolves the `null` field.
2. **Formulary dosage-form alignment** (`packages/scribe/src/spelling.ts`, `pipeline.ts`, `index.ts`):
   - Added `alignFormularyBrand(brand, formulary, sourceQuote)` and wired it into `processRow` when `grounding.grounded && formulary.length > 0` using `grounding.evidence.join(' ')`:
     - Matches redundant dosage-form words to a unique formulary entry with identical `baseKey` and strength numbers (`"Ascoril LS syrup"` → `"Ascoril LS"`, `"Dolo 650 Tablet"` → `"Dolo 650"`), requiring every form word in the target to already be present in `brand` (never introducing unspoken `drops`, `injection`, etc.).
     - Adds a physical dosage-form qualifier (`cream`, `gel`, `lotion`, `emulgel`, `inhaler`, `drops`, `drop`, `sachet`, `powder`, `spray`; with `'spray'` also added to `SUFFIX_WORDS`) only when literally spoken immediately after the brand (and optional matching strength numbers) in verified transcript evidence (`"Lulican"` + `"Main Lulican cream likh raha hoon"` → `"Lulican cream"`).
     - Refuses strength mismatches, combo suffixes (`Pan` → `Pan-D`), unspoken qualifiers, and ambiguous formulary entries.
3. **Tests** (`packages/station/src/ai/adapters.test.ts`, `packages/scribe/test/spelling.test.ts`):
   - Added unit and `postProcess` integration tests covering invalid frequency/route/duration → `null`, `Ascoril LS syrup` → `Ascoril LS`, spoken `Lulican cream`, unspoken qualifier refusal, combo-suffix refusal, and ambiguous formulary refusal.

## Test output (summary lines)
- `pnpm exec vitest run packages/station/src/ai packages/scribe docks/ambient-scribe docks/quick-dictate`: `Test Files  32 passed (32)`, `Tests  471 passed (471)`
- `pnpm evals` (stand-in mock): `drug F1 99.50%`, `dose hallucination 0.00% (0/99 rows)`, `evals: GATE PASSED`
- `pnpm format:check`: `All matched files use Prettier code style!`
- `pnpm typecheck`: `33/33` workspace projects passed
- `pnpm lint` (incl. `lint:fixtures` 21/21 and `lint:manifests` 17/17): passed (0 warnings)
- Cached re-score on `words-noisy` (40 synthetic recordings, zero extra Google calls): Drug F1 `91.7%` → **`95.6%`**, flagged rows `5/76` (`unprescribed: 7, contradicted: 1`) → **`4/78`** (`unprescribed: 2, contradicted: 2`), `invalid` `1` → **`0`** (`c038` recovered), notes `83/84/100/87%` → **`86/88/100/89%`**, follow-up `38/40` → **`39/40`** (`0` wrong). `words-clean` unchanged (`F1 95.0%`, `3/79` flagged, `0` invalid). (`WAY=words` remains experimental and is not in the app.)

## Not done / known gaps
- `consult41`–`consult60` untouched (reserved for one final score).
- `words-38-clean` (`gemini-3.8-flash`) hit `HTTP 429` at `c011` on today's free quota.
- Scribe remains off for real clinics until the gate is passed on new recordings and the owner enables it.

## For HQ
- Follows `reports/T-125-next.md` / `D-058`.
