// Scribe eval run metrics and the live-gate verdict, shared by several admin sections.
import type { Tx } from '@clinic-os/db/client';
import { TEST_GATE_PROVIDERS } from '@clinic-os/scribe';
import { sql } from 'drizzle-orm';

/** Is this database a marked test system in test-data mode? (control 0024) */
export async function scribeTestAllowed(tx: Tx): Promise<boolean> {
  const rows = (await tx.execute(sql`SELECT app.scribe_test_allowed() AS ok`)) as unknown as {
    ok: boolean;
  }[];
  return rows[0]?.ok === true;
}

type EvalRunRow = {
  id: string;
  dataset: 'owner_clips' | 'synthetic_gold';
  provider: string;
  ai_mode: 'mock' | 'dev_synthetic' | 'vertex_mumbai' | 'vertex_global';
  cases: number;
  tp: number;
  fp: number;
  fn: number;
  predicted_rows: number;
  hallucinated_rows: number;
  pipeline_version: string;
  report_sha256?: string | null;
  recorded_at: string;
};

/** `testAllowed`: also accept a real model's run on made-up speech, as the database does there. */
export function evalRunSummary<R extends EvalRunRow>(r: R, testAllowed = false) {
  const denom = 2 * r.tp + r.fp + r.fn;
  const f1 = denom === 0 ? 1 : (2 * r.tp) / denom;
  const hasReportHash = Boolean(r.report_sha256 && /^[0-9a-f]{64}$/.test(r.report_sha256));
  const inLimits =
    r.dataset === 'owner_clips' && r.hallucinated_rows === 0 && hasReportHash && f1 >= 0.92;
  const india =
    (r.provider === 'vertex' || r.provider === 'azure_bedrock') && r.ai_mode === 'vertex_mumbai';
  const test_only =
    testAllowed &&
    r.ai_mode === 'dev_synthetic' &&
    (TEST_GATE_PROVIDERS as readonly string[]).includes(r.provider);
  return { ...r, f1, passes_gate: inLimits && (india || test_only), test_only };
}
