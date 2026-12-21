# evals/audio/ (gitignored audio output)

Generated synthetic audio clips (`clips/*.webm` and `clips/*.json`) are written here when
`pnpm --filter @clinic-os/evals synthetic-audio` runs in `AI_MODE=dev_synthetic`.

Audio bytes are **never** committed to git (D-004, T-030). The committed deterministic manifest lives
at `evals/synthetic-audio/manifest.json`.
