import {
  createDockRouter,
  enabledDockIds,
  worksFrontDesk,
  type DockAiProvider,
  type ClinicPerson,
  type DockEnv,
  type DockGoogleScribe,
  type ClinicTxRunner,
  type DockObjectStorage,
  type DockServerModule,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import type { Db } from '@clinic-os/db/client';
import { Hono } from 'hono';

export { createCallEntitlements, entitlementsQuery, toEntitlements } from './entitlements';

/*
 * Server ports of the station:
 *   GET /api/docks          the current clinic's enabled dock ids (drives sidebar + slots), the
 *                           person's role and whether they work at the front desk
 *   ALL /api/d/<dock>/*     each dock's router, behind requireDock() (port 3)
 * The auth middleware (T-009) must set c.var.clinic before these routes.
 */

export interface DockApiOptions {
  docks: readonly DockServerModule[];
  entitlements: EntitlementSource;
  /** The per-clinic patient DB router (T-018) for dock handlers (clinicTx). */
  clinicDb?: ClinicTxRunner;
  /** A single clinic_app patient DB handle instead of the router. Tests only. */
  db?: Db;
  /** Station-resolved object storage forwarded to dock handlers (T-033). */
  storage?: DockObjectStorage | null;
  /** Lazy resolver for the active AI scribe provider (IntegrationRegistry / env, T-033). */
  resolveAiProvider?: () => Promise<DockAiProvider>;
  /** The clinic's scribe gate, read on the request's control-plane connection (T-112). */
  scribeLive?: () => Promise<boolean>;
  /** Paid Google for this clinic (see DockVariables). */
  googleScribe?: () => Promise<DockGoogleScribe | null>;
  /** The clinic's owners and doctors by name (see DockVariables). */
  clinicPeople?: () => Promise<readonly ClinicPerson[]>;
}

export function createDockApi({
  docks,
  entitlements,
  clinicDb,
  db,
  storage,
  resolveAiProvider,
  scribeLive,
  googleScribe,
  clinicPeople,
}: DockApiOptions): Hono<DockEnv> {
  const ids = new Set<string>();
  for (const d of docks) {
    if (ids.has(d.manifest.id)) throw new Error(`dock ${d.manifest.id} registered twice`);
    ids.add(d.manifest.id);
    if (d.api && d.api.manifest.id !== d.manifest.id) {
      throw new Error(`dock ${d.manifest.id} exports the API of ${d.api.manifest.id}`);
    }
  }
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('entitlements', entitlements);
    if (clinicDb) c.set('clinicDb', clinicDb);
    if (db) c.set('db', db);
    if (storage !== undefined) c.set('storage', storage);
    if (resolveAiProvider) c.set('resolveAiProvider', resolveAiProvider);
    if (scribeLive) c.set('scribeLive', scribeLive);
    if (googleScribe) c.set('googleScribe', googleScribe);
    if (clinicPeople) c.set('clinicPeople', clinicPeople);
    await next();
  });

  app.get('/api/docks', async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const enabled = await enabledDockIds(
      entitlements,
      ctx,
      docks.map((d) => d.manifest),
    );
    // The role and the front desk pick the menu. Every route still decides for itself.
    const role = c.get('role');
    const front_desk = await worksFrontDesk({ ...ctx, role }, async (fn) => {
      if (!clinicDb) throw new Error('no patient database');
      return clinicDb.withClinic(ctx, fn);
    });
    return c.json({ enabled, role: role ?? null, front_desk });
  });

  for (const d of docks) {
    if (d.api) app.route(`/api/d/${d.manifest.id}`, createDockRouter(d.api, entitlements));
  }
  return app;
}
