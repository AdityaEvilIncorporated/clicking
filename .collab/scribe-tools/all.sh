cd /home/user/clicking; R="pnpm --filter @clinic-os/evals exec tsx --import /home/user/clicking/evals/bakeoff/_cache.mjs bakeoff/_score.ts"
CLIPS=/tmp/w/own OUT=/tmp/w/f-clean-small.jsonl $R & CLIPS=/tmp/w/own-noisy OUT=/tmp/w/f-noisy-small.jsonl $R & wait
REAL=1 CLIPS=/tmp/w/own OUT=/tmp/w/f-clean.jsonl $R & REAL=1 CLIPS=/tmp/w/own-noisy OUT=/tmp/w/f-noisy.jsonl $R & wait
REAL=1 NOFORM=1 CLIPS=/tmp/w/own OUT=/tmp/w/f-newclean.jsonl $R & REAL=1 NOFORM=1 CLIPS=/tmp/w/own-noisy OUT=/tmp/w/f-newnoisy.jsonl $R & wait
export REAL=1 NOFORM=1
HOLD=1 CLIPS=/tmp/w/own OUT=/tmp/w/f-hold.jsonl $R & BARE=1 CLIPS=/tmp/w/own OUT=/tmp/w/f-newclean-bare.jsonl $R & wait
