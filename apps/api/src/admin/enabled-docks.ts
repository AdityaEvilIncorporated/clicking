// Works out which docks a clinic has on now: its plan plus any overrides that have not expired.
import { withUser } from '@clinic-os/db/client';
import { clinicDockOverrides, clinicSubscriptions, planDocks } from '@clinic-os/db/schema';
import { desc, eq } from 'drizzle-orm';

export async function resolveClinicEnabledDocks(
  tx: Parameters<Parameters<typeof withUser>[2]>[0],
  clinicId: string,
): Promise<string[]> {
  const now = new Date();
  const [sub] = await tx
    .select({
      plan_id: clinicSubscriptions.plan_id,
      status: clinicSubscriptions.status,
      starts_at: clinicSubscriptions.starts_at,
      ends_at: clinicSubscriptions.ends_at,
    })
    .from(clinicSubscriptions)
    .where(eq(clinicSubscriptions.clinic_id, clinicId))
    .orderBy(desc(clinicSubscriptions.created_at))
    .limit(1);

  const planDockIds =
    sub &&
    (sub.status === 'active' || sub.status === 'trialing') &&
    new Date(sub.starts_at) <= now &&
    (!sub.ends_at || new Date(sub.ends_at) > now)
      ? (
          await tx
            .select({ dock_id: planDocks.dock_id })
            .from(planDocks)
            .where(eq(planDocks.plan_id, sub.plan_id))
        ).map((r) => r.dock_id)
      : [];

  const overrides = await tx
    .select({
      dock_id: clinicDockOverrides.dock_id,
      enabled: clinicDockOverrides.enabled,
      expires_at: clinicDockOverrides.expires_at,
    })
    .from(clinicDockOverrides)
    .where(eq(clinicDockOverrides.clinic_id, clinicId));

  const set = new Set(planDockIds);
  for (const ov of overrides) {
    if (ov.expires_at && new Date(ov.expires_at) <= now) continue;
    if (ov.enabled) set.add(ov.dock_id);
    else set.delete(ov.dock_id);
  }
  return [...set].sort();
}
