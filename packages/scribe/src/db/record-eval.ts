// T-031: record-eval CLI — records a scribe eval run strictly from `pnpm evals --json` output,
// computing and storing the report's SHA-256 digest. No hand-typed metrics flags exist.
//
// Usage:
//   pnpm record-eval --report <eval-report.json> --clinic <clinic-uuid> [--dataset owner_clips|synthetic_gold] [--pipeline-version <ver>] [--test-system]
//
// --test-system (T-125): also marks this database as holding test data only, so a passing run of
// Google's free tier on made-up speech may open the scribe. Needs the migration login; refused once
// the system is on real data. Never use it on production.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createDb } from '@clinic-os/db/client';
import { DEV_CONTROL_DATABASE_URL } from '@clinic-os/db';
import { parseEvalReport, type EvalDataset } from '../gate';
import { markTestSystem, recordScribeEvalRun } from './index';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function recordEvalFromReportFile(opts: {
  reportPath: string;
  clinicId: string;
  dataset?: EvalDataset;
  pipelineVersion?: string;
  controlUrl?: string;
  /** Mark the database as a test system first (control 0024). */
  testSystem?: boolean;
}): Promise<{ id: string; reportSha256: string }> {
  if (!UUID_RE.test(opts.clinicId)) {
    throw new Error('record-eval: --clinic must be a valid UUID');
  }
  const reportJson = readFileSync(opts.reportPath, 'utf8');
  // Validate and hash before opening a DB connection.
  await parseEvalReport(reportJson, {
    ...(opts.dataset ? { dataset: opts.dataset } : {}),
    ...(opts.pipelineVersion ? { pipelineVersion: opts.pipelineVersion } : {}),
  });

  const url = opts.controlUrl || process.env.CONTROL_OWNER_DATABASE_URL || DEV_CONTROL_DATABASE_URL;
  const handle = createDb(url, { max: 1 });
  try {
    return await handle.db.transaction(async (tx) => {
      if (opts.testSystem) await markTestSystem(tx);
      return recordScribeEvalRun(tx, {
        clinicId: opts.clinicId,
        reportJson,
        ...(opts.dataset ? { dataset: opts.dataset } : {}),
        ...(opts.pipelineVersion ? { pipelineVersion: opts.pipelineVersion } : {}),
        recordedBy: null,
      });
    });
  } finally {
    await handle.sql.end();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    strict: true,
    options: {
      report: { type: 'string' },
      clinic: { type: 'string' },
      dataset: { type: 'string' },
      'pipeline-version': { type: 'string' },
      'test-system': { type: 'boolean' },
    },
  });
  if (!values.report || !values.clinic) {
    throw new Error(
      'usage: pnpm record-eval --report <eval-report.json> --clinic <clinic-uuid> [--dataset owner_clips|synthetic_gold] [--pipeline-version <ver>] [--test-system]',
    );
  }
  if (
    values.dataset !== undefined &&
    values.dataset !== 'owner_clips' &&
    values.dataset !== 'synthetic_gold'
  ) {
    throw new Error('record-eval: --dataset must be owner_clips or synthetic_gold');
  }
  const res = await recordEvalFromReportFile({
    reportPath: values.report,
    clinicId: values.clinic,
    ...(values.dataset ? { dataset: values.dataset } : {}),
    ...(values['test-system'] ? { testSystem: true } : {}),
    ...(values['pipeline-version'] ? { pipelineVersion: values['pipeline-version'] } : {}),
  });
  process.stdout.write(
    `recorded eval run ${res.id} for clinic ${values.clinic} (sha256=${res.reportSha256})\n`,
  );
}

const isEntrypoint = process.argv[1]?.endsWith('record-eval.ts');
if (isEntrypoint) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
