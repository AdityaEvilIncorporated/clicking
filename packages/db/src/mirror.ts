// Mirror refresh: control plane → patient DB (D-024, T-018). Worker-safe (no node: imports).
//
// RLS in a patient DB reads two mirrors of control-plane decisions: clinic_docks_cache (enabled
// docks) and clinic_members_cache (active members). They are refreshed
//   1. per request, by the router's freshness check (stale version or refresh_after passed), and
//   2. in the background, by syncPendingClinics() draining the control plane's
//      clinic_sync_state queue (bumped by triggers in the same transaction as the change).
// Each snapshot is HMAC-signed here and verified by app.apply_clinic_mirror() in SQL.
import { sql } from 'drizzle-orm';
import { withClinic, type ClinicContext, type Db } from './client';
import { signMirrorPayload, type ClinicDbKeys } from './crypto';

/** What app.mirror_snapshot() returns (ids and roles only, no PHI). */
export interface MirrorSnapshot {
  v: 1;
  clinic_id: string;
  version: number;
  snapshot_at: string;
  refresh_after: string | null;
  docks: { dock_id: string; expires_at: string | null }[];
  members: { user_id: string; role: string }[];
}

type Row = Record<string, unknown>;

/**
 * Reads a clinic's snapshot from the control plane.
 * With `ctx` (the API, as clinic_app): only the caller's current clinic, else null.
 * Without (the sync worker, connected as clinic_sync): any clinic.
 */
export async function takeMirrorSnapshot(
  control: Db,
  clinicId: string,
  ctx?: ClinicContext,
): Promise<MirrorSnapshot | null> {
  const rows = ctx
    ? await withClinic(control, ctx, (tx) =>
        tx.execute<Row>(sql`SELECT app.clinic_mirror_snapshot(${clinicId}::uuid) AS s`),
      )
    : await control.execute<Row>(sql`SELECT app.mirror_snapshot(${clinicId}::uuid) AS s`);
  const s = rows[0]?.s;
  return s && typeof s === 'object' ? (s as MirrorSnapshot) : null;
}

/**
 * Signs and applies a snapshot to a patient DB (any role with EXECUTE, normally clinic_app).
 * Returns true if applied, false if the DB already had this or a newer snapshot.
 */
export async function applyMirrorSnapshot(
  patient: Db,
  keys: ClinicDbKeys,
  snapshot: MirrorSnapshot,
): Promise<boolean> {
  const payload = JSON.stringify(snapshot);
  const signature = await signMirrorPayload(keys, payload);
  const rows = await patient.execute<Row>(
    sql`SELECT app.apply_clinic_mirror(${payload}, ${signature}) AS applied`,
  );
  return rows[0]?.applied === true;
}

/** The mirror state a patient DB holds for a clinic (null = clinic not registered there yet). */
export async function readMirrorVersion(
  patient: Db,
  clinicId: string,
): Promise<{ version: number; refreshAfter: Date | null } | null> {
  const rows = await patient.execute<Row>(
    sql`SELECT version, refresh_after FROM app.clinic_mirror_version(${clinicId}::uuid)`,
  );
  const r = rows[0];
  if (!r) return null;
  return {
    version: Number(r.version),
    refreshAfter: r.refresh_after ? new Date(r.refresh_after as string) : null,
  };
}

/** True when the patient DB's mirror must be refreshed before serving this clinic. */
export function mirrorIsStale(
  held: { version: number; refreshAfter: Date | null } | null,
  controlVersion: number,
  now = new Date(),
): boolean {
  if (!held) return true;
  if (held.version < controlVersion) return true;
  return held.refreshAfter !== null && held.refreshAfter.getTime() <= now.getTime();
}

export interface SyncResult {
  claimed: number;
  synced: number;
  failed: number;
}

/** Error class and code only (no message: it could carry a URL or data). */
function errorTag(err: unknown): string {
  const e = err as { name?: unknown; code?: unknown };
  const name = typeof e?.name === 'string' ? e.name : 'Error';
  const code = typeof e?.code === 'string' ? `:${e.code}` : '';
  return `${name}${code}`.slice(0, 200);
}

/**
 * Drains the control plane's mirror queue: for each clinic whose version moved, take a snapshot,
 * apply it to the clinic's patient DB, and mark it synced. `control` must be connected as
 * clinic_sync. Safe to run from several workers (FOR UPDATE SKIP LOCKED). Failures back off.
 */
export async function syncPendingClinics(opts: {
  control: Db;
  keys: ClinicDbKeys;
  /** Resolves a clinic's patient DB (router.getClinicDb). */
  patientDb: (clinicId: string) => Promise<Db>;
  batchSize?: number;
}): Promise<SyncResult> {
  const result: SyncResult = { claimed: 0, synced: 0, failed: 0 };
  await opts.control.transaction(async (tx) => {
    const due = await tx.execute<Row>(sql`
      SELECT clinic_id, version, attempts FROM clinic_sync_state
       WHERE synced_version < version AND next_attempt_at <= now()
       ORDER BY next_attempt_at
       LIMIT ${opts.batchSize ?? 50}
       FOR UPDATE SKIP LOCKED`);
    result.claimed = due.length;
    for (const row of due) {
      const clinicId = String(row.clinic_id);
      try {
        // A savepoint per clinic: one failure can't abort the batch's transaction.
        await tx.transaction(async (sp) => {
          const rows = await sp.execute<Row>(
            sql`SELECT app.mirror_snapshot(${clinicId}::uuid) AS s`,
          );
          const snapshot = rows[0]?.s as MirrorSnapshot | undefined;
          if (!snapshot) throw new Error('clinic has no snapshot');
          await applyMirrorSnapshot(await opts.patientDb(clinicId), opts.keys, snapshot);
          await sp.execute(sql`
            UPDATE clinic_sync_state
               SET synced_version = ${snapshot.version}, synced_at = now(), attempts = 0, last_error = NULL
             WHERE clinic_id = ${clinicId}::uuid`);
        });
        result.synced += 1;
      } catch (err) {
        const attempts = Number(row.attempts) + 1;
        await tx.execute(sql`
          UPDATE clinic_sync_state
             SET attempts = ${attempts}, last_error = ${errorTag(err)},
                 next_attempt_at = now() + make_interval(secs => ${Math.min(2 ** attempts, 3600)})
           WHERE clinic_id = ${clinicId}::uuid`);
        result.failed += 1;
      }
    }
  });
  return result;
}
