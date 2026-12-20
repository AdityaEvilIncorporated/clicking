import { createSqlSweepAudit, runSweep } from '@clinic-os/dock-ambient-scribe/api';
import { createGcsStorageFromEnv, type ObjectStorage } from '@clinic-os/station/storage';
import { withRequestDbs, type WaitUntil } from './db';
import type { Env } from './env';

/*
 * Workers Cron entry (wrangler.jsonc: "* * * * *"). Today it runs one job: the ambient-scribe
 * audio sweeper (T-020, AGENTS A1.3), which deletes consultation audio that outlived its
 * Finish by FINISH_GRACE_MS or went idle, and audits each wipe in that clinic's patient DB.
 *
 * Storage is required; the database is not: without it the sweeper still deletes the audio and
 * keeps a marker so the audit is written on a later run. Logs carry counts only, never ids.
 */

export interface ScheduledDeps {
  /** Tests inject memory storage; default is GCS asia-south1 from the Worker secrets. */
  storage?: ObjectStorage;
  now?: () => number;
}

export async function runScheduled(env: Env, ctx: WaitUntil | undefined, deps: ScheduledDeps = {}) {
  let storage: ObjectStorage;
  try {
    storage = deps.storage ?? createGcsStorageFromEnv(env);
  } catch {
    console.error('scribe sweeper: storage is not configured (GCP_SA_KEY_JSON, GCS_BUCKET)');
    return null;
  }
  const now = deps.now ?? Date.now;
  const urls = {
    control: env.CONTROL_DATABASE_URL,
    defaultPatient: env.DEFAULT_PATIENT_DATABASE_URL,
    encryptionKey: env.CLINIC_DB_ENCRYPTION_KEY,
  };
  try {
    const result =
      urls.control && urls.defaultPatient && urls.encryptionKey
        ? await withRequestDbs(urls, ctx, ({ clinicDb }) =>
            runSweep({
              storage,
              now,
              audit: createSqlSweepAudit((clinicId) => clinicDb.getClinicDb(clinicId)),
            }),
          )
        : await runSweep({
            storage,
            now,
            audit: { recordSweep: () => Promise.reject(new Error('no database')) },
          });
    if (result.auditErrors > 0 || result.deferred > 0) {
      console.error(
        `scribe sweeper: wiped=${result.wiped} objects=${result.objects} auditErrors=${result.auditErrors} deferred=${result.deferred}`,
      );
    }
    return result;
  } catch {
    // Storage errors carry HTTP status only (T-015); still, print nothing but the fact.
    console.error('scribe sweeper: run failed; retrying next minute');
    return null;
  }
}
