// Works out which docks a clinic has on now: its deal plus any overrides that have not expired.
import type { Tx } from '@clinic-os/db/client';
import { liveDealFeatures } from '@clinic-os/db/deals';
import { clinicDockOverrides } from '@clinic-os/db/schema';
import { eq } from 'drizzle-orm';

export async function resolveClinicEnabledDocks(tx: Tx, clinicId: string): Promise<string[]> {
  const now = new Date();
  const overrides = await tx
    .select({
      dock_id: clinicDockOverrides.dock_id,
      enabled: clinicDockOverrides.enabled,
      expires_at: clinicDockOverrides.expires_at,
    })
    .from(clinicDockOverrides)
    .where(eq(clinicDockOverrides.clinic_id, clinicId));

  const set = new Set((await liveDealFeatures(tx, clinicId)).keys());
  for (const ov of overrides) {
    if (ov.expires_at && new Date(ov.expires_at) <= now) continue;
    if (ov.enabled) set.add(ov.dock_id);
    else set.delete(ov.dock_id);
  }
  return [...set].sort();
}
