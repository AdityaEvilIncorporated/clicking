import { withClinic, type Db } from '@clinic-os/db/client';
import { EntitlementSchema, type DockManifest, type Entitlement } from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import { meterPeriodStart, type ClinicContext, type EntitlementSource } from '../entitlements';

/*
 * The production EntitlementSource. Runs as clinic_app inside withClinic(), so RLS applies:
 *   - `enabled` is exactly app.has_dock(clinic, dock): the same function the dk_<dock>_* RLS
 *     policies use, so the API and the database can never disagree.
 *   - limits come from the live subscription's plan_docks.meter_limits (a key that isn't listed
 *     there is unlimited), usage from usage_meters for this IST month.
 * No plan names anywhere: plans are rows, not code (AGENTS A1.2).
 */

interface Row extends Record<string, unknown> {
  enabled: boolean;
  override_source: 'override' | 'trial' | null;
  override_expires: string | null;
  meter_limits: Record<string, number | null> | null;
}

const asIso = (v: unknown): string | null =>
  v === null || v === undefined ? null : new Date(v as string).toISOString();

export function createDbEntitlements(db: Db): EntitlementSource {
  return {
    async get(ctx: ClinicContext, manifest: DockManifest): Promise<Entitlement> {
      return withClinic(db, ctx, async (tx) => {
        const rows = await tx.execute<Row>(sql`
          SELECT app.has_dock(${ctx.clinicId}::uuid, ${manifest.id}) AS enabled,
                 o.source AS override_source,
                 o.expires_at AS override_expires,
                 (SELECT pd.meter_limits
                    FROM clinic_subscriptions s
                    JOIN plan_docks pd ON pd.plan_id = s.plan_id AND pd.dock_id = ${manifest.id}
                   WHERE s.clinic_id = ${ctx.clinicId}::uuid
                     AND s.status IN ('trialing', 'active')
                     AND s.starts_at <= now()
                     AND (s.ends_at IS NULL OR s.ends_at > now())
                   LIMIT 1) AS meter_limits
            FROM (SELECT 1) AS one
            LEFT JOIN clinic_dock_overrides o
              ON o.clinic_id = ${ctx.clinicId}::uuid AND o.dock_id = ${manifest.id}
             AND (o.expires_at IS NULL OR o.expires_at > now())`);
        const row = rows[0];
        const used = new Map<string, number>();
        if (manifest.meters.length > 0) {
          const usage = await tx.execute<{ meter_key: string; used: number }>(sql`
            SELECT meter_key, used FROM usage_meters
             WHERE clinic_id = ${ctx.clinicId}::uuid AND dock_id = ${manifest.id}
               AND period_start = ${meterPeriodStart()}::date`);
          for (const u of usage) used.set(u.meter_key, Number(u.used));
        }
        const limits = row?.meter_limits ?? {};
        return EntitlementSchema.parse({
          clinic_id: ctx.clinicId,
          dock_id: manifest.id,
          enabled: row?.enabled === true,
          source: row?.override_source ?? 'plan',
          meters: manifest.meters.map((m) => {
            const limit = limits[m.key];
            return {
              key: m.key,
              period: 'month',
              limit:
                typeof limit === 'number' && Number.isInteger(limit) && limit >= 0 ? limit : null,
              used: used.get(m.key) ?? 0,
            };
          }),
          expires_at: asIso(row?.override_expires),
        });
      });
    },

    async recordUsage(ctx, dockId, meterKey, amount) {
      if (!Number.isInteger(amount) || amount < 1) throw new RangeError('amount must be >= 1');
      await withClinic(db, ctx, async (tx) => {
        await tx.execute(sql`
          INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
          VALUES (${ctx.clinicId}::uuid, ${dockId}, ${meterKey}, ${meterPeriodStart()}::date, ${amount})
          ON CONFLICT (clinic_id, dock_id, meter_key, period_start)
          DO UPDATE SET used = usage_meters.used + EXCLUDED.used, updated_at = now()`);
      });
    },
  };
}
