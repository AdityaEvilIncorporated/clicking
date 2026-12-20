# ASR / LLM Bake-Off (T-012 — India-Only Synthetic Audio)

Status: **Harness ready; awaiting live run with owner's Vertex AI Mumbai (`asia-south1`) credentials & 30 synthetic Hinglish clips (D-004, D-011).**

## India-Only Candidates Evaluated
1. **Primary (`vertex-audio`):** Vertex AI Mumbai (`asia-south1`) standard multimodal `gemini-2.5-flash` (`generateContent` with inline Opus audio bytes — NOT retired `gemini-live-2.5-flash-native-audio`).
2. **Fallback (`azure-asr-bedrock-llm`):** Azure OpenAI `centralindia` (`gpt-4o-transcribe`) → AWS Bedrock India (`ap-south-1`/`ap-south-2`, `in.anthropic.claude-*`).

Live candidates are built only through the T-019 provider factory (`createScribeProvider`), so `AI_MODE`, the region guards and the India-only egress allowlist (`@clinic-os/station/egress`) block every non-India endpoint (`api.openai.com`, `api.anthropic.com`, `api.elevenlabs.io`, `generativelanguage.googleapis.com`). Each clip runs the production scribe pipeline (`@clinic-os/scribe`: transcribe → extract → grounding, speaker gate, number check). The old `evals/bakeoff/egress.ts` is retired (T-021). Token counts are estimated (~4 chars/token); the provider layer does not report usage.

## How to Run Live (Owner / Post-Account Setup)

### Step 1 — Verify Active `gemini-2.5-flash` Model ID on Vertex `asia-south1`
```bash
AI_MODE=vertex_mumbai \
GCP_PROJECT_ID=<your-project> \
VERTEX_MODEL_ID=gemini-2.5-flash \
GCP_ACCESS_TOKEN=$(gcloud auth print-access-token) \
pnpm --filter @clinic-os/evals bakeoff --verify-vertex
```
Record the confirmed model ID and latency in `.collab/STATUS.md`.

### Step 2 — Generate Synthetic Hinglish Audio Set (T-030) or Record 30 Clips Locally
**Option A — Synthetic TTS + Clinic Noise Set (`evals/synthetic-audio/`, 56 consults):**
Uses `AI_MODE=dev_synthetic` (`GEMINI_DEV_SYNTHETIC_API_KEY`, AI Studio free tier) gated through T-019, distinct male (`Charon`) and female (`Kore`) voices, self-generated procedural clinic noise (`fan`, `traffic`, `chatter`, zero third-party audio licences) mixed at 3 SNR levels (`20 dB`, `12 dB`, `5 dB`), and 24 kbps Opus encoding into gitignored `evals/audio/clips/`:
```bash
# Offline / CI dry-run (₹0, writes evals/synthetic-audio/manifest.json only)
pnpm --filter @clinic-os/evals synthetic-audio

# Live TTS synthesis (resumable, rate-limit-aware; audio stays gitignored)
AI_MODE=dev_synthetic GEMINI_DEV_SYNTHETIC_API_KEY=... \
  pnpm --filter @clinic-os/evals synthetic-audio --rpm 8
```

**Option B — Manual Local Recorder (Zero Upload):**
Open `evals/bakeoff/recorder/index.html` locally in Chrome/Safari. It uses `MediaRecorder` (`audio/webm;codecs=opus` at `24 kbps`) and saves `<id>.webm` + `<id>.json` locally into `evals/bakeoff/clips/` (audio extensions are git-ignored so clips never enter git).

### Step 3 — Run the Bake-Off & Refresh This Table
```bash
pnpm --filter @clinic-os/evals bakeoff \
  --clips evals/audio/clips \
  --candidates vertex-audio,azure-asr-bedrock-llm \
  --out docs/benchmarks/asr-llm-bakeoff.md
```
*(Or pass `--clips evals/bakeoff/clips` for owner-recorded clips. Note: synthetic-only results never unlock real patients; owner real-voice role-plays + shadow mode are still required for the scribe go-live gate.)*

## Offline Harness Dry-Run Baseline (CI-Safe Mock)
| Candidate | Gate | Drug F1 | Dose Hallucination | Null-Correctness | p50 Latency | p95 Latency | Avg ₹/consult (2-min clip) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Mock: Vertex asia-south1 (`gemini-2.5-flash`) | PASS | 100.00% | 0.00% | 100.00% | 2820 ms | 3240 ms | ₹0.41 |
| Mock: Azure centralindia + Bedrock India | PASS | 100.00% | 0.00% | 100.00% | 4020 ms | 4440 ms | ₹1.17 |

*Live numbers will replace the mock table above once the owner completes Step 1–3 with synthetic clips.*

## Preliminary Architecture Recommendation (Pre-Live Confirmation)
- Keep **Vertex AI Mumbai (`asia-south1`) multimodal `gemini-2.5-flash`** as Primary (`~₹0.41/consult` estimated for a 2-min VAD-trimmed consult, single round-trip latency, ZDR).
- Keep **Azure OpenAI `centralindia` (`gpt-4o-transcribe`) → AWS Bedrock India (`in.anthropic.claude-*`)** as automatic failover (`~₹1.17/consult` estimated).
- Confirm final model ID + live F1/hallucination/p95 numbers in a formal `DECISIONS.md` entry after Step 3 completes.
