# Report T-012 (Offline Harness Prep) — AGY — 2026-12-20

## Done
- Built the complete, zero-new-dependency `evals/bakeoff/` harness without touching any files in active `T-006`, `T-008`, or `T-009` scopes (zero `pnpm-lock.yaml` changes, zero `apps/web` changes):
  - `evals/bakeoff/egress.ts`: hard India-only egress allowlist (`asia-south1-aiplatform.googleapis.com`, `*.openai.azure.com` requiring `AZURE_OPENAI_REGION=centralindia`, `bedrock-runtime.ap-south-1/2.amazonaws.com`); explicitly blocks `api.openai.com`, `api.anthropic.com`, `api.elevenlabs.io`, `generativelanguage.googleapis.com`, and retired `gemini-live-2.5-flash-native-audio` (D-011).
  - `evals/bakeoff/adapters/vertex-audio.ts`: Vertex AI `asia-south1` multimodal `generateContent` with inline base64 audio bytes + `verifyVertexModelId()` for T-012 Step 1 (status-only error handling, zero transcript/audio logging).
  - `evals/bakeoff/adapters/azure-bedrock.ts`: 2-stage India fallback (`Azure OpenAI centralindia` → `AWS Bedrock India` with built-in `node:crypto` AWS SigV4 signing).
  - `evals/bakeoff/adapters/mock.ts`, `pricing.ts`, `metrics.ts`, `cli.ts`: reuses T-007's `scoreCase`, `summarize`, and `evaluateGate`, adds `p50`/`p95` latency and transparent `₹/consult` pricing, refuses network adapters under `CI=1`.
  - `evals/bakeoff/recorder/index.html`: standalone dev-only browser recorder (`MediaRecorder`, Opus 24 kbps, downloads `<id>.webm` + `<id>.json` locally, zero uploads).
  - `docs/benchmarks/asr-llm-bakeoff.md`: benchmark methodology, mock baseline, and exact 3-step owner instructions.
  - `.gitignore`: ignores local audio clips under `evals/bakeoff/clips/*.{webm,ogg,wav,mp3,m4a}`.
  - `evals/bakeoff/__tests__/bakeoff.test.ts`: 6 unit tests covering egress guard, Vertex multimodal payload, Azure→Bedrock SigV4, pricing/p95, and mock bake-off scoring.

## Test output (summary lines)
- `pnpm install --frozen-lockfile`: `Lockfile is up to date, resolution step is skipped`.
- `pnpm typecheck`: passed across root + all 11 workspace packages.
- `pnpm lint`: `eslint . --max-warnings 0` passed + `pnpm run lint:fixtures` (`2 test files, 21 tests passed`).
- `pnpm test`: `Test Files 20 passed (20) | Tests 180 passed (180)` (1.93s).
- `pnpm evals`: `evals: GATE PASSED` (F1 99.42%, 0.00% hallucinated doses).
- `pnpm --filter @clinic-os/evals bakeoff`: PASS (Mock Vertex: 100% F1, 0% hallucination, p95 3240 ms, ₹0.41/consult; Mock Azure+Bedrock: 100% F1, 0% hallucination, p95 4440 ms, ₹1.17/consult).

## Not done / known gaps
- **T-012 remains open / blocked on owner's live Vertex AI (`asia-south1`) project & 30 synthetic Hinglish clips** for Step 1 (`--verify-vertex` live model ID confirmation) and Step 3 live benchmark table + final `DECISIONS.md` entry.

## Follow-ups suggested
- Once owner provides GCP Vertex credentials and records synthetic clips via `evals/bakeoff/recorder/index.html`, run `--verify-vertex` and `--clips evals/bakeoff/clips --candidates vertex-audio,azure-asr-bedrock-llm --out docs/benchmarks/asr-llm-bakeoff.md`, record the confirmed model ID in `STATUS.md`, and close T-012.
