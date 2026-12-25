# Report T-125 — AGY — 2026-12-26 (Gemini 3.8 Flash optimization & safety-filter fix)

## Summary
- Enabled Vertex AI (`aiplatform.googleapis.com`) on `soma-518619` and probed live model availability & `thinkingConfig.thinkingLevel` support (no service-account key files created).
- Set `thinkingConfig: { thinkingLevel: 'LOW' }` on JSON-schema `generateContent` calls (`packages/station/src/ai/adapters/gemini-common.ts`), eliminating uncapped thinking tokens and cutting per-visit cost **~44–46%** vs `gemini-3.6-flash` default.
- Fixed Vertex AI's spurious `promptFeedback.blockReason: 'PROHIBITED_CONTENT'` block on routine clinical audio (`c045`) by retrying once with `SCRIBE_SYSTEM_PROMPT` prepended to the user text part instead of `systemInstruction`.
- Updated `evals/src/normalize.ts` (`teaspoons?`, `effervescent`, `cup`, slash alternatives, unit-matched quantity checks) and `evals/bakeoff/safety-rules.ts` (form-word deduplication so clip brands like `Ascoril LS Syrup` aren't duplicated beside bare `Ascoril LS`).
- **Did NOT touch** `packages/scribe/src/{gate,support,grounding,notes}.ts` or `packages/safety`.

## Live Vertex AI Model Availability (`soma-518619`, 2026-12-25/26)
| Region | `gemini-3.5-flash-lite` | `gemini-3.5-flash` | `gemini-3.6-flash` | `gemini-3.8-flash` | `gemini-2.5-flash` |
|---|---|---|---|---|---|
| `asia-south1` (Mumbai) | HTTP 200 (`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`) | HTTP 200 (`MINIMAL`/`LOW`/`MEDIUM`/`HIGH`) | HTTP 404 | HTTP 404 | HTTP 404 |
| `global` | HTTP 200 | HTTP 200 | HTTP 404 | HTTP 200 (`LOW`/`MEDIUM`/`HIGH`; `MINIMAL` HTTP 400) | HTTP 404 |
| `us-central1` | HTTP 404 | HTTP 404 | HTTP 404 | HTTP 404 | HTTP 404 |

## Stage 2a Screen (`c001`–`c010` clean & noisy+NOFORM)
| Config | Region | Clean F1 / Flagged | Clean Notes (cc/dx/test/adv/fu) | Noisy+NOFORM F1 / Flagged | Latency med | Avg tokens (in/out/th) | Cost/visit (std / Dec) |
|---|---|---|---|---|---:|---|---:|
| `3.5-flash-lite MEDIUM` | `asia-south1` | 100.0% / 0/19 | 74/100/100/90 / 10/10 | 84.2% / 3/19 | 7.5s | 6168/1172/735 | ₹0.62 |
| `3.5-flash-lite HIGH` | `asia-south1` | 97.3% / 0/18 | 93/83/60/93 / 10/10 | 94.7% / 1/19 | 7.3s / 17.5s | 6168/1163/1430 | ₹0.77 / ₹1.39 noisy |
| `3.5-flash MINIMAL` | `asia-south1` | 100.0% / 3/19 inv | 93/67/100/93 / 10/10 | 100.0% / 2/19 inv | 6.1s | 6168/1258/0 | ₹1.91 / ₹2.15 noisy |
| `3.5-flash LOW` | `asia-south1` | 100.0% / 0/19 | 96/67/60/90 / 10/10 | 100.0% / 2/19 inv | 6.2s | 6168/1251/138 | ₹2.02 / ₹2.15 noisy |
| `3.8-flash LOW` (no conv) | `global` | 100.0% / 0/19 | 96/67/60/98 / 10/10 | 100.0% / 0/19 | 8.5s | 6121/784/0 | ₹1.40 / ₹0.70 Dec |
| **`3.8-flash LOW` (w/ conv)** | **`global`** | **100.0% / 0/19** | **96/83/100/100 / 10/10** | **100.0% / 0/19** | **12.7s** | **6168/1261/0** | **₹1.74 / ₹0.87 Dec** |

## Stage 2b & Real-Adapter Verification (`gemini-3.8-flash`, `global`, `thinkingLevel: 'LOW'`)
Note: `c041`–`c060` was **unsealed for Option B diagnostics** and is now a **dev/diagnostic set** — NOT an unseen holdout.

| Set | n | F1 (TP/FP/FN) | Flagged / Rows | Invalid | Notes (cc/dx/test/adv/fu) | Latency med/p95 | Avg tokens (in/out/th) | Cost/visit (std / Dec) |
|---|---:|---|---|---:|---|---|---|---:|
| `c011`–`c020` NOFORM clean | 10 | 100.0% (22/0/0) | 0/22 | 0 | — | 12.4s / 33.1s | 7862/1289/0 | ₹2.00 / ₹1.00 Dec |
| `c001`–`c040` clean (real adapter) | 40 | 99.4% (81/1/0) | 2/82 (`c038`, `c039` ORS) | 0 | 99/78/82/98 / 39/40 | 12.2s / 15.8s | 6411/1343/0 | ₹1.83 / ₹0.92 Dec |
| `c001`–`c040` noisy (real adapter) | 40 | 99.4% (81/1/0) | 2/82 (same 2 ORS lines) | 0 | 98/81/100/98 / 39/40 | 12.2s / 25.0s | 6411/1336/0 | ₹1.83 / ₹0.91 Dec |
| `c041`–`c060` clean *(before fixes)* | 20 | 92.2% (53/4/5) | 10/57 | 1 (`c045`) | — | 17.8s / 25.1s | 8439/1990/0 | ₹2.57 / ₹1.28 Dec |
| `c041`–`c060` noisy *(before fixes)* | 20 | 94.8% (55/3/3) | 9/58 | 1 (`c045`) | — | 18.3s / 29.1s | 8439/2014/0 | ₹2.58 / ₹1.29 Dec |
| **`c041`–`c060` clean *(unsealed dev, real adapter)*** | 20 | **99.2% (61/0/1)** | 2/61 (`c045` `1 tablet` vs `1 full tablet`; `c047` `CONTINUE` vs `None`) | **0** | — | 17.7s / 25.2s | 8506/2046/0 | **₹2.61 / ₹1.31 Dec** |
| **`c041`–`c060` noisy *(unsealed dev, real adapter)*** | 20 | **100.0% (62/0/0)** | 2/62 (same 2 benign items) | **0** | — | 16.9s / 23.3s | 8506/2054/0 | **₹2.62 / ₹1.31 Dec** |

### Option B Root-Cause Findings
1. **`c045` `PROHIBITED_CONTENT` block:** Routine diabetes visit (`Glycomet-GP 2`, `Januvia 100`, `Neurobion Forte`, `Ecosprin 75`). Even with `safetySettings: OFF`, Vertex AI returned `promptFeedback.blockReason = PROHIBITED_CONTENT` when `SCRIBE_SYSTEM_PROMPT` sat in `systemInstruction` alongside audio. Moving `SCRIBE_SYSTEM_PROMPT` to the user text part (retried once only when blocked) rescued `c045` cleanly (`4/4` drugs extracted on both clean and noisy).
2. **`evals/src/normalize.ts` false contradictions:** All 5 `contradicted` rows were clinically identical doses (`teaspoons` vs `spoons`, `1 effervescent tablet` vs `1 tablet`, `1 teaspoon / 5 ml` vs `5 ml`, `half cup ... (prepared as ...)` vs `0.5 cup`). Fixed with unit-matched quantity checks while keeping conflicting strengths/counts rejected.
3. **Formulary form-word duplicates:** `evals/bakeoff/safety-rules.ts` previously added bare `evals/formulary.json` entries (`Ascoril LS`, `Digene`, `Calpol 250`) alongside clip brands (`Ascoril LS Syrup`, `Digene Syrup`, `Calpol 250 Syrup`), triggering false `unprescribed` rows. Deduplicated by `(baseKey, brandNumbers)`.
4. **Remaining 2 benign flags on `c041`–`c060`:** `c045` (`1 tablet` vs `1 full tablet`) and `c047` (`Thyronorm 50` `duration: CONTINUE` spoken verbatim as *"Abhi yeh regular chalti rahegi"*, left `None` in gold JSON). Zero real hallucinated doses across all 286 predicted rows.

## Updated Monthly AI Cost Estimate (`gemini-3.8-flash LOW`, standard Jan+ list price, ₹93/USD, before 18% GST)
- Short ~1.5–2 min OPD (~`c001`–`c040`): **₹1.83/visit** (Dec half-price: **₹0.92/visit**)
- Denser ~3-drug OPD (~`c041`–`c060`): **₹2.61/visit** (Dec half-price: **₹1.31/visit**)

| Busy Clinics (50 visits/day × 26 days) | Visits / mo | Short OPD (₹1.83/visit) | Denser OPD (₹2.61/visit) |
|---|---:|---:|---:|
| 1 clinic | 1,300 | ₹2,379 / mo | ₹3,393 / mo |
| 2 clinics | 2,600 | ₹4,758 / mo | ₹6,786 / mo |
| 4 clinics | 5,200 | ₹9,516 / mo | ₹13,572 / mo |
| 5 clinics | 6,500 | ₹11,895 / mo | ₹16,965 / mo |

*(Before optimization, `gemini-3.6-flash` default was ₹3.24/visit on short OPD = ₹4,212/mo per busy clinic.)*

## Total Evaluation Credit Spend
- Stage 2a (`task-3315` + `task-3316`): ₹149.75
- Stage 2b (`task-3329` + `task-3330` + `task-3331`): ₹83.12
- Phase 3 (`task-3340` + `task-3341`): ₹51.47
- Option B probes & real-adapter `c041`–`c060` re-score (`task-3433`): ~₹63
- Total: **~₹347** (~1.1% of `₹30,306.07` active GCP credits).

## Next Step Before Turning On Clinic #1
- **Do NOT turn on the scribe for real patients yet:** `c041`–`c060` was unsealed to diagnose the issues, so we still need **one fresh unseen holdout (`consult61`–`consult80`)** scored once with this exact code.
- If `consult61`–`consult80` clears `>= 92%` F1 and `0%` hallucinated doses: create `soma-scribe` SA on `soma-518619`, configure `GOOGLE_SCRIBE_PROJECT_ID`, `GOOGLE_SCRIBE_SA_KEY_JSON`, `GOOGLE_SCRIBE_MODEL_ID=gemini-3.8-flash` on the server, run `infra/server/record-eval.sh`, release `v1.1.1`, complete the T-095 checklist (cache disable, agreement, consent card, monthly rupee limit), and switch on Clinic #1.

## Test Output
- `pnpm --filter @clinic-os/station test` — passed
- `pnpm --filter @clinic-os/scribe test` — passed
- `pnpm --filter @clinic-os/evals test` — passed
- `pnpm evals` — `drug F1 99.50%`, `dose hallucination 0.00% (0/99 rows)`, `GATE PASSED`
- `pnpm typecheck` — 33/33 passed
- `pnpm lint` — 0 warnings, 21/21 dock-isolation fixtures, 17/17 manifests ok
- `pnpm exec prettier --check <touched files>` — passed

## For HQ
- **LOG:** record PR merge and unsealed `c041`–`c060` diagnostic scores; keep `consult61`–`consult80` required before Clinic #1 activation.
- **STATUS:** `gemini-3.6-flash` is 404 on Vertex AI; `gemini-3.8-flash` (`global`) and `gemini-3.5-flash` / `gemini-3.5-flash-lite` (`asia-south1`) are live.
- **LESSONS:** Vertex AI can return `promptFeedback.blockReason: PROHIBITED_CONTENT` on routine clinical audio even with `safetySettings: OFF` when system rules sit in `systemInstruction`; retrying once with rules inline in the user text part resolves it cleanly.
