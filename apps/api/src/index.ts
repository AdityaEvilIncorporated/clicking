import { ClinicDbError } from '@clinic-os/db/router';
import {
  createDbEntitlements,
  createStaticEntitlements,
  type DockEnv,
  type DockServerModule,
  type DockVariables,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import { createDb } from '@clinic-os/db/client';
import {
  createClinicAuth,
  sessionMiddleware,
  TestEmailOtpProvider,
  TestOtpInbox,
  UnconfiguredEmailOtpProvider,
  type ClinicAuth,
} from '@clinic-os/station/auth';
import {
  createDbOutboxStore,
  createRateLimitStorage,
  createRealtimeBroker,
  createSseResponse,
  selectRealtimeKind,
  type RateLimitStorage,
  type RealtimeBroker,
} from '@clinic-os/station/realtime';
import {
  createGcsStorageFromEnv,
  createMemoryStorage,
  type ObjectStorage,
} from '@clinic-os/station/storage';
import { createDockApi } from '@clinic-os/station/server';
import { Hono, type MiddlewareHandler } from 'hono';
import { registerAdminRoutes } from './admin-routes';
import { AuthConfigError, readAuthConfig, type AuthConfig } from './auth-config';
import { registerAuthRoutes, type AuthRouteVariables } from './auth-routes';
import { withRequestDbs, type RequestDbs, type WaitUntil } from './db';
import { serverDocks } from './docks.gen';
import type { Env } from './env';
import { registerPatientRoutes } from './patient-routes';
import { registerSettingsRoutes, type SettingsRouteVariables } from './settings-routes';

// API on Cloudflare Workers (T-015, D-018). `app.fetch` is the Worker's fetch handler; tests
// call `app.request` directly. Runtime-agnostic Hono, so it still runs anywhere fetch does.
//
// Per /api request (T-018, T-009):
//   1. request DBs: clinic_app on the control plane + the patient DB router, and Better Auth on
//      the control plane as clinic_auth; all closed after the response (Workers can't share
//      sockets between requests).
//   2. session: the verified Better Auth session → c.var.session, and for an active membership
//      c.var.clinic { userId, clinicId } + c.var.role (@clinic-os/station/auth).
//   3. auth/onboarding routes, then the dock routes (requireDock + clinicTx via the router).

export interface ApiVariables extends DockVariables, AuthRouteVariables, SettingsRouteVariables {}
export interface ApiEnv {
  Bindings: Env;
  Variables: ApiVariables;
}

export interface CreateAppOptions {
  docks?: readonly DockServerModule[];
  /** Fixed entitlements (tests). Without it, entitlements come from the database. */
  entitlements?: EntitlementSource;
  /** Replaces the session middleware (tests set c.var.clinic themselves). */
  auth?: MiddlewareHandler<DockEnv>;
  /** Database URLs/key (tests). Default: the Worker's bindings, read per request (T-018). */
  databases?: {
    controlUrl: string;
    defaultPatientUrl: string;
    encryptionKey: string;
    /** Control plane as clinic_auth (T-009). */
    authUrl?: string;
  };
  /** Optional realtime broker override for tests (T-016). */
  realtime?: RealtimeBroker;
  /** Auth bindings (tests). Default: the Worker's env. */
  authEnv?: Pick<
    Env,
    'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'WEB_ORIGIN' | 'APP_ENV' | 'AUTH_OTP_PROVIDER'
  >;
  /** The test OTP inbox to use when AUTH_OTP_PROVIDER=test (tests read codes from it). */
  testInbox?: TestOtpInbox;
  /** Object storage adapter (defaults to GCS asia-south1 from env, or memory in dev/test). */
  storage?: ObjectStorage;
  /** Auth rate-limit overrides for tests (defaults to Upstash REST when set, else memory). */
  rateLimit?: {
    enabled?: boolean;
    storage?: RateLimitStorage;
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

/** One inbox per isolate when AUTH_OTP_PROVIDER=test (wrangler dev keeps the isolate warm). */
let isolateInbox: TestOtpInbox | undefined;
/** One memory storage per isolate in development/test when GCS is not configured. */
let isolateMemoryStorage: ObjectStorage | undefined;
/** One memory rate-limit store per isolate when Upstash Redis env vars are absent. */
let isolateRateLimitStorage: RateLimitStorage | undefined;

function resolveStorage(
  opts: CreateAppOptions,
  env: Env | undefined,
  appEnv: string | undefined,
): ObjectStorage | null {
  if (opts.storage) return opts.storage;
  if (env?.GCP_SA_KEY_JSON && env?.GCS_BUCKET) {
    return createGcsStorageFromEnv(env);
  }
  if (appEnv === 'development' || appEnv === 'test') {
    isolateMemoryStorage ??= createMemoryStorage();
    return isolateMemoryStorage;
  }
  return null;
}

/**
 * Builds the API. Dock routes run on a per-request sub-app. Without a control-plane URL every
 * dock is off (entitlements fail closed) and nobody is signed in.
 */
export function createApp(opts: CreateAppOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const docks = opts.docks ?? serverDocks;
  app.get('/', (c) => c.json({ ok: true, service: 'api', message: 'Hello from api' }));
  app.get('/health', (c) => c.json({ ok: true }));

  const inboxFor = (cfg: AuthConfig | null | undefined): TestOtpInbox | undefined => {
    if (cfg?.otpProvider !== 'test') return undefined;
    if (opts.testInbox) return opts.testInbox;
    isolateInbox ??= new TestOtpInbox();
    return isolateInbox;
  };

  // 1. Request DBs + Better Auth.
  app.use('/api/*', async (c, next) => {
    let cfg: AuthConfig | null;
    try {
      cfg = readAuthConfig({ ...c.env, ...opts.authEnv, ...authUrlOf(opts, c.env) });
    } catch (err) {
      if (err instanceof AuthConfigError) {
        return c.json({ ok: false, code: 'AUTH_MISCONFIGURED', error: err.code }, 500);
      }
      throw err;
    }
    c.set('authConfig', cfg);
    const inbox = inboxFor(cfg);
    if (inbox) c.set('testInbox', inbox);
    c.set('storage', resolveStorage(opts, c.env, cfg?.appEnv));
    if (opts.entitlements && !opts.databases) return next();
    const urls = {
      control: opts.databases?.controlUrl ?? c.env?.CONTROL_DATABASE_URL,
      defaultPatient: opts.databases?.defaultPatientUrl ?? c.env?.DEFAULT_PATIENT_DATABASE_URL,
      encryptionKey: opts.databases?.encryptionKey ?? c.env?.CLINIC_DB_ENCRYPTION_KEY,
    };
    if (!urls.control) return next();
    const ctx = waitUntilOf(c);
    return withRequestDbs(urls, ctx, async (dbs: RequestDbs) => {
      c.set('dbs', dbs);
      const authUrl = authUrlOf(opts, c.env).AUTH_DATABASE_URL;
      if (!cfg || !authUrl) return next();
      // postgres.js connects lazily: a request that never touches auth opens no socket.
      const authHandle = createDb(authUrl, { max: 1 });
      try {
        const rateLimitStorage =
          opts.rateLimit?.storage ??
          (c.env?.UPSTASH_REDIS_REST_URL && c.env?.UPSTASH_REDIS_REST_TOKEN
            ? createRateLimitStorage(c.env)
            : (isolateRateLimitStorage ??= createRateLimitStorage()));
        const disableRateLimit =
          opts.rateLimit?.enabled === undefined ? cfg.appEnv === 'test' : !opts.rateLimit.enabled;
        const auth: ClinicAuth = createClinicAuth({
          authDb: authHandle.db,
          secret: cfg.secret,
          baseURL: cfg.baseURL,
          trustedOrigins: cfg.trustedOrigins,
          emailOtpProvider: inbox
            ? new TestEmailOtpProvider(inbox)
            : new UnconfiguredEmailOtpProvider(),
          rateLimitStorage,
          disableRateLimit,
        });
        c.set('betterAuth', auth);
        await next();
      } finally {
        const closing = authHandle.sql.end({ timeout: 5 });
        if (ctx) ctx.waitUntil(closing);
        else await closing;
      }
    });
  });

  // 2. Session → c.var.session / clinic / role.
  app.use(
    '/api/*',
    (opts.auth as unknown as MiddlewareHandler<ApiEnv> | undefined) ??
      (sessionMiddleware({
        getAuth: (c) => c.get('betterAuth') as ClinicAuth | undefined,
        getControl: (c) => (c.get('dbs') as RequestDbs | undefined)?.control.db,
      }) as unknown as MiddlewareHandler<ApiEnv>),
  );

  // 3. Auth, workspace, onboarding, patients, settings, and admin routes.
  registerAuthRoutes(app);
  registerPatientRoutes(app);
  registerSettingsRoutes(app);
  registerAdminRoutes(app, {
    publishClinicEvent: async (c, clinicId, event) => {
      if (opts.realtime) {
        await opts.realtime.publish(clinicId, event);
        return;
      }
      const env: Env = c.env ?? {};
      const urls = {
        control: opts.databases?.controlUrl ?? env.CONTROL_DATABASE_URL,
        defaultPatient: opts.databases?.defaultPatientUrl ?? env.DEFAULT_PATIENT_DATABASE_URL,
        encryptionKey: opts.databases?.encryptionKey ?? env.CLINIC_DB_ENCRYPTION_KEY,
      };
      const hasPostgres = Boolean(urls.control && urls.defaultPatient && urls.encryptionKey);
      const kind = selectRealtimeKind(env, hasPostgres);
      if (kind === 'postgres') return; // DO / Upstash push directly without a clinic member context.
      const broker = createRealtimeBroker({ env });
      await broker.publish(clinicId, event);
    },
  });

  // 3b. Realtime SSE stream (T-016).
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
    const dbs = c.get('dbs');
    const hasPostgres = Boolean(urls.control && urls.defaultPatient && urls.encryptionKey);
    if (dbs) {
      try {
        await dbs.clinicDb.ensureFresh(clinic);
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

  // 4. Docks.
  const dockApp = (
    clinic: DockVariables['clinic'],
    role: DockVariables['role'],
    entitlements: EntitlementSource,
    clinicDb?: Parameters<typeof createDockApi>[0]['clinicDb'],
  ): Hono<DockEnv> => {
    const sub = new Hono<DockEnv>();
    sub.use('*', async (c, next) => {
      if (clinic) c.set('clinic', clinic);
      if (role) c.set('role', role);
      await next();
    });
    sub.route('/', createDockApi({ docks, entitlements, ...(clinicDb ? { clinicDb } : {}) }));
    return sub;
  };

  app.all('/api/*', async (c) => {
    const clinic = c.get('clinic');
    const role = c.get('role');
    if (opts.entitlements) return dockApp(clinic, role, opts.entitlements).fetch(c.req.raw);
    const dbs = c.get('dbs');
    if (!dbs)
      return dockApp(clinic, role, createStaticEntitlements({ enabled: [] })).fetch(c.req.raw);
    return dockApp(clinic, role, createDbEntitlements(dbs.control.db), dbs.clinicDb).fetch(
      c.req.raw,
    );
  });
  return app;
}

function authUrlOf(opts: CreateAppOptions, env: Env | undefined): Pick<Env, 'AUTH_DATABASE_URL'> {
  const url = opts.databases?.authUrl ?? env?.AUTH_DATABASE_URL;
  return url ? { AUTH_DATABASE_URL: url } : {};
}

export const app = createApp();

export default app;
export type { Env } from './env';
export { withRequestDb, withRequestDbs } from './db';
