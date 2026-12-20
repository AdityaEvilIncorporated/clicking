import { ClinicDbError } from '@clinic-os/db/router';
import {
  createDbEntitlements,
  createStaticEntitlements,
  type DockEnv,
  type DockServerModule,
  type DockVariables,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import {
  createDbOutboxStore,
  createRealtimeBroker,
  createSseResponse,
  selectRealtimeKind,
  type RealtimeBroker,
} from '@clinic-os/station/realtime';
import { createDockApi } from '@clinic-os/station/server';
import { Hono, type MiddlewareHandler } from 'hono';
import { withRequestDbs, type WaitUntil } from './db';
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
  /** Database URLs/key (tests). Default: the Worker's bindings, read per request (T-018). */
  databases?: {
    controlUrl: string;
    defaultPatientUrl: string;
    encryptionKey: string;
  };
  /** Optional realtime broker override for tests. */
  realtime?: RealtimeBroker;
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

  app.get('/api/realtime/stream', async (c) => {
    const clinic = c.get('clinic');
    if (!clinic) return c.json({ error: 'unauthenticated' }, 401);
    const lastEventId = c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? null;

    if (opts.realtime) {
      return createSseResponse(opts.realtime, clinic.clinicId, {
        lastEventId,
        signal: c.req.raw.signal,
      });
    }

    const urls = {
      control: opts.databases?.controlUrl ?? c.env?.CONTROL_DATABASE_URL,
      defaultPatient: opts.databases?.defaultPatientUrl ?? c.env?.DEFAULT_PATIENT_DATABASE_URL,
      encryptionKey: opts.databases?.encryptionKey ?? c.env?.CLINIC_DB_ENCRYPTION_KEY,
    };
    const hasPostgres = Boolean(urls.control && urls.defaultPatient && urls.encryptionKey);
    if (hasPostgres) {
      try {
        await withRequestDbs(urls, waitUntilOf(c), ({ clinicDb }) => clinicDb.ensureFresh(clinic));
      } catch (err) {
        if (err instanceof ClinicDbError) {
          const status = err.code === 'invalid_clinic_id' ? 400 : 403;
          return c.json({ error: err.code }, status);
        }
        throw err;
      }
    }

    const env = c.env ?? {};
    const kind = selectRealtimeKind(env, hasPostgres);
    const postgresStore =
      kind === 'postgres' && hasPostgres
        ? createDbOutboxStore((clinicId, fn) =>
            withRequestDbs(urls, undefined, ({ clinicDb }) =>
              clinicDb.withClinic({ userId: clinic.userId, clinicId }, fn),
            ),
          )
        : undefined;

    const broker = createRealtimeBroker({
      env,
      ...(postgresStore ? { postgresStore } : {}),
      ...(kind === 'upstash' || kind === 'postgres' ? { maxPolls: 20 } : {}),
    });

    return createSseResponse(broker, clinic.clinicId, {
      lastEventId,
      signal: c.req.raw.signal,
    });
  });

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
    if (opts.entitlements) return dockApp(clinic, opts.entitlements).fetch(c.req.raw);
    const urls = {
      control: opts.databases?.controlUrl ?? c.env?.CONTROL_DATABASE_URL,
      defaultPatient: opts.databases?.defaultPatientUrl ?? c.env?.DEFAULT_PATIENT_DATABASE_URL,
      encryptionKey: opts.databases?.encryptionKey ?? c.env?.CLINIC_DB_ENCRYPTION_KEY,
    };
    if (!urls.control) {
      return dockApp(clinic, createStaticEntitlements({ enabled: [] })).fetch(c.req.raw);
    }
    return withRequestDbs(urls, waitUntilOf(c), async ({ control, clinicDb }) =>
      dockApp(clinic, createDbEntitlements(control.db), clinicDb).fetch(c.req.raw),
    );
  });
  return app;
}

export const app = createApp();

export default app;
export type { Env } from './env';
export { withRequestDb, withRequestDbs } from './db';
