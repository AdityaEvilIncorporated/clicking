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
import { withRequestDbs, type WaitUntil } from './db';
import { serverDocks } from './docks.gen';
import { runScheduled } from './cron';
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
  /** Database URLs/key (tests). Default: the Worker's bindings, read per request (T-018). */
  databases?: {
    controlUrl: string;
    defaultPatientUrl: string;
    encryptionKey: string;
  };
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
 * clinic_app connections (withRequestDbs: control plane + the clinic's patient DB through the
 * T-018 router) and closes them after the response. Without a control-plane URL every dock is
 * off (entitlements fail closed). No auth middleware exists until T-009, so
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
    clinicDb?: Parameters<typeof createDockApi>[0]['clinicDb'],
  ): Hono<DockEnv> => {
    const sub = new Hono<DockEnv>();
    sub.use('*', async (c, next) => {
      if (clinic) c.set('clinic', clinic);
      await next();
    });
    sub.route('/', createDockApi({ docks, entitlements, ...(clinicDb ? { clinicDb } : {}) }));
    return sub;
  };

  app.all('/api/*', async (c) => {
    const clinic = c.get('clinic');
    // Dock handlers see the Worker bindings (c.env) and executionCtx of the outer request, e.g.
    // ambient-scribe's GCS_BUCKET / AI_MODE (T-020). Bindings never include patient data.
    const ctx = waitUntilOf(c);
    const forward = (sub: Hono<DockEnv>) =>
      sub.fetch(c.req.raw, c.env, ctx as unknown as Parameters<Hono['fetch']>[2]);
    if (opts.entitlements) return forward(dockApp(clinic, opts.entitlements));
    const urls = {
      control: opts.databases?.controlUrl ?? c.env?.CONTROL_DATABASE_URL,
      defaultPatient: opts.databases?.defaultPatientUrl ?? c.env?.DEFAULT_PATIENT_DATABASE_URL,
      encryptionKey: opts.databases?.encryptionKey ?? c.env?.CLINIC_DB_ENCRYPTION_KEY,
    };
    if (!urls.control) {
      return forward(dockApp(clinic, createStaticEntitlements({ enabled: [] })));
    }
    return withRequestDbs(urls, ctx, async ({ control, clinicDb }) =>
      forward(dockApp(clinic, createDbEntitlements(control.db), clinicDb)),
    );
  });
  return app;
}

export const app = createApp();

/**
 * The Worker module: fetch = the Hono app, scheduled = Workers Cron (wrangler.jsonc `triggers`).
 * The every-minute cron runs the ambient-scribe audio sweeper (T-020, AGENTS A1.3).
 */
const worker = {
  fetch: app.fetch,
  scheduled(_controller: unknown, env: Env, ctx: WaitUntil): void {
    ctx.waitUntil(runScheduled(env, ctx));
  },
};

export default worker;
export type { Env } from './env';
export { runScheduled } from './cron';
export { withRequestDb, withRequestDbs } from './db';
