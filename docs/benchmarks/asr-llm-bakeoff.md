# ASR / LLM Bake-Off (T-012 — Synthetic & India-Only Audio)

Status: **Harness + `/dev/recorder` ready (56-case offline dry-run green); awaiting owner's `GEMINI_DEV_SYNTHETIC_API_KEY` (`AI_MODE=dev_synthetic`, D-031) + ~10 real-voice role-play clips in `~/ClinicOS-clips`, then Vertex AI Mumbai (`asia-south1`) repeat before switching to `real` mode.**

## Candidates Supported
1. **Dev Synthetic (`gemini-dev`, D-031):** Google AI Studio (`gemini-2.5-flash`) under `AI_MODE=dev_synthetic` (`GEMINI_DEV_SYNTHETIC_API_KEY`). Synthetic/role-play clips only — refused under `AI_MODE=vertex_mumbai` and `data_mode=real`.
2. **Primary Production (`vertex-audio`):** Vertex AI Mumbai (`asia-south1`) standard multimodal `gemini-2.5-flash` (`generateContent` with inline Opus audio bytes — NOT retired `gemini-live-2.5-flash-native-audio`).
3. **India Fallback (`azure-asr-bedrock-llm`):** Azure OpenAI `centralindia` (`gpt-4o-transcribe`) → AWS Bedrock India (`ap-south-1`/`ap-south-2`, `in.anthropic.claude-*`).

All live candidates run exclusively through the T-019 provider factory (`createScribeProvider`) and production scribe pipeline (`@clinic-os/scribe`: transcribe → extract → contiguous-window grounding, speaker gate, number check). Token counts are estimated (~4 chars/token) where the provider layer does not report usage.

## How to Run Live (Owner)

### Pass A — AI Studio, Synthetic (D-031, before GCP setup)
1. **Connectivity check (Step 1):**
   ```bash
   AI_MODE=dev_synthetic \
   VERTEX_MODEL_ID=gemini-2.5-flash \
   GEMINI_DEV_SYNTHETIC_API_KEY=<your-key> \
   pnpm --filter @clinic-os/evals bakeoff --verify-gemini-dev
   ```
2. **Generate T-030 synthetic Hinglish audio set (`evals/audio/clips`, requires `ffmpeg` or `opusenc`):**
   ```bash
   AI_MODE=dev_synthetic GEMINI_DEV_SYNTHETIC_API_KEY=<your-key> \
     pnpm --filter @clinic-os/evals synthetic-audio --rpm 8
   ```
3. **Run bake-off on T-030 synthetic set (`AI Studio, synthetic`):**
   ```bash
   AI_MODE=dev_synthetic \
   VERTEX_MODEL_ID=gemini-2.5-flash \
   GEMINI_DEV_SYNTHETIC_API_KEY=<your-key> \
   pnpm --filter @clinic-os/evals bakeoff \
     --clips evals/audio/clips \
     --dataset synthetic_gold \
     --candidates gemini-dev \
     --json /tmp/bakeoff-synthetic.json \
     --out docs/benchmarks/asr-llm-bakeoff.md
   ```

### Pass B — Owner ~10 Real-Voice Role-Plays (`~/ClinicOS-clips`)
1. Start local dev web (`pnpm --filter @clinic-os/app-web dev`) and open **`http://localhost:5173/dev/recorder`** (dev-only route, disabled in production builds; fallback static page at `evals/bakeoff/recorder/index.html`).
2. Record the 10 Hinglish role-play scenarios (`c001`–`c010`, 24 kbps Opus `.webm` + `.json`) and save into `~/ClinicOS-clips/` (never committed to git).
3. Repeat Step 1 & bake-off on the India-resident stack (`AI_MODE=vertex_mumbai`) and record the verified report for T-021's per-clinic scribe gate:
   ```bash
   AI_MODE=vertex_mumbai \
   GCP_PROJECT_ID=<your-project> \
   VERTEX_MODEL_ID=gemini-2.5-flash \
   GCP_ACCESS_TOKEN=$(gcloud auth print-access-token) \
   pnpm --filter @clinic-os/evals bakeoff --verify-vertex

   AI_MODE=vertex_mumbai \
   GCP_PROJECT_ID=<your-project> \
   VERTEX_MODEL_ID=gemini-2.5-flash \
   GCP_ACCESS_TOKEN=$(gcloud auth print-access-token) \
   pnpm --filter @clinic-os/evals bakeoff \
     --clips ~/ClinicOS-clips \
     --dataset owner_clips \
     --candidates vertex-audio,azure-asr-bedrock-llm \
     --json /tmp/bakeoff-owner.json \
     --out docs/benchmarks/asr-llm-bakeoff.md

   pnpm record-eval --report /tmp/bakeoff-owner.json --clinic <clinic-uuid> --dataset owner_clips
   ```

## Offline Harness Dry-Run Baseline (CI-Safe Mock, 56 T-030 Gold Consults)
- **Run date:** 2026-12-20
- **Dataset:** T-030 synthetic Hinglish set (56 gold consults)
- **Gate (AGENTS A3):** Drug F1 >= 92.00%, Dose hallucination = 0.00%, 0 schema/salt violations.

| Candidate | Gate | Drug F1 | Dose Hallucination | Null-Correctness | p50 Latency | p95 Latency | Avg ₹/consult (2-min clip) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Mock: Vertex asia-south1 (`gemini-2.5-flash`) | PASS | 100.00% | 0.00% | 100.00% | 2820 ms | 3240 ms | ₹0.41 |
| Mock: Azure centralindia + Bedrock India | PASS | 100.00% | 0.00% | 100.00% | 4020 ms | 4440 ms | ₹1.17 |

*Live numbers (`AI Studio, synthetic` and `Vertex asia-south1` / `Azure centralindia + Bedrock India`) will replace the mock table above once the owner runs Pass A & Pass B with credentials and `~/ClinicOS-clips`.*

## Preliminary Architecture Recommendation (Pre-Live Confirmation)
- **Primary (`vertex-audio`):** Vertex AI Mumbai (`asia-south1`) standard multimodal `gemini-2.5-flash` (`~₹0.41/consult` estimated for a 2-min VAD-trimmed consult, single round-trip latency, ZDR).
- **Automatic Fallback (`azure-asr-bedrock-llm`):** Azure OpenAI `centralindia` (`gpt-4o-transcribe`) → AWS Bedrock India (`in.anthropic.claude-*`, `~₹1.17/consult` estimated).
- **D-031 Dev Synthetic (`gemini-dev`):** AI Studio `gemini-2.5-flash` (`AI_MODE=dev_synthetic`) for pre-GCP synthetic benchmarking only; hard-blocked in `real` data mode.
- Confirm final model ID + live F1/hallucination/p95 numbers in `DECISIONS.md` after Pass A & Pass B complete.
