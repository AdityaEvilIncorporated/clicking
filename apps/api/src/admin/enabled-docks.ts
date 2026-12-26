// Works out which docks a clinic has on now: its deal plus any overrides that have not expired.
import type { Tx } from '@clinic-os/db/client';
import { liveDealFeatures } from '@clinic-os/db/deals';
import { clinicDockOverrides, clinicSubscriptions } from '@clinic-os/db/schema';
import { evaluateClinicAccess } from '@clinic-os/station/auth';
import { desc, eq } from 'drizzle-orm';

export async function resolveClinicEnabledDocks(tx: Tx, clinicId: string): Promise<string[]> {
  const now = new Date();
  const [sub] = await tx
    .select({
      status: clinicSubscriptions.status,
      ends_at: clinicSubscriptions.ends_at,
      notice_sent_at: clinicSubscriptions.notice_sent_at,
      notice_note: clinicSubscriptions.notice_note,
    })
    .from(clinicSubscriptions)
    .where(eq(clinicSubscriptions.clinic_id, clinicId))
    .orderBy(desc(clinicSubscriptions.created_at), desc(clinicSubscriptions.id))
    .limit(1);
  if (sub && evaluateClinicAccess(sub, now).kind === 'blocked') {
    return [];
  }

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
