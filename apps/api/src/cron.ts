import {
  createSqlSweepAudit,
  runSweep,
  type SweepAudit,
  type SweepResult,
} from '@clinic-os/dock-ambient-scribe/api';
import type { Tx } from '@clinic-os/db/client';
import {
  createGcsStorageFromEnv,
  createPostgresAudioSweeper,
  type ObjectStorage,
} from '@clinic-os/station/storage';
import { withRequestDb, type WaitUntil } from './db';
import type { Env } from './env';

/*
 * Workers Cron entry (wrangler.jsonc: "* * * * *"). Today it runs one job: the ambient-scribe
 * audio sweeper (T-020, AGENTS A1.3), which deletes consultation audio 3 min after Finish or
 * 4 min after the browser's last contact, and audits each wipe in the patient DB.
 *
 * It sweeps every audio store that is configured:
 *   - GCS asia-south1 (GCP_SA_KEY_JSON + GCS_BUCKET);
 *   - the Postgres storage fallback (D-031, T-029) in the shared patient DB, through
 *     createPostgresAudioSweeper (STORAGE_SWEEPER_DATABASE_URL + CLINIC_DB_ENCRYPTION_KEY).
 * Audits go over the same STORAGE_SWEEPER_DATABASE_URL login (role clinic_storage_sweeper: no
 * ciphertext reads, EXECUTE on dk_ambient_scribe_record_sweep), never clinic_app. Without the DB
 * the GCS sweep still deletes the audio and keeps a marker so the audit is written on a later
 * run. Logs carry counts only, never ids.
 */

export interface ScheduledDeps {
  /** Tests inject memory storage in place of GCS; default is GCS asia-south1 from the secrets. */
  storage?: ObjectStorage;
  now?: () => number;
}

const noDatabase: SweepAudit = { recordSweep: () => Promise.reject(new Error('no database')) };

const sum = (rs: SweepResult[]): SweepResult =>
  rs.reduce(
    (a, r) => {
      for (const k of Object.keys(a) as (keyof SweepResult)[]) a[k] += r[k];
      return a;
    },
    { wiped: 0, objects: 0, pending: 0, auditErrors: 0, auditRefused: 0, deferred: 0, strays: 0 },
  );

export async function runScheduled(env: Env, ctx: WaitUntil | undefined, deps: ScheduledDeps = {}) {
  let gcs: ObjectStorage | null = deps.storage ?? null;
  if (!gcs && env.GCS_BUCKET) {
    try {
      gcs = createGcsStorageFromEnv(env);
    } catch {
      console.error('scribe sweeper: GCS is half configured (GCP_SA_KEY_JSON, GCS_BUCKET)');
    }
  }
  const url = env.STORAGE_SWEEPER_DATABASE_URL;
  const key = env.CLINIC_DB_ENCRYPTION_KEY;
  if (!gcs && !(url && key)) {
    console.error(
      'scribe sweeper: no audio storage configured (GCS, or STORAGE_SWEEPER_DATABASE_URL + CLINIC_DB_ENCRYPTION_KEY)',
    );
    return null;
  }
  const now = deps.now ?? Date.now;

  try {
    const result = url
      ? await withRequestDb(url, ctx, async ({ db }) => {
          const audit = createSqlSweepAudit(() => Promise.resolve(db));
          const runs: SweepResult[] = [];
          if (gcs) runs.push(await runSweep({ storage: gcs, now, audit }));
          if (key) {
            const pg = createPostgresAudioSweeper({
              run: <T>(fn: (tx: Tx) => Promise<T>) => db.transaction(fn),
              encryptionKey: key,
            });
            runs.push(await runSweep({ storage: pg, now, audit }));
          }
          return sum(runs);
        })
      : await runSweep({ storage: gcs as ObjectStorage, now, audit: noDatabase });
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
    // Storage errors carry HTTP status / SQLSTATE only (T-015, T-029); still, print only the fact.
    console.error('scribe sweeper: run failed; retrying next minute');
    return null;
  }
}
