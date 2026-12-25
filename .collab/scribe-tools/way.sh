# way.sh WAY MODEL clean|noisy [IDS]
cd /home/user/clicking; D=/tmp/w/own; [ $3 = noisy ] && D=/tmp/w/own-noisy; N=$1-$2-$3
rm -f /tmp/w/$N.jsonl /tmp/w/$N.usage*
IDS=$4 WAY=$1 USAGE=/tmp/w/$N.usage CLIPS=$D OUT=/tmp/w/$N.jsonl CACHE=/mnt/project-files/scribe-compare/onestep-cache GEMINI_DEV_SYNTHETIC_API_KEY=placeholder NODE_USE_ENV_PROXY=1 AI_MODE=dev_synthetic NODE_NO_WARNINGS=1 VERTEX_MODEL_ID=$2 SHOW=1 \
pnpm --filter @clinic-os/evals exec tsx --import $PWD/evals/bakeoff/_cache.mjs --import $PWD/evals/bakeoff/_way.mjs bakeoff/_score.ts > /tmp/w/$N.log 2>&1
