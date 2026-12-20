# evals/: scribe eval harness (T-007)

Gate for every scribe change (AGENTS A3): **0% hallucinated doses** and **drug F1 ≥ 92%**.
All 50 cases are synthetic (D-004). Written in TypeScript (D-005 allows Python; TS lets gold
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
| `src/adapters/` | `ModelAdapter` interface, raw `mock` (gate self-test), `pipeline` (mock / vertex / azure_bedrock through the scribe pipeline) |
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
