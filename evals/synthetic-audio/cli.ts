import { parseArgs } from 'node:util';
import { EVALS_DIR } from '../src/load';
import { generateSyntheticAudioSet } from './generator';

const { values } = parseArgs({
  options: {
    mode: { type: 'string' },
    rpm: { type: 'string' },
    limit: { type: 'string' },
    cases: { type: 'string' },
    force: { type: 'boolean', default: false },
    manifest: { type: 'string' },
    'audio-dir': { type: 'string' },
  },
});

async function main(): Promise<number> {
  const env = {
    ...process.env,
    ...(values.mode ? { AI_MODE: values.mode } : {}),
  };

  const caseIds = values.cases
    ? values.cases
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const res = await generateSyntheticAudioSet({
    env,
    evalsDir: EVALS_DIR,
    ...(values['audio-dir'] ? { audioDir: values['audio-dir'] } : {}),
    ...(values.manifest ? { manifestPath: values.manifest } : {}),
    ...(caseIds ? { caseIds } : {}),
    ...(values.limit ? { limit: Number(values.limit) } : {}),
    ...(values.rpm ? { rpm: Number(values.rpm) } : {}),
    force: values.force,
  });

  console.log(
    `synthetic-audio: mode=${res.manifest.aiMode} cases=${res.manifest.caseCount} synthesized=${res.manifest.synthesizedCount} (new=${res.synthesizedNow}, resumed=${res.resumedExisting}, skippedMock=${res.skippedMock})`,
  );

  if (res.rateLimitStopped) {
    console.error('synthetic-audio: stopped early on rate limit; progress saved, re-run to resume');
    return 2;
  }
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(`synthetic-audio: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
