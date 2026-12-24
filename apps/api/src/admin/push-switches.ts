import type { Tx } from '@clinic-os/db/client';
import { importClinicDbKeys } from '@clinic-os/db/crypto';
import { applyMirrorSnapshot, type MirrorSnapshot } from '@clinic-os/db/mirror';
import { ClinicDbError } from '@clinic-os/db/router';
import { sql } from 'drizzle-orm';
import { SwitchNotSentError, type AdminDeps, type C } from './shared';

/**
 * Sends a clinic's feature list to its patient database, which is what the public pages read
 * (T-056). Call this before opening the control transaction, then run the returned function inside
 * it, after the change: if the clinic's database can't be reached, the change is rolled back.
 */
export async function switchSender(
  c: C,
  deps: AdminDeps,
  clinicId: string,
): Promise<(tx: Tx) => Promise<void>> {
  const nothing = async () => undefined;
  const dbs = c.get('dbs');
  if (!dbs?.clinicDb) return nothing;
  const patient = await dbs.clinicDb.getClinicDb(clinicId).catch((err: unknown) => {
    // An unknown clinic is for the route to answer.
    if (err instanceof ClinicDbError && err.code === 'clinic_not_found') return null;
    throw new SwitchNotSentError();
  });
  if (!patient) return nothing;

  return async (tx) => {
    const rows = await tx.execute<{ s: MirrorSnapshot | null }>(
      sql`SELECT app.admin_mirror_snapshot(${clinicId}::uuid) AS s`,
    );
    const snapshot = rows[0]?.s;
    if (!snapshot) return;
    try {
      const key = deps.getEncryptionKey(c);
      if (!key) throw new SwitchNotSentError();
      await applyMirrorSnapshot(patient, await importClinicDbKeys(key), snapshot);
    } catch {
      throw new SwitchNotSentError();
    }
  };
}
