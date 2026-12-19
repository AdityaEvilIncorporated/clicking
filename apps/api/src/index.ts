import { createDb } from '@clinic-os/db';
import {
  createDbEntitlements,
  createStaticEntitlements,
  type DockEnv,
  type DockServerModule,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import { createDockApi } from '@clinic-os/station/server';
import { Hono, type MiddlewareHandler } from 'hono';
import { serverDocks } from './docks.gen';

export interface CreateAppOptions {
  docks?: readonly DockServerModule[];
  entitlements?: EntitlementSource;
  /** Sets c.var.clinic. The real one is Better Auth (T-009); tests inject their own. */
  auth?: MiddlewareHandler<DockEnv>;
  /** clinic_app's connection URL. Defaults to process.env.DATABASE_URL where `process` exists. */
  databaseUrl?: string;
}

/**
 * Builds the API. Without DATABASE_URL (clinic_app's URL) every dock is off: entitlements fail
 * closed. No auth middleware exists until T-009, so dock routes answer 401 until then.
 */
export function createApp(opts: CreateAppOptions = {}): Hono<DockEnv> {
  const app = new Hono<DockEnv>();
  app.get('/', (c) => c.json({ ok: true, service: 'api', message: 'Hello from api' }));
  app.get('/health', (c) => c.json({ ok: true }));

  if (opts.auth) app.use('/api/*', opts.auth);
  const databaseUrl =
    opts.databaseUrl ?? (typeof process !== 'undefined' ? process.env.DATABASE_URL : undefined);
  const handle = !opts.entitlements && databaseUrl ? createDb(databaseUrl) : null;
  const entitlements =
    opts.entitlements ??
    (handle ? createDbEntitlements(handle.db) : createStaticEntitlements({ enabled: [] }));
  app.route(
    '/',
    createDockApi({
      docks: opts.docks ?? serverDocks,
      entitlements,
      ...(handle ? { db: handle.db } : {}),
    }),
  );
  return app;
}

export const app = createApp();

export default app;
