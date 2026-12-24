import { inOneMessage, type ClinicContext, type Db, type Row } from '@clinic-os/db/client';
import {
  createDbEntitlements,
  meterPeriodStart,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import { EntitlementSchema, type DockManifest, type Entitlement } from '@clinic-os/schemas';
import { sql, type SQL } from 'drizzle-orm';

/*
 * A call's features and usage in one query (T-117), sent together with the session's reads. The
 * rules are those of dock-sdk's createDbEntitlements, which stays the source for everything that
 * was not read ahead: app.has_dock() decides, limits come from the clinic's own deal, usage from
 * this IST month. entitlements.db.test.ts holds the two against each other.
 */

/** Runs as the user in the clinic. `dockIds` come from the manifests, never from a request. */
export const entitlementsQuery = (clinicId: string, dockIds: readonly string[]): SQL => sql`
  SELECT d.dock_id,
         app.has_dock(${clinicId}::uuid, d.dock_id) AS enabled,
         o.source AS override_source,
         o.expires_at AS override_expires,
         f.limits AS meter_limits,
         (SELECT jsonb_object_agg(u.meter_key, u.used) FROM usage_meters u
           WHERE u.clinic_id = ${clinicId}::uuid AND u.dock_id = d.dock_id
             AND u.period_start = ${meterPeriodStart()}::date) AS used
    FROM unnest(ARRAY[${sql.join(
      dockIds.map((id) => sql`${id}`),
      sql`, `,
    )}]::text[]) AS d (dock_id)
    LEFT JOIN clinic_dock_overrides o
      ON o.clinic_id = ${clinicId}::uuid AND o.dock_id = d.dock_id
     AND (o.expires_at IS NULL OR o.expires_at > now())
    LEFT JOIN app.clinic_deal_features(${clinicId}::uuid) f ON f.dock_id = d.dock_id`;

interface EntitlementRow {
  dock_id: string;
  enabled: boolean;
  override_source: 'override' | 'trial' | null;
  override_expires: string | null;
  meter_limits: Record<string, number | null> | null;
  used: Record<string, number> | null;
}

export function toEntitlements(
  clinicId: string,
  manifests: readonly DockManifest[],
  rows: readonly Row[],
): Map<string, Entitlement> {
  const byDock = new Map((rows as unknown as EntitlementRow[]).map((r) => [r.dock_id, r]));
  return new Map(
    manifests.map((manifest) => {
      const row = byDock.get(manifest.id);
      const entitlement = EntitlementSchema.parse({
        clinic_id: clinicId,
        dock_id: manifest.id,
        enabled: row?.enabled === true,
        source: row?.override_source ?? 'plan',
        meters: manifest.meters.map((m) => {
          const limit = row?.meter_limits?.[m.key];
          return {
            key: m.key,
            period: 'month',
            limit:
              typeof limit === 'number' && Number.isInteger(limit) && limit >= 0 ? limit : null,
            used: Number(row?.used?.[m.key] ?? 0),
          };
        }),
        expires_at: row?.override_expires ? new Date(row.override_expires).toISOString() : null,
      });
      return [manifest.id, entitlement];
    }),
  );
}

/**
 * The entitlement source of ONE call. `known` is what was read ahead for `clinic`; anything else
 * is asked from the database. Never keep it after the call: a feature that is switched off, or a
 * member who is removed, must be refused by the next one.
 */
export function createCallEntitlements(
  control: Db,
  known?: {
    userId: string;
    clinicId: string;
    /** As the session read it in this call. */
    clinicName: string | null;
    entitlements: ReadonlyMap<string, Entitlement>;
  },
): EntitlementSource {
  const source = createDbEntitlements(control);
  const writer = createDbEntitlements(inOneMessage(control));
  const knownFor = (ctx: ClinicContext) =>
    known?.userId === ctx.userId && known.clinicId === ctx.clinicId ? known : undefined;
  return {
    async get(ctx, manifest) {
      return knownFor(ctx)?.entitlements.get(manifest.id) ?? source.get(ctx, manifest);
    },
    clinicName: (ctx) => knownFor(ctx)?.clinicName ?? source.clinicName?.(ctx) ?? null,
    recordUsage: (ctx, dockId, meterKey, amount) =>
      writer.recordUsage(ctx, dockId, meterKey, amount),
  };
}
