import { EntitlementSchema, type DockManifest, type Entitlement } from '@clinic-os/schemas';

/*
 * Entitlements: the ONLY way app code learns whether a clinic may use a dock (AGENTS A1.2).
 * Nobody branches on plan names. The database decides (app.has_dock(): the clinic's
 * own deal and clinic_dock_overrides); this module asks it through an EntitlementSource.
 */

/** Who is asking: the signed-in user acting in one clinic (set by the auth middleware, T-009). */
export interface ClinicContext {
  userId: string;
  clinicId: string;
}

export interface EntitlementSource {
  /** Resolved entitlement (enabled flag + meters) for one clinic and dock. */
  get(ctx: ClinicContext, manifest: DockManifest): Promise<Entitlement>;
  /** Adds `amount` to this month's usage of one meter. */
  recordUsage(ctx: ClinicContext, dockId: string, meterKey: string, amount: number): Promise<void>;
  /**
   * The clinic's name, as read by the last `get` for it (requireDock calls that on every request,
   * so this costs no query). null when this source doesn't know it.
   */
  clinicName?(ctx: ClinicContext): string | null;
}

export interface MeterStatus {
  key: string;
  limit: number | null;
  used: number;
  /** null = unlimited. */
  remaining: number | null;
  allowed: boolean;
}

/**
 * Pure meter check. A meter the entitlement doesn't list is treated as exhausted (fail closed):
 * a dock can only consume meters it declared in its manifest.
 */
export function meterStatus(entitlement: Entitlement, key: string, amount = 1): MeterStatus {
  const m = entitlement.meters.find((x) => x.key === key);
  if (!m || !entitlement.enabled) {
    return { key, limit: 0, used: m?.used ?? 0, remaining: 0, allowed: false };
  }
  if (m.limit === null) return { key, limit: null, used: m.used, remaining: null, allowed: true };
  const remaining = Math.max(0, m.limit - m.used);
  return { key, limit: m.limit, used: m.used, remaining, allowed: remaining >= amount };
}

/** First day (YYYY-MM-01) of the current billing month in IST, matching usage_meters.period_start. */
export function meterPeriodStart(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

export interface StaticEntitlementOptions {
  /** Docks switched on. Everything else is off. */
  enabled: Iterable<string>;
  /** Optional monthly limits per dock and meter key (null = unlimited; default unlimited). */
  limits?: Record<string, Record<string, number | null>>;
}

/**
 * In-memory source for tests, the dock matrix and local previews. Same contract as the database
 * source, so code under test can't tell the difference.
 */
export function createStaticEntitlements(opts: StaticEntitlementOptions): EntitlementSource & {
  usage: Map<string, number>;
} {
  const enabled = new Set(opts.enabled);
  const usage = new Map<string, number>();
  const k = (ctx: ClinicContext, dock: string, key: string) => `${ctx.clinicId}|${dock}|${key}`;
  return {
    usage,
    async get(ctx, manifest) {
      return EntitlementSchema.parse({
        clinic_id: ctx.clinicId,
        dock_id: manifest.id,
        enabled: enabled.has(manifest.id),
        source: 'override',
        meters: manifest.meters.map((m) => ({
          key: m.key,
          period: 'month',
          limit: opts.limits?.[manifest.id]?.[m.key] ?? null,
          used: usage.get(k(ctx, manifest.id, m.key)) ?? 0,
        })),
        expires_at: null,
      });
    },
    async recordUsage(ctx, dockId, meterKey, amount) {
      const key = k(ctx, dockId, meterKey);
      usage.set(key, (usage.get(key) ?? 0) + amount);
    },
  };
}

/** The ids of the docks a clinic has, out of `manifests`. */
export async function enabledDockIds(
  source: EntitlementSource,
  ctx: ClinicContext,
  manifests: readonly DockManifest[],
): Promise<string[]> {
  const all = await Promise.all(manifests.map((m) => source.get(ctx, m)));
  return all.filter((e) => e.enabled).map((e) => e.dock_id);
}
