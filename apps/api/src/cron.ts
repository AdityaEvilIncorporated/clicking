import { createSqlSweepAudit, runSweep, type SweepAudit } from '@clinic-os/dock-ambient-scribe/api';
import { createGcsStorageFromEnv, type ObjectStorage } from '@clinic-os/station/storage';
import { withRequestDb, type WaitUntil } from './db';
import type { Env } from './env';

/*
 * Workers Cron entry (wrangler.jsonc: "* * * * *"). Today it runs one job: the ambient-scribe
 * audio sweeper (T-020, AGENTS A1.3), which deletes consultation audio 3 min after Finish or
 * 4 min after the browser's last contact, and audits each wipe in the patient DB.
 *
 * The audit login is SCRIBE_SWEEPER_DATABASE_URL (role clinic_scribe_sweeper: EXECUTE on
 * dk_ambient_scribe_record_sweep only), never clinic_app. Storage is required; the database is
 * not: without it the sweeper still deletes the audio and keeps a marker so the audit is written
 * on a later run. Logs carry counts only, never ids.
 */

export interface ScheduledDeps {
  /** Tests inject memory storage; default is GCS asia-south1 from the Worker secrets. */
  storage?: ObjectStorage;
  now?: () => number;
}

const noDatabase: SweepAudit = { recordSweep: () => Promise.reject(new Error('no database')) };

export async function runScheduled(env: Env, ctx: WaitUntil | undefined, deps: ScheduledDeps = {}) {
  let storage: ObjectStorage;
  try {
    storage = deps.storage ?? createGcsStorageFromEnv(env);
  } catch {
    console.error('scribe sweeper: storage is not configured (GCP_SA_KEY_JSON, GCS_BUCKET)');
    return null;
  }
  const now = deps.now ?? Date.now;
  try {
    const url = env.SCRIBE_SWEEPER_DATABASE_URL;
    // Shared patient DB only. A clinic on its own patient DB has no sweeper login yet: its audio
    // is still deleted, but the audit is refused there (no such session) — see the T-020 report.
    const result = url
      ? await withRequestDb(url, ctx, ({ db }) =>
          runSweep({ storage, now, audit: createSqlSweepAudit(() => Promise.resolve(db)) }),
        )
      : await runSweep({ storage, now, audit: noDatabase });
    if (result.deferred > 0) {
      console.warn(`scribe sweeper: deferred=${result.deferred} due sessions to the next run`);
    }
    if (result.auditErrors > 0) {
      console.error(
        `scribe sweeper: wiped=${result.wiped} objects=${result.objects} auditErrors=${result.auditErrors}`,
      );
    }
    return result;
  } catch {
    // Storage errors carry HTTP status only (T-015); still, print nothing but the fact.
    console.error('scribe sweeper: run failed; retrying next minute');
    return null;
  }
}
