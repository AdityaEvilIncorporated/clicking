import {
  createDockRouter,
  enabledDockIds,
  type DockEnv,
  type DockServerModule,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import type { Db } from '@clinic-os/db/client';
import { Hono } from 'hono';

/*
 * Server ports of the station:
 *   GET /api/docks          the current clinic's enabled dock ids (drives sidebar + slots)
 *   ALL /api/d/<dock>/*     each dock's router, behind requireDock() (port 3)
 * The auth middleware (T-009) must set c.var.clinic before these routes.
 */

export interface DockApiOptions {
  docks: readonly DockServerModule[];
  entitlements: EntitlementSource;
  /** clinic_app database handle for dock handlers (clinicTx). Optional in tests. */
  db?: Db;
}

export function createDockApi({ docks, entitlements, db }: DockApiOptions): Hono<DockEnv> {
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
    if (db) c.set('db', db);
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
    return c.json({ enabled });
  });

  for (const d of docks) {
    if (d.api) app.route(`/api/d/${d.manifest.id}`, createDockRouter(d.api, entitlements));
  }
  return app;
}
