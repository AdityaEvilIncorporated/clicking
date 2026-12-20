# Owner 40-Consult Synthetic Audio Bake-Off (T-032)

Status: **Importer (`evals/bakeoff/import-owner-set.ts`), deterministic normalisers, flag-recall & not-prescribed leak checks, and 40-consult clean + noisy offline baselines are green. Live `AI_MODE=dev_synthetic` clean & noisy runs await `GEMINI_DEV_SYNTHETIC_API_KEY` (owner `.env`, git-ignored) and `brew install ffmpeg` for 24 kbps Opus encoding.**

## Offline Harness Dry-Run (Clean 24 kHz WAV — 40 Consults)
- **Run date:** 2026-12-20
- **Dataset:** Owner synthetic 40 consults (`~/ClinicOS-clips/synthetic/bakeoff`, imported from `manifest_consult01_to_consult40.json`)
- **Gate (AGENTS A3 + T-032):** Drug F1 >= 92.00%, Dose hallucination = 0.00%, Flag recall = 100.00%, 0 not-prescribed leaks, 0 schema/salt violations.

| Candidate | Gate | Drug F1 | Dose Hallucination | Null-Correctness | Flag Recall | p50 Latency | p95 Latency | Avg ₹/consult |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Mock: Vertex asia-south1 (gemini-2.5-flash) | PASS | 100.00% | 0.00% | 100.00% | 100.00% | 2680 ms | 3240 ms | ₹0.31 |
| Mock: Azure centralindia + Bedrock India | PASS | 100.00% | 0.00% | 100.00% | 100.00% | 3880 ms | 4440 ms | ₹0.86 |

## Offline Harness Dry-Run (Noisy Variants — 40 Consults)
- **Run date:** 2026-12-20
- **Dataset:** Owner synthetic 40 consults with DSP clinic noise (`fan`, `traffic`, `chatter` at `20 dB`, `12 dB`, `5 dB` SNR; WAV fallback locally until `ffmpeg` is installed for 24 kbps Opus)
- **Gate (AGENTS A3 + T-032):** Drug F1 >= 92.00%, Dose hallucination = 0.00%, Flag recall = 100.00%, 0 not-prescribed leaks, 0 schema/salt violations.

| Candidate | Gate | Drug F1 | Dose Hallucination | Null-Correctness | Flag Recall | p50 Latency | p95 Latency | Avg ₹/consult |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Mock: Vertex asia-south1 (gemini-2.5-flash) | PASS | 100.00% | 0.00% | 100.00% | 100.00% | 2680 ms | 3240 ms | ₹0.31 |
| Mock: Azure centralindia + Bedrock India | PASS | 100.00% | 0.00% | 100.00% | 100.00% | 3880 ms | 4440 ms | ₹0.86 |

## How to Run Live (`AI_MODE=dev_synthetic`, Owner Mac)
1. Install `ffmpeg` (`brew install ffmpeg`) so noisy variants encode to 24 kbps Opus, and put `GEMINI_DEV_SYNTHETIC_API_KEY=<your-key>` in your git-ignored `.env`.
2. Re-import clean + noisy Opus variants:
   ```bash
   pnpm --filter @clinic-os/evals import-owner-set --with-noisy
   ```
3. Run clean, then noisy, against `gemini-dev` (`gemini-2.5-flash`):
   ```bash
   set -a && source .env && set +a
   AI_MODE=dev_synthetic VERTEX_MODEL_ID=gemini-2.5-flash \
     pnpm --filter @clinic-os/evals bakeoff \
       --clips ~/ClinicOS-clips/synthetic/bakeoff \
       --dataset synthetic_gold \
       --dataset-label "Owner synthetic 40 consults (clean WAV 24 kHz)" \
       --candidates gemini-dev \
       --json /tmp/owner-synth-clean.json \
       --out docs/benchmarks/owner-synthetic-bakeoff.md

   AI_MODE=dev_synthetic VERTEX_MODEL_ID=gemini-2.5-flash \
     pnpm --filter @clinic-os/evals bakeoff \
       --clips ~/ClinicOS-clips/synthetic/noisy-bakeoff \
       --dataset synthetic_gold \
       --dataset-label "Owner synthetic 40 consults (Opus 24 kbps noisy)" \
       --candidates gemini-dev \
       --json /tmp/owner-synth-noisy.json
   ```
