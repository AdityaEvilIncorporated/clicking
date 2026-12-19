import {
  createDbEntitlements,
  createStaticEntitlements,
  type DockEnv,
  type DockServerModule,
  type DockVariables,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import { createDockApi } from '@clinic-os/station/server';
import { Hono, type MiddlewareHandler } from 'hono';
import { withRequestDb, type WaitUntil } from './db';
import { serverDocks } from './docks.gen';
import type { Env } from './env';

// API on Cloudflare Workers (T-015, D-018). `app.fetch` is the Worker's fetch handler; tests
// call `app.request` directly. Runtime-agnostic Hono, so it still runs anywhere fetch does.

export interface ApiEnv {
  Bindings: Env;
  Variables: DockVariables;
}

export interface CreateAppOptions {
  docks?: readonly DockServerModule[];
  /** Fixed entitlements (tests). Without it, entitlements come from the database. */
  entitlements?: EntitlementSource;
  /** Sets c.var.clinic. The real one is Better Auth (T-009); tests inject their own. */
  auth?: MiddlewareHandler<DockEnv>;
  /** clinic_app's connection URL. Defaults to the Worker's DATABASE_URL binding per request. */
  databaseUrl?: string;
}

/** The executionCtx when there is one (workerd); `app.request` in tests has none. */
function waitUntilOf(c: { executionCtx: WaitUntil }): WaitUntil | undefined {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

/**
 * Builds the API. Dock routes run on a per-request sub-app: Workers can't share a database
 * socket between requests, so each /api request that needs the database opens its own
 * clinic_app connection (withRequestDb) and closes it after the response. Without a database
 * URL every dock is off (entitlements fail closed). No auth middleware exists until T-009, so
 * dock routes answer 401 until then.
 */
export function createApp(opts: CreateAppOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const docks = opts.docks ?? serverDocks;
  app.get('/', (c) => c.json({ ok: true, service: 'api', message: 'Hello from api' }));
  app.get('/health', (c) => c.json({ ok: true }));

  if (opts.auth) app.use('/api/*', opts.auth as unknown as MiddlewareHandler<ApiEnv>);

  const dockApp = (
    clinic: DockVariables['clinic'],
    entitlements: EntitlementSource,
    db?: Parameters<typeof createDockApi>[0]['db'],
  ): Hono<DockEnv> => {
    const sub = new Hono<DockEnv>();
    sub.use('*', async (c, next) => {
      if (clinic) c.set('clinic', clinic);
      await next();
    });
    sub.route('/', createDockApi({ docks, entitlements, ...(db ? { db } : {}) }));
    return sub;
  };

  app.all('/api/*', async (c) => {
    const clinic = c.get('clinic');
    if (opts.entitlements) return dockApp(clinic, opts.entitlements).fetch(c.req.raw);
    const databaseUrl = opts.databaseUrl ?? c.env?.DATABASE_URL;
    if (!databaseUrl) {
      return dockApp(clinic, createStaticEntitlements({ enabled: [] })).fetch(c.req.raw);
    }
    return withRequestDb(databaseUrl, waitUntilOf(c), ({ db }) =>
      Promise.resolve(dockApp(clinic, createDbEntitlements(db), db).fetch(c.req.raw)),
    );
  });
  return app;
}

export const app = createApp();

export default app;
export type { Env } from './env';
export { withRequestDb } from './db';
