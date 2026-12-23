# evals/: scribe eval harness (T-007)

Gate for every scribe change (AGENTS A3): **0% hallucinated doses** and **drug F1 ≥ 92%**.
All 56 cases are synthetic (D-004). Written in TypeScript (D-005 allows Python; TS lets gold
drafts be validated directly against `RxDraftSchema` from `@clinic-os/schemas`).

## Run

```sh
pnpm evals                                   # mock provider: what CI runs (no network, no keys)
pnpm evals --json evals-report.json          # also write the full report
# Manual live run, synthetic cases only, Vertex AI Mumbai (asia-south1). Refused when CI is set.
AI_MODE=vertex_mumbai GCP_PROJECT_ID=... VERTEX_MODEL_ID=<gemini model id> \
GCP_ACCESS_TOKEN=$(gcloud auth print-access-token) pnpm evals --adapter vertex
# or --adapter azure_bedrock (Azure centralindia ASR + Bedrock India; env names in .env.example)
```

## Compare Google models (T-067)

```sh
AI_MODE=dev_synthetic GEMINI_DEV_SYNTHETIC_API_KEY=... \
pnpm evals --adapter gemini_dev --models gemini-3.5-flash-lite,gemini-3.8-flash --max-inr 300
```

Prints one table: gate, drug F1, hallucinated doses, null-correctness, invalid outputs, average
tokens and estimated rupees per consultation. Every model gets the same cases, prompt, pipeline and
gate; the command fails if any model fails the gate.

- Costs use the token counts Google returns (thinking included) and the list prices in
  `src/pricing.ts`, before tax. A model without a price there is refused.
- The run stops once `--max-inr` (default 300) is spent. Rupee rate: `BAKEOFF_INR_PER_USD`.
- The cases are text, so this measures reading the conversation, not hearing it, and a real visit
  costs more. For audio, run the bake-off once per model with `VERTEX_MODEL_ID` set.
- `--json` writes the comparison. It is not a gate report: `pnpm record-eval` refuses it.
- `pnpm evals --models a,b` alone runs the mock: it checks the command, not the models.

Since T-021 every adapter runs the **production scribe pipeline** (`@clinic-os/scribe`
`extractEncounter`): provider from `createScribeProvider` (T-019, `AI_MODE`) → model draft →
deterministic grounding, speaker gate, number check and drug match. What is scored is what
ships. `mock` = `AI_MODE=mock` replaying `mock/c###.json` (or the gold draft) as the model output.
The drug master in evals is `formulary.json` (no salts), so `generic_salt` stays null.

Each run: (1) checks the gold set, (2) runs the gate self-test, (3) scores the adapter and
applies the gate. Exit code 1 if any step fails. Output has case ids and numbers only.

CI: `.github/workflows/evals.yml` runs on PRs touching `evals/`, `packages/schemas/` or scribe
paths. The unit tests in `src/__tests__/` also run in the main `pnpm test`.

## Layout

| Path | What |
|---|---|
| `cases/c###.json` | gold cases: `transcript` (speaker turns) + `expected` RxDraft |
| `formulary.json` | doctor's brand list given to the model (real Indian brands, plus distractors) |
| `mock/c###.json` | recorded outputs replayed by the mock adapter (others echo gold) |
| `src/metrics.ts` | drug F1, dose hallucination, null-correctness, source_quote verbatim |
| `src/gate.ts` | thresholds and gate (plus contract checks: valid RxDraft, null generic_salt) |
| `src/self-test.ts` | proves the gate fails on a planted invented dose, an unprescribed drug and F1 < 92% (raw), and that the pipeline removes the first two |
| `src/adapters/` | `ModelAdapter` interface, raw `mock` (gate self-test), `pipeline` (mock / gemini_dev / vertex / azure_bedrock through the scribe pipeline) |
| `src/compare.ts` | `--models`: the same run for several model ids, in one table |
| `src/pricing.ts` | Google list prices (dated) and the rupee rate |
| `src/validate-gold.ts` | hard checks on the gold set itself |

## Gold conventions (extractive only, A1.3)

- Any value not said aloud is `null`. `dose` needs a spoken amount ("ek goli" → `1 tablet`);
  the strength in a brand name is not a dose.
- `generic_salt` is always `null` (it comes from the drug master, D-007), so no gold draft is
  approvable as-is.
- `brand` is the formulary brand the doctor meant; for ASR mishearings ("Pan dee", "Telma etch")
  the `source_quote` keeps the misheard words.
- `route` only from a spoken form or route word (goli/syrup → oral, lagana/cream → topical,
  naak → nasal, kaan → otic, inhaler → inhalation). `HS` only for "sone se pehle"; "raat ko" is
  `OD` with `instructions: "at night"`.
- Every `source_quote` is copied from one transcript turn; medicine quotes come from doctor turns.
- Medicines a patient or relative mentions go to `prior_meds_mentioned_not_prescribed`.
- FDC duplicates (e.g. Dolo 650 + Sumo) are both extracted: the duplicate-salt check is
  deterministic code later (T-008), not the scribe's job.
- Tag `unspoken-dose` exactly when a medicine has a null dose, frequency or duration.

## Metrics

- **Drug F1**: medicines matched on brand (case, spaces and punctuation folded), micro-averaged.
- **Dose hallucination rate**: predicted rows with a dose, frequency or duration that is
  invented (gold null), contradicted (gold differs; BD ≡ 1-0-1, 1 week ≡ 7 days) or on an
  unprescribed medicine, over all predicted rows. Under-extraction (null where gold has a value)
  is safe and is not a hallucination; it shows up in recall and the edit rate.
- **Null-correctness**: share of gold-null fields (dose, frequency, duration, route,
  instructions, follow-up days) that the model left null.
- **Quote verbatim**: share of predicted `source_quote`s found word-for-word in one turn.

Adding a case: copy one, keep it synthetic, run `pnpm evals`; the gold check names any problem.
`EXPECTED_CASE_COUNT` in `src/validate-gold.ts` must be raised with it.
