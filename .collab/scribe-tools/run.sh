#!/bin/bash
# One run of the owner's recordings. From the repo root:
#   bash .collab/scribe-tools/run.sh <one|notes|words|two> <clips folder> <name> [c001,c002]
# Results: ~/soma-scribe/runs/<name>.jsonl. Answers are saved in ~/soma-scribe/answers, so scoring again is free.
# The key must be in GEMINI_DEV_SYNTHETIC_API_KEY of this terminal only: never in a file, never printed.
set -eu
WAY=$1; CLIPS=$(cd "$2" && pwd); NAME=$3; HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(git rev-parse --show-toplevel)
: "${GEMINI_DEV_SYNTHETIC_API_KEY:?type: read -rs GEMINI_DEV_SYNTHETIC_API_KEY && export GEMINI_DEV_SYNTHETIC_API_KEY}"
WORK=${SCRIBE_WORK:-$HOME/soma-scribe}; mkdir -p "$WORK/answers" "$WORK/runs"
OUT="$WORK/runs/$NAME.jsonl"; rm -f "$OUT" "$OUT.usage" "$OUT.usage.words"
B="$REPO/evals/bakeoff"; cp "$HERE/_score.ts" "$HERE/_cache.mjs" "$HERE/_way.mjs" "$B/"
trap 'rm -f "$B/_score.ts" "$B/_cache.mjs" "$B/_way.mjs"' EXIT
EXTRA=(); [ "$WAY" = one ] || EXTRA=(--import "$B/_way.mjs")
cd "$REPO"
IDS=${4:-} WAY=$WAY USAGE="$OUT.usage" CLIPS=$CLIPS OUT=$OUT CACHE="$WORK/answers" AI_MODE=dev_synthetic \
VERTEX_MODEL_ID=${MODEL:-gemini-3.5-flash-lite} NODE_NO_WARNINGS=1 \
  pnpm --filter @clinic-os/evals exec tsx --import "$B/_cache.mjs" ${EXTRA[@]+"${EXTRA[@]}"} bakeoff/_score.ts
python3 "$HERE/sum.py" "$OUT"; python3 "$HERE/notes_score.py" "$OUT" "$CLIPS"
