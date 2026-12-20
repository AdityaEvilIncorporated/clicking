# evals/synthetic-audio/ (T-030)

Generates a synthetic Hinglish doctor–patient audio dataset from the locked gold cases in
`evals/cases/` (`c001`–`c056`) so the T-012 ASR/LLM bake-off can run before real-voice owner
role-plays arrive (D-004).

## Pipeline
1. **Scripts & expected drafts (`evals/cases/c001`–`c056`)**: 56 synthetic Hinglish consults
   including unspoken doses/durations, FDC duplicate salts, drug allergy mentions, prior meds
   mentioned by patients/relatives, and misheard brand names.
2. **TTS (`tts.ts`)**: Uses `AI_MODE=dev_synthetic` (`GEMINI_DEV_SYNTHETIC_API_KEY`) gated through
   the T-019 provider factory (`createScribeProvider` + `parseAiEnv` + `createEgressFetch`).
   Assigns distinct male and female Gemini prebuilt voices (`doctor: Charon [male]`,
   `patient: Kore [female]`, `relative: Aoede [female]`, `assistant: Puck [male]`).
   Refused in `AI_MODE=vertex_mumbai`; skipped cleanly in `AI_MODE=mock`.
3. **Clinic noise & 3 SNR levels (`noise.ts`)**: Self-generated deterministic 24 kHz mono DSP
   noise (`fan`, `traffic`, `chatter`) mixed at `high` (`20 dB`), `medium` (`12 dB`), and `low`
   (`5 dB`, forced for `noisy-audio` cases). Zero third-party audio samples (CC0/MIT repo code).
4. **Opus 24 kbps (`opus.ts`)**: Encodes to `audio/webm` (`libopus` 24 kbps, matching
   `evals/bakeoff/recorder/index.html`) or `audio/ogg` via `opusenc`.
5. **Resumable & rate-limit-aware (`generator.ts`)**: Writes `evals/audio/clips/<id>.webm` +
   `<id>.json` (`AudioClipCaseSchema`) and updates `manifest.json` after each case; skips
   already-synthesized cases matching `scriptSha256` + `audioSha256`; honors `--rpm` (default 8)
   and `429 Retry-After` backoff.

## Commands
```bash
# CI / offline (₹0): regenerates deterministic manifest.json without network or TTS
pnpm --filter @clinic-os/evals synthetic-audio

# Live synthetic TTS (requires ffmpeg/opusenc + AI Studio free-tier key; audio stays gitignored)
AI_MODE=dev_synthetic GEMINI_DEV_SYNTHETIC_API_KEY=... \
  pnpm --filter @clinic-os/evals synthetic-audio --rpm 8

# Run T-012 bake-off on the generated gitignored clips
pnpm --filter @clinic-os/evals bakeoff \
  --clips evals/audio/clips \
  --candidates vertex-audio,azure-asr-bedrock-llm \
  --out docs/benchmarks/asr-llm-bakeoff.md
```
