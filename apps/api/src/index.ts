import { ClinicDbError, clinicRouteQuery, type CallDbRouter } from '@clinic-os/db/router';
import { ownersAndDoctors } from './clinic-people';
import type { ClinicPerson } from '@clinic-os/dock-sdk/server';
import {
  collectCapabilities,
  createStaticEntitlements,
  type DockEnv,
  type DockServerModule,
  type DockVariables,
  type EntitlementSource,
} from '@clinic-os/dock-sdk/server';
import { createDb, planRead, withClinic, type DbHandle, type Tx } from '@clinic-os/db/client';
import {
  clinicBlockedMessage,
  createClinicAuth,
  sessionMiddleware,
  TestEmailOtpProvider,
  TestOtpInbox,
  UnconfiguredEmailOtpProvider,
  type ClinicAuth,
  type EmailOtpProvider,
  type SessionReads,
} from '@clinic-os/station/auth';
import {
  DEFAULT_SNAPSHOT,
  IntegrationRegistry,
  type FetchLike,
  type IntegrationEnv,
  type RuntimeIntegrationsSnapshot,
} from '@clinic-os/station/integrations';
import { handleUnexpectedError, safeErrors } from '@clinic-os/station/observability';
import {
  createDbOutboxStore,
  createSseResponse,
  selectRealtimeKind,
  type RateLimitStorage,
  type RealtimeBroker,
  type RealtimeEventInput,
} from '@clinic-os/station/realtime';
import {
  createMemoryStorage,
  createPostgresStorage,
  type ObjectStorage,
} from '@clinic-os/station/storage';
import {
  createCallEntitlements,
  createDockApi,
  entitlementsQuery,
  toEntitlements,
} from '@clinic-os/station/server';
import { sql } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import { registerAgreementRoutes } from './agreement-routes';
import { registerOnlinePaymentRoutes } from './online-payment-routes';
import { registerAutopayPublicRoutes } from './autopay-webhook-routes';
import { registerAdminRoutes, type IntegrationRouteVariables } from './admin';
import { AuthConfigError, readAuthConfig, type AuthConfig } from './auth-config';
import { registerAuthRoutes, type AuthRouteVariables } from './auth-routes';
import { registerPublicContentRoutes, type PublicContentRouteOptions } from './content-routes';
import { registerClinicExportRoutes } from './clinic-export-routes';
import { registerConsultRoutes } from './consult-routes';
import { registerOwnerRoutes } from './owner-routes';
import { withRequestDb, withRequestDbs, type RequestDbs, type WaitUntil } from './db';
import { serverDocks } from './docks.gen';
import { runScheduled } from './cron';
import type { Env } from './env';
import {
  aiEnvOf,
  clinicGoogleProvider,
  readClinicScribe,
  type ClinicScribeState,
} from './scribe/google';
import { registerPublicBookRoutes, type PublicBookRouteOptions } from './book-public-routes';
import {
  registerPublicCheckinRoutes,
  type PublicCheckinRouteOptions,
} from './checkin-public-routes';
import { registerPatientRoutes } from './patient-routes';
import { registerRxShareRoutes } from './rx-share-routes';
import { registerFeatureSettingsRoutes } from './feature-settings-routes';
import { registerSettingsRoutes, type SettingsRouteVariables } from './settings-routes';
import { registerSupportRoutes } from './support-routes';
import {
  registerPublicTvRoutes,
  resolveTvBoardWithDbs,
  type PublicTvRouteOptions,
} from './tv-public-routes';
import {
  answerHeaders,
  createDbRateLimitStorage,
  dropForgedAddresses,
  limitBodies,
  OPEN_ROUTES,
  overLimit,
  sameSiteOnly,
  signInLimits,
  WEBSITE_TEXTS,
} from './web-protection';
import { registerWhatsAppRoutes } from './whatsapp-webhook-routes';

// API on Cloudflare Workers (T-015, D-018). `app.fetch` is the Worker's fetch handler; tests
// call `app.request` directly. Runtime-agnostic Hono, so it still runs anywhere fetch does.
//
// Every request first passes web-protection.ts (T-059): headers, origin, body size, limits.
//
// Per /api request (T-018, T-009):
//   1. request DBs: clinic_app on the control plane + the patient DB router, and Better Auth on
//      the control plane as clinic_auth; all closed after the response (Workers can't share
//      sockets between requests).
//   2. session: the verified Better Auth session → c.var.session, and for an active membership
//      c.var.clinic { userId, clinicId } + c.var.role (@clinic-os/station/auth).
//   3. auth/onboarding routes, then the dock routes (requireDock + clinicTx via the router).

export interface ApiVariables
  extends DockVariables, AuthRouteVariables, SettingsRouteVariables, IntegrationRouteVariables {
  /** This call's own view of the patient DB router, when it may reuse what it read (T-117). */
  callDb?: CallDbRouter;
  /** Counts what strangers ask for (T-059). Unset without a database. */
  limits?: RateLimitStorage;
  /** What was read together with the session, for the clinic in c.var.clinic. */
  readAhead?: ReadAhead;
}

interface ReadAhead {
  userId: string;
  clinicId: string;
  entitlements?: ReturnType<typeof toEntitlements>;
  scribe?: ClinicScribeState;
  clinicPeople?: readonly ClinicPerson[];
}

/**
 * Objects that a server with long-lived connections keeps between calls (T-117, node-dbs.ts).
 * Workers can't: a socket belongs to one request. Nothing about a person, a clinic or a patient
 * may be in here.
 */
export interface SharedObjects {
  withDbs: typeof withRequestDbs;
  /** Better Auth's own connections. The caller never closes them. */
  authDb(url: string): DbHandle;
  /** Kept until the provider settings change. */
  forSettings(snapshot: RuntimeIntegrationsSnapshot): {
    auth?: { auth: ClinicAuth; emailOtpConfigured: boolean };
    /** Google Storage only. The Postgres fallback belongs to one clinic. */
    storage?: ObjectStorage;
  };
}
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
  /** Only on our own server (node.ts). Default: everything is made for one call. */
  shared?: SharedObjects;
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
  /**
   * Limits are counted in the control database (T-059). Tests may turn them off or count elsewhere;
   * on our own server (`shared`) `storage` is ignored, so that no setting there can weaken them.
   */
  rateLimit?: {
    enabled?: boolean;
    storage?: RateLimitStorage;
  };
  /** Optional provider registry & outbound fetch override for tests (T-028). */
  integrationRegistry?: IntegrationRegistry;
  integrationFetch?: FetchLike;
  /** Optional public QR check-in route overrides for unit tests (T-043). */
  publicCheckin?: PublicCheckinRouteOptions;
  /** Optional public online booking route overrides for unit tests (T-046). */
  publicBook?: PublicBookRouteOptions;
  /** Optional public TV board route overrides for unit tests (T-044). */
  publicTv?: PublicTvRouteOptions;
  /** Optional public content route overrides for tests (T-071). */
  publicContent?: PublicContentRouteOptions;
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
/** Default provider config cache per isolate (short TTL, invalidated on admin changes). */
const defaultIntegrationRegistry = new IntegrationRegistry();

function buildIntegrationEnv(opts: CreateAppOptions, env: Env | undefined): IntegrationEnv {
  return {
    ...(env ?? {}),
    ...(opts.authEnv?.APP_ENV !== undefined ? { APP_ENV: opts.authEnv.APP_ENV } : {}),
    ...(opts.authEnv?.AUTH_OTP_PROVIDER !== undefined
      ? { AUTH_OTP_PROVIDER: opts.authEnv.AUTH_OTP_PROVIDER }
      : {}),
    ...(opts.databases?.encryptionKey !== undefined
      ? { CLINIC_DB_ENCRYPTION_KEY: opts.databases.encryptionKey }
      : {}),
  };
}

async function loadRuntimeSnapshot(
  controlDb: RequestDbs['control']['db'],
): Promise<RuntimeIntegrationsSnapshot> {
  try {
    const rows = await controlDb.execute<{ snapshot: RuntimeIntegrationsSnapshot }>(
      sql`SELECT app.runtime_integrations_snapshot() AS snapshot`,
    );
    return rows[0]?.snapshot ?? DEFAULT_SNAPSHOT;
  } catch {
    return DEFAULT_SNAPSHOT;
  }
}

async function resolveStorage(
  opts: CreateAppOptions,
  registry: IntegrationRegistry,
  integrationEnv: IntegrationEnv,
  snapshot: RuntimeIntegrationsSnapshot,
  appEnv: string | undefined,
  postgresOpts?: {
    clinicId: string;
    run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
    encryptionKey: string;
  },
): Promise<ObjectStorage | null> {
  if (opts.storage) return opts.storage;
  const hasGcsEnv = Boolean(integrationEnv.GCP_SA_KEY_JSON && integrationEnv.GCS_BUCKET);
  const hasStorageCfg = snapshot.configs.some((c) => c.kind === 'storage' && c.enabled);
  const isProdLike = appEnv === 'production' || appEnv === 'preview' || !appEnv;
  if (!hasGcsEnv && !hasStorageCfg && !postgresOpts && isProdLike) {
    return null;
  }
  try {
    const { storage } = await registry.resolveStorageProvider(integrationEnv, snapshot, {
      ...(postgresOpts
        ? {
            createPostgresStorage: () =>
              createPostgresStorage({
                clinicId: postgresOpts.clinicId,
                run: postgresOpts.run,
                encryptionKey: postgresOpts.encryptionKey,
              }),
          }
        : {}),
      memoryFallback: (isolateMemoryStorage ??= createMemoryStorage()),
      ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
    });
    return storage;
  } catch {
    return null;
  }
}

const DOCK_PATH = /^\/api\/d\/([a-z0-9-]+)(?:\/|$)/;

/**
 * May this call read the clinic's route once and reuse it? Not when it can change members or
 * features: the patient DB must then get the new state from the next check, as it always did.
 */
function readsRouteOnce(method: string, path: string): boolean {
  return (
    method === 'GET' || DOCK_PATH.test(path) || /^\/api\/(consult|patients|rx|drugs)\//.test(path)
  );
}

/** Calls that open the clinic's patient DB nearly always. Others read the route when they do. */
const OPENS_PATIENT_DB = /^\/api\/(d|consult|patients|rx|drugs|clinic|owner|settings)(\/|$)/;

/**
 * Builds the API. Dock routes run on a per-request sub-app. Without a control-plane URL every
 * dock is off (entitlements fail closed) and nobody is signed in.
 */
export function createApp(opts: CreateAppOptions = {}): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const docks = opts.docks ?? serverDocks;
  const capabilities = collectCapabilities(docks);
  const openDbs = opts.shared?.withDbs ?? withRequestDbs;
  const registry =
    opts.integrationRegistry ??
    (opts.databases ? new IntegrationRegistry() : defaultIntegrationRegistry);
  // Before every route: no raw error text may reach a log or a reply (T-080).
  app.use('*', answerHeaders());
  app.use('*', safeErrors());
  app.onError(handleUnexpectedError);
  const appEnvOf = (env: Env | undefined) => opts.authEnv?.APP_ENV ?? env?.APP_ENV;
  app.use(
    '/api/*',
    dropForgedAddresses(),
    sameSiteOnly((c) => appEnvOf(c.env as Env | undefined)),
    limitBodies(),
  );

  const urlsOf = (env: Env | undefined) => ({
    control: opts.databases?.controlUrl ?? env?.CONTROL_DATABASE_URL,
    defaultPatient: opts.databases?.defaultPatientUrl ?? env?.DEFAULT_PATIENT_DATABASE_URL,
    encryptionKey: opts.databases?.encryptionKey ?? env?.CLINIC_DB_ENCRYPTION_KEY,
  });
  const ownLimits = opts.shared ? undefined : opts.rateLimit?.storage;
  const limitsOf = (db: RequestDbs['control']['db']) => ownLimits ?? createDbRateLimitStorage(db);
  /** Tests sign in and open pages far faster than people do. */
  const limitsOff = (env: Env | undefined) =>
    opts.rateLimit?.enabled === undefined ? appEnvOf(env) === 'test' : !opts.rateLimit.enabled;
  const limitedRoutes = OPEN_ROUTES.filter((r) => r.limits);

  // The website's texts are also sent while the database is down, so this limit then lets go.
  let contentLimitsDownUntil = 0;
  for (const route of limitedRoutes.filter((r) => WEBSITE_TEXTS.test(r.path))) {
    app.on(route.method, route.path, async (c, next) => {
      const urls = urlsOf(c.env);
      if (!urls.control || limitsOff(c.env) || Date.now() < contentLimitsDownUntil) return next();
      const count = ({ db }: DbHandle) => overLimit(c, route, limitsOf(db));
      let refused: Response | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        refused = await Promise.race([
          opts.shared
            ? openDbs(urls, undefined, ({ control }) => count(control))
            : withRequestDb(urls.control, waitUntilOf(c), count),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('the limits timed out')), 1_000);
          }),
        ]);
      } catch {
        contentLimitsDownUntil = Date.now() + 10_000;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      return refused ?? next();
    });
  }
  app.get('/', (c) => c.json({ ok: true, service: 'api', message: 'Hello from api' }));
  app.get('/health', (c) => c.json({ ok: true }));
  // Before the request databases and the session, so it also answers when those are down (T-071).
  registerPublicContentRoutes(app, {
    controlUrl: opts.databases?.controlUrl,
    ...opts.publicContent,
  });

  const inboxFor = (cfg: AuthConfig | null | undefined): TestOtpInbox | undefined => {
    if (cfg?.otpProvider !== 'test') return undefined;
    if (opts.testInbox) return opts.testInbox;
    isolateInbox ??= new TestOtpInbox();
    return isolateInbox;
  };

  // 1. Request DBs + Integrations snapshot + Better Auth.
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
    c.set('integrationRegistry', registry);
    const integrationEnv = buildIntegrationEnv(opts, c.env);
    const inbox = inboxFor(cfg);
    if (inbox) c.set('testInbox', inbox);
    if (opts.entitlements && !opts.databases) {
      const snapshot = opts.integrationRegistry
        ? await opts.integrationRegistry.getSnapshot(() => Promise.resolve(DEFAULT_SNAPSHOT))
        : DEFAULT_SNAPSHOT;
      c.set('integrationsSnapshot', snapshot);
      c.set('storage', await resolveStorage(opts, registry, integrationEnv, snapshot, cfg?.appEnv));
      return next();
    }
    const urls = urlsOf(c.env);
    if (!urls.control) {
      const snapshot = opts.integrationRegistry
        ? await opts.integrationRegistry.getSnapshot(() => Promise.resolve(DEFAULT_SNAPSHOT))
        : DEFAULT_SNAPSHOT;
      c.set('integrationsSnapshot', snapshot);
      c.set('storage', await resolveStorage(opts, registry, integrationEnv, snapshot, cfg?.appEnv));
      return next();
    }
    const ctx = waitUntilOf(c);
    return openDbs(urls, ctx, async (dbs: RequestDbs) => {
      if (readsRouteOnce(c.req.method, c.req.path)) {
        const callDb = dbs.clinicDb.forCall();
        c.set('callDb', callDb);
        c.set('dbs', { ...dbs, clinicDb: callDb });
      } else {
        c.set('dbs', dbs);
      }
      const limits = limitsOf(dbs.control.db);
      c.set('limits', limits);
      const snapshot = await registry.getSnapshot(() => loadRuntimeSnapshot(dbs.control.db));
      c.set('integrationsSnapshot', snapshot);
      const kept = opts.shared?.forSettings(snapshot);
      const storage =
        kept?.storage ??
        (await resolveStorage(opts, registry, integrationEnv, snapshot, cfg?.appEnv));
      if (kept && storage?.kind === 'gcs') kept.storage = storage;
      c.set('storage', storage);
      const emailProvider = async (): Promise<EmailOtpProvider> =>
        (
          await registry.resolveEmailOtpProvider(integrationEnv, snapshot, {
            ...(inbox ? { testInbox: inbox } : {}),
            ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
          })
        ).provider;
      c.set('emailProvider', emailProvider);
      const authUrl = authUrlOf(opts, c.env).AUTH_DATABASE_URL;
      if (!cfg || !authUrl) return next();
      if (kept?.auth) {
        c.set('emailOtpConfigured', kept.auth.emailOtpConfigured);
        c.set('betterAuth', kept.auth.auth);
        return next();
      }
      // postgres.js connects lazily: a request that never touches auth opens no socket.
      const authHandle = opts.shared?.authDb(authUrl) ?? createDb(authUrl, { max: 1 });
      try {
        let emailOtpProvider: EmailOtpProvider;
        try {
          emailOtpProvider = await emailProvider();
        } catch {
          emailOtpProvider = inbox
            ? new TestEmailOtpProvider(inbox)
            : new UnconfiguredEmailOtpProvider();
        }
        c.set('emailOtpConfigured', emailOtpProvider.isConfigured());
        const auth: ClinicAuth = createClinicAuth({
          authDb: authHandle.db,
          secret: cfg.secret,
          baseURL: cfg.baseURL,
          trustedOrigins: cfg.trustedOrigins,
          emailOtpProvider,
          rateLimitStorage: ownLimits ?? signInLimits(limits),
          disableRateLimit: limitsOff(c.env),
        });
        c.set('betterAuth', auth);
        if (kept) kept.auth = { auth, emailOtpConfigured: emailOtpProvider.isConfigured() };
        await next();
      } finally {
        const closing = opts.shared ? undefined : authHandle.sql.end({ timeout: 5 });
        if (ctx && closing) ctx.waitUntil(closing);
        else await closing;
      }
    });
  });

  // 1b. Limits of what works without signing in, before anything about the caller is looked up.
  for (const route of limitedRoutes.filter((r) => !WEBSITE_TEXTS.test(r.path))) {
    app.on(route.method, route.path, async (c, next) => {
      const limits = c.get('limits');
      if (!limits || limitsOff(c.env)) return next();
      return (await overLimit(c, route, limits)) ?? next();
    });
  }

  /**
   * What a call needs from the control plane besides the session, sent in the same message
   * (T-117). Everything here is read again by the next call.
   */
  const readAhead = (c: import('hono').Context<ApiEnv>): SessionReads | undefined => {
    const { path } = c.req;
    const dockId = DOCK_PATH.exec(path)?.[1];
    const wanted = docks.filter((d) => path === '/api/docks' || d.manifest.id === dockId);
    const manifests = opts.entitlements ? [] : wanted.map((d) => d.manifest);
    const callDb = OPENS_PATIENT_DB.test(path) ? c.get('callDb') : undefined;
    const wantsConsultQueuePeople = path === '/api/consult/queue';
    if (manifests.length === 0 && !callDb && !wantsConsultQueuePeople) return undefined;
    const aiEnv = aiEnvOf(buildIntegrationEnv(opts, c.env));
    // The voice docks ask for the clinic's switches on every call that carries voice.
    const wantsGate =
      manifests.length > 0 && (dockId === 'ambient-scribe' || dockId === 'quick-dictate');
    // The front desk, billing summary, TV pairing, and consult queue show doctor names and cabins.
    const wantsPeople =
      wantsConsultQueuePeople ||
      (manifests.length > 0 &&
        (path === '/api/d/reception-queue/state' ||
          path === '/api/d/billing/summary' ||
          path === '/api/d/tv-board/devices'));
    let people: Awaited<ReturnType<typeof planRead<ClinicPerson[]>>> | undefined;
    let gate: Awaited<ReturnType<typeof planRead<ClinicScribeState>>> | undefined;
    return {
      async queries({ clinicId }) {
        if (wantsGate) gate = await planRead((tx) => readClinicScribe(tx, clinicId, aiEnv));
        if (wantsPeople) people = await planRead((tx) => ownersAndDoctors(tx, clinicId));
        return [
          ...(callDb ? [clinicRouteQuery(clinicId)] : []),
          ...(manifests.length > 0
            ? [
                entitlementsQuery(
                  clinicId,
                  manifests.map((m) => m.id),
                ),
              ]
            : []),
          ...(gate?.queries ?? []),
          ...(people?.queries ?? []),
        ];
      },
      async use(ctx, rows) {
        const left = [...rows];
        if (callDb) callDb.know(ctx, left.shift()?.[0]);
        const entitlements =
          manifests.length > 0
            ? toEntitlements(ctx.clinicId, manifests, left.shift() ?? [])
            : undefined;
        if (!entitlements && !people) return;
        c.set('readAhead', {
          ...ctx,
          ...(entitlements ? { entitlements } : {}),
          ...(gate ? { scribe: await gate.finish(left) } : {}),
          ...(people ? { clinicPeople: await people.finish(left) } : {}),
        });
      },
    };
  };

  // 2. Session → c.var.session / clinic / role.
  app.use(
    '/api/*',
    (opts.auth as unknown as MiddlewareHandler<ApiEnv> | undefined) ??
      (sessionMiddleware({
        getAuth: (c) => c.get('betterAuth') as ClinicAuth | undefined,
        getControl: (c) => (c.get('dbs') as RequestDbs | undefined)?.control.db,
        alongside: (c) => readAhead(c as unknown as import('hono').Context<ApiEnv>),
      }) as unknown as MiddlewareHandler<ApiEnv>),
  );

  // 2a. Block clinic API calls when a clinic is paused, cancelled, or past its due date (T-156).
  // Keeps auth, workspace switching, /api/me, SSE, owner data export, admin, and public routes open.
  const BLOCKED_CLINIC_ALLOWLIST = [
    '/api/health',
    '/api/auth/',
    '/api/me',
    '/api/workspaces/',
    '/api/onboarding/',
    '/api/admin/',
    '/api/docks',
    '/api/realtime/stream',
    '/api/clinic-export',
    '/api/agreement',
    '/api/owner/pay',
    '/api/owner/bills',
    '/api/public/',
    '/api/support/',
  ] as const;

  app.use('/api/*', async (c, next) => {
    const access = c.get('session')?.clinicAccess;
    if (access?.kind !== 'blocked') return next();
    const { path } = c.req;
    if (
      BLOCKED_CLINIC_ALLOWLIST.some((prefix) =>
        prefix.endsWith('/')
          ? path.startsWith(prefix)
          : path === prefix || path.startsWith(`${prefix}/`),
      )
    ) {
      return next();
    }
    return c.json(
      {
        ok: false,
        code: 'CLINIC_ACCESS_STOPPED',
        error: clinicBlockedMessage(access),
        clinicAccess: access,
      },
      402,
    );
  });

  // 2a-1. A lab technician works in Lab only (T-174). Everything not named here is refused, so a new
  // route or dock is closed to them until it is added.
  const LAB_ROUTES =
    /^\/api\/(health$|me$|docks$|auth\/|workspaces\/|onboarding\/|admin\/|public\/|realtime\/stream$|clinic\/bootstrap$|settings(\/|$)|support\/(reports|my-reports)$|d\/lab-lite(\/|$))/;
  app.use('/api/*', async (c, next) => {
    if (c.get('role') !== 'lab' || LAB_ROUTES.test(c.req.path)) return next();
    return c.json({ ok: false, code: 'FORBIDDEN', error: 'role_not_allowed' }, 403);
  });

  // 2b. Mount clinic-scoped Postgres object storage fallback once clinic session & DBs are known.
  app.use('/api/*', async (c, next) => {
    const clinic = c.get('clinic');
    const dbs = c.get('dbs');
    const encKey = opts.databases?.encryptionKey ?? c.env?.CLINIC_DB_ENCRYPTION_KEY;
    if (!opts.storage && clinic && dbs && encKey && c.get('storage')?.kind !== 'gcs') {
      const snapshot = c.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
      const integrationEnv = buildIntegrationEnv(opts, c.env);
      const cfg = c.get('authConfig');
      c.set(
        'storage',
        await resolveStorage(opts, registry, integrationEnv, snapshot, cfg?.appEnv, {
          clinicId: clinic.clinicId,
          run: (fn) => dbs.clinicDb.withClinic(clinic, fn),
          encryptionKey: encKey,
        }),
      );
    }
    return next();
  });

  const publishClinicEvent = async (
    c: import('hono').Context<{ Variables: AuthRouteVariables }>,
    clinicId: string,
    event: RealtimeEventInput,
  ): Promise<void> => {
    if (opts.realtime) {
      await opts.realtime.publish(clinicId, event);
      return;
    }
    const apiCtx = c as unknown as import('hono').Context<ApiEnv>;
    const env = buildIntegrationEnv(opts, apiCtx.env);
    const snapshot = apiCtx.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
    const urls = {
      control: opts.databases?.controlUrl ?? apiCtx.env?.CONTROL_DATABASE_URL,
      defaultPatient: opts.databases?.defaultPatientUrl ?? apiCtx.env?.DEFAULT_PATIENT_DATABASE_URL,
      encryptionKey: opts.databases?.encryptionKey ?? apiCtx.env?.CLINIC_DB_ENCRYPTION_KEY,
    };
    const hasPostgres = Boolean(urls.control && urls.defaultPatient && urls.encryptionKey);
    const hasEnvRt = Boolean(
      env.REALTIME_PROVIDER ||
      env.REALTIME_HUB ||
      (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN),
    );
    if (!hasEnvRt && !snapshot.configs.some((cfg) => cfg.kind === 'realtime' && cfg.enabled)) {
      if (hasPostgres || selectRealtimeKind(apiCtx.env ?? {}, hasPostgres) === 'postgres') return;
    }
    const { broker } = await registry.resolveRealtimeBroker(env, snapshot, {
      ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
    });
    if (broker.kind === 'postgres') return;
    await broker.publish(clinicId, event);
  };

  // 3. Auth, workspace, onboarding, consult, patients, rx share/public C2, settings, and admin routes.
  registerAuthRoutes(app);
  registerConsultRoutes(app, {
    publishClinicEvent,
    getAiEnv: (c) => aiEnvOf(buildIntegrationEnv(opts, c.env as Env)),
  });
  registerPatientRoutes(app);
  registerClinicExportRoutes(app);
  registerRxShareRoutes(app, {
    getEnv: (c) => buildIntegrationEnv(opts, c.env as Env),
    ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
  });
  registerWhatsAppRoutes(app, {
    getEnv: (c) => buildIntegrationEnv(opts, c.env as Env),
    ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
  });
  registerAutopayPublicRoutes(app, {
    getEnv: (c) => buildIntegrationEnv(opts, c.env as Env),
    ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
  });
  registerAgreementRoutes(app);
  registerOnlinePaymentRoutes(app, {
    getEnv: (c) => buildIntegrationEnv(opts, c.env as Env),
    ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
  });
  registerPublicCheckinRoutes(app, {
    publishClinicEvent,
    ...(opts.rateLimit?.enabled === undefined
      ? {}
      : { rateLimit: { enabled: opts.rateLimit.enabled } }),
    ...opts.publicCheckin,
  });
  registerPublicBookRoutes(app, {
    ...(opts.rateLimit?.enabled === undefined
      ? {}
      : { rateLimit: { enabled: opts.rateLimit.enabled } }),
    ...opts.publicBook,
  });
  registerPublicTvRoutes(app, {
    resolveRealtimeBroker: async (c) => {
      if (opts.realtime) return opts.realtime;
      const apiCtx = c as unknown as import('hono').Context<ApiEnv>;
      const env = buildIntegrationEnv(opts, apiCtx.env);
      const snapshot = apiCtx.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
      const hasEnvRt = Boolean(
        (env.REALTIME_PROVIDER && env.REALTIME_PROVIDER !== 'postgres') ||
        env.REALTIME_HUB ||
        (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN),
      );
      if (!hasEnvRt && !snapshot.configs.some((cfg) => cfg.kind === 'realtime' && cfg.enabled)) {
        return null;
      }
      const { broker } = await registry.resolveRealtimeBroker(env, snapshot, {
        ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
        maxPolls: 15,
      });
      if (broker.kind === 'postgres') return null;
      return broker;
    },
    refreshBoardState: async (c, deviceCode) => {
      if (opts.publicTv?.lookupBoardState) {
        return opts.publicTv.lookupBoardState(deviceCode);
      }
      const apiCtx = c as unknown as import('hono').Context<ApiEnv>;
      const urls = {
        control: opts.databases?.controlUrl ?? apiCtx.env?.CONTROL_DATABASE_URL,
        defaultPatient:
          opts.databases?.defaultPatientUrl ?? apiCtx.env?.DEFAULT_PATIENT_DATABASE_URL,
        encryptionKey: opts.databases?.encryptionKey ?? apiCtx.env?.CLINIC_DB_ENCRYPTION_KEY,
      };
      if (!urls.control || !urls.defaultPatient || !urls.encryptionKey) {
        return null;
      }
      return openDbs(urls, undefined, (freshDbs) => resolveTvBoardWithDbs(freshDbs, deviceCode));
    },
    ...opts.publicTv,
  });
  registerSettingsRoutes(app);
  registerFeatureSettingsRoutes(app, docks);
  registerOwnerRoutes(app);
  registerSupportRoutes(app);
  registerAdminRoutes(app, {
    publishClinicEvent,
    integrations: {
      registry,
      getEncryptionKey: (c) => opts.databases?.encryptionKey ?? c.env?.CLINIC_DB_ENCRYPTION_KEY,
      getEnv: (c) => buildIntegrationEnv(opts, c.env),
      ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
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

    const env = buildIntegrationEnv(opts, c.env);
    const snapshot = c.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
    const postgresStore = hasPostgres
      ? createDbOutboxStore((clinicId, fn) =>
          openDbs(urls, undefined, ({ clinicDb }) =>
            clinicDb.withClinic({ userId: clinic.userId, clinicId }, fn),
          ),
        )
      : undefined;

    const { broker } = await registry.resolveRealtimeBroker(env, snapshot, {
      ...(postgresStore ? { postgresStore } : {}),
      ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
      maxPolls: 20,
    });

    return createSseResponse(broker, clinic.clinicId, {
      lastEventId,
      signal: c.req.raw.signal,
    });
  });

  // 4. Docks.
  /** Setting up every dock's routes takes longer than answering: a call gets only its own dock. */
  const docksFor = (path: string): readonly DockServerModule[] => {
    if (path === '/api/docks')
      return docks.map(({ manifest, settings }) => ({ manifest, settings }));
    const id = DOCK_PATH.exec(path)?.[1];
    return id ? docks.filter((d) => d.manifest.id === id) : docks;
  };
  const dockApp = (
    path: string,
    clinic: DockVariables['clinic'],
    role: DockVariables['role'],
    entitlements: EntitlementSource,
    storage: DockVariables['storage'],
    resolveAiProvider: DockVariables['resolveAiProvider'],
    clinicDb?: Parameters<typeof createDockApi>[0]['clinicDb'],
    scribeLive?: DockVariables['scribeLive'],
    clinicPeople?: DockVariables['clinicPeople'],
    googleScribe?: DockVariables['googleScribe'],
  ): Hono<DockEnv> => {
    const sub = new Hono<DockEnv>();
    // `sub.fetch` runs on its own, so it needs its own error boundary (T-080).
    sub.use('*', safeErrors());
    sub.onError(handleUnexpectedError);
    sub.use('*', async (c, next) => {
      if (clinic) c.set('clinic', clinic);
      if (role) c.set('role', role);
      c.set('capabilities', capabilities);
      await next();
    });
    sub.route(
      '/',
      createDockApi({
        docks: docksFor(path),
        entitlements,
        ...(storage !== undefined ? { storage } : {}),
        ...(resolveAiProvider ? { resolveAiProvider } : {}),
        ...(clinicDb ? { clinicDb } : {}),
        ...(scribeLive ? { scribeLive } : {}),
        ...(clinicPeople ? { clinicPeople } : {}),
        ...(googleScribe ? { googleScribe } : {}),
      }),
    );
    return sub;
  };

  app.all('/api/*', async (c) => {
    const { path } = c.req;
    const clinic = c.get('clinic');
    const role = c.get('role');
    const storage = c.get('storage') ?? null;
    const snapshot = c.get('integrationsSnapshot') ?? DEFAULT_SNAPSHOT;
    const integrationEnv = buildIntegrationEnv(opts, c.env);
    const resolveAiProvider = async () =>
      (
        await registry.resolveAiProvider(integrationEnv, snapshot, {
          ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
        })
      ).provider;
    // Dock handlers see the Worker bindings (c.env) and executionCtx of the outer request, e.g.
    // ambient-scribe's GCS_BUCKET / AI_MODE (T-020). Bindings never include patient data.
    const ctx = waitUntilOf(c);
    const forward = (sub: Hono<DockEnv>) =>
      sub.fetch(c.req.raw, c.env, ctx as unknown as Parameters<Hono['fetch']>[2]);
    if (opts.entitlements) {
      return forward(dockApp(path, clinic, role, opts.entitlements, storage, resolveAiProvider));
    }
    const dbs = c.get('dbs');
    if (!dbs) {
      return forward(
        dockApp(
          path,
          clinic,
          role,
          createStaticEntitlements({ enabled: [] }),
          storage,
          resolveAiProvider,
        ),
      );
    }
    const found = c.get('readAhead');
    const known =
      found?.entitlements && found.userId === clinic?.userId && found.clinicId === clinic.clinicId
        ? {
            ...found,
            entitlements: found.entitlements,
            clinicName:
              c.get('session')?.memberships.find((m) => m.clinic_id === found.clinicId)
                ?.clinic_name ?? null,
          }
        : undefined;
    // Same rule as the consult screen, on this request's control connection (T-112).
    const aiEnv = aiEnvOf(integrationEnv);
    const asDoctor = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
      if (!clinic) throw new Error('no clinic context');
      return withClinic(dbs.control.db, clinic, fn);
    };
    let read: Promise<ClinicScribeState> | undefined;
    const scribe = () =>
      (read ??= known?.scribe
        ? Promise.resolve(known.scribe)
        : asDoctor((tx) => readClinicScribe(tx, clinic?.clinicId ?? '', aiEnv)));
    const scribeLive = clinic
      ? async () => {
          const s = await scribe();
          return s.mode === 'ambient' && !s.google?.refusal;
        }
      : undefined;
    const googleScribe = clinic ? async () => (await scribe()).google : undefined;
    // A clinic on paid Google never falls back to another AI, and no other clinic gets this one.
    const clinicAiProvider = async () =>
      clinic && (await scribe()).google
        ? clinicGoogleProvider({
            env: aiEnv,
            run: asDoctor,
            ...(opts.integrationFetch ? { fetch: opts.integrationFetch } : {}),
          })
        : resolveAiProvider();
    const clinicPeople = clinic
      ? async () =>
          known?.clinicPeople ??
          (await withClinic(dbs.control.db, clinic, (tx) => ownersAndDoctors(tx, clinic.clinicId)))
      : undefined;
    return forward(
      dockApp(
        path,
        clinic,
        role,
        createCallEntitlements(dbs.control.db, known),
        storage,
        clinicAiProvider,
        dbs.clinicDb,
        scribeLive,
        clinicPeople,
        googleScribe,
      ),
    );
  });
  return app;
}

function authUrlOf(opts: CreateAppOptions, env: Env | undefined): Pick<Env, 'AUTH_DATABASE_URL'> {
  const url = opts.databases?.authUrl ?? env?.AUTH_DATABASE_URL;
  return url ? { AUTH_DATABASE_URL: url } : {};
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
