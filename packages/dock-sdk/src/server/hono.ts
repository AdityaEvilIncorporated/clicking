import { withClinic, type Db, type Tx } from '@clinic-os/db/client';
import type { ClinicPerson } from './doctors';
import type { DockManifest, Entitlement, Role, RxDraft } from '@clinic-os/schemas';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { CapabilityMap, CapabilityRegistry } from '../capability';
import type { ClinicContext, EntitlementSource } from '../entitlements';
import { meterStatus } from '../entitlements';

/*
 * Port 3: the scoped API router. Every dock's API lives at /api/d/<dock>/* behind requireDock(),
 * and metered endpoints add checkMeter(). The database's RLS (has_dock) is the backstop: even a
 * route that forgot the middleware can't write dk_<dock>_* rows for a clinic without the dock, and
 * can read only the tables whose old records stay readable (T-123, patient migration 0025).
 */

/** Minimal structural ObjectStorage port provided by the station (`@clinic-os/station/storage`). */
export interface DockObjectStorage {
  readonly kind: string;
  put(
    key: string,
    body: Uint8Array | string,
    options?: { contentType?: string },
  ): Promise<{ key: string; size: number; contentType: string }>;
  get(
    key: string,
  ): Promise<{ key: string; size: number; contentType: string; body: Uint8Array } | null>;
  head(key: string): Promise<{ key: string; size: number; contentType: string } | null>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

/** Minimal structural ScribeProvider port provided by the station (`@clinic-os/station/ai`). */
export interface DockAiProvider {
  readonly id: string;
  readonly network: boolean;
  transcribe(audio: Uint8Array, mimeType: string): Promise<{ text: string }>;
  extract(
    transcript: { text: string },
    options?: { formulary?: readonly string[] },
  ): Promise<RxDraft>;
  extractFromAudio?(
    audio: Uint8Array,
    mimeType: string,
    options?: { formulary?: readonly string[] },
  ): Promise<RxDraft>;
}

/** Why a clinic on paid Google may not send sound now, or start a new recording (T-095). */
export interface DockGoogleScribe {
  refusal: string | null;
  startRefusal: string | null;
}

export interface DockVariables {
  /** Set by the auth middleware (T-009). Absent = not signed in / no clinic selected. */
  clinic?: ClinicContext;
  /** The caller's role in that clinic, from the verified session (T-009). */
  role?: Role;
  /**
   * Set by requireDock() for the rest of the request. `enabled` is false only on a route listed in
   * the dock's `readableWhenOff`.
   */
  entitlement?: Entitlement;
  /** Set by createDockRouter() on a GET route listed in the dock's `readableWhenOff`. */
  readableWhenOff?: true;
  /** The entitlement source, set by the station when it mounts dock routers. */
  entitlements?: EntitlementSource;
  /**
   * The clinic's patient DB (D-024, T-018), set by the station: the router from
   * @clinic-os/db/router (membership + mirror freshness check, then withClinic on that clinic's
   * own patient DB). Use clinicTx().
   */
  clinicDb?: ClinicTxRunner;
  /** A single patient DB handle (connected as clinic_app). Tests only; clinicDb wins. */
  db?: Db;
  /** Station-resolved object storage (GCS / Postgres fallback / memory), null when unconfigured. */
  storage?: DockObjectStorage | null;
  /** Lazy station resolver for the active AI scribe provider (IntegrationRegistry / env). */
  resolveAiProvider?: () => Promise<DockAiProvider>;
  /**
   * Is the ambient scribe live for the current clinic (control plane, T-021 gate)? Rejects when it
   * can't be read. Absent or rejected = refuse the audio (T-112).
   */
  scribeLive?: () => Promise<boolean>;
  /**
   * Set only for a clinic that uses paid Google (T-095): may its recordings be sent now? `null` =
   * the clinic doesn't use it. The codes and their sentences are in @clinic-os/scribe/google.
   * Rejects when it can't be read; the dock must then refuse the audio.
   */
  googleScribe?: () => Promise<DockGoogleScribe | null>;
  /** This clinic's active owners and doctors, by name, from the control plane. */
  clinicPeople?: () => Promise<readonly ClinicPerson[]>;
  /** What the docks offer each other (port 5). Absent = no dock provides anything. */
  capabilities?: CapabilityRegistry;
}

/** What clinicTx needs from the per-clinic DB router (ClinicDbRouter satisfies it). */
export interface ClinicTxRunner {
  withClinic<T>(ctx: ClinicContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
}
export interface DockEnv {
  Variables: DockVariables;
}

/** Error bodies carry codes only, never clinic or patient data. */
export type DockErrorCode =
  | 'unauthenticated'
  | 'dock_not_enabled'
  | 'meter_exhausted'
  | 'role_not_allowed'
  | 'front_desk_only';

/**
 * 401 without a clinic context, 403 when the clinic lacks the dock (unless this route only reads
 * old records, see DockApi.readableWhenOff). Stores the entitlement in
 * `c.var.entitlement` for checkMeter() and the handlers.
 */
export function requireDock(manifest: DockManifest, source?: EntitlementSource) {
  return createMiddleware<DockEnv>(async (c, next) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' satisfies DockErrorCode }, 401);
    const src = source ?? c.get('entitlements');
    if (!src) throw new Error(`requireDock(${manifest.id}): no entitlement source configured`);
    const ent = await src.get(ctx, manifest);
    const allowed = ent.enabled || c.get('readableWhenOff') === true;
    if (!allowed || ent.dock_id !== manifest.id || ent.clinic_id !== ctx.clinicId) {
      return c.json({ error: 'dock_not_enabled' satisfies DockErrorCode, dock: manifest.id }, 403);
    }
    c.set('entitlement', ent);
    if (!c.get('entitlements')) c.set('entitlements', src);
    await next();
  });
}

/**
 * Refuses with 429 once this month's meter is used up, and records `amount` of usage after a
 * successful (2xx) response. Must run after requireDock(). Usage is soft-limited: two concurrent
 * requests at the edge of the limit can both pass (acceptable for monthly quotas).
 */
export function checkMeter(
  manifest: DockManifest,
  key: string,
  options: { amount?: number; source?: EntitlementSource } = {},
) {
  if (!manifest.meters.some((m) => m.key === key)) {
    throw new Error(`checkMeter: meter ${key} is not declared in ${manifest.id}'s manifest`);
  }
  const amount = options.amount ?? 1;
  return createMiddleware<DockEnv>(async (c, next) => {
    const ent = c.get('entitlement');
    const ctx = c.get('clinic');
    const src = options.source ?? c.get('entitlements');
    if (!ent || !ctx || !src) throw new Error('checkMeter() must run after requireDock()');
    const status = meterStatus(ent, key, amount);
    if (!status.allowed) {
      return c.json(
        { error: 'meter_exhausted' satisfies DockErrorCode, dock: manifest.id, meter: key },
        429,
      );
    }
    await next();
    if (c.res.status >= 200 && c.res.status < 300) {
      await src.recordUsage(ctx, manifest.id, key, amount);
    }
  });
}

/** What a dock's `api/index.ts` exports. */
export interface DockApi {
  manifest: DockManifest;
  /** Builds the dock's routes. Paths are relative to /api/d/<dock>. */
  build: (router: Hono<DockEnv>) => void;
  /**
   * GET routes that stay open after the dock is switched off, so a clinic can still read what it
   * recorded (T-123). Everything else is refused. List only routes that change nothing.
   */
  readableWhenOff?: readonly string[];
  /** Implementations of the names in the manifest's `capabilities.provides` (port 5). */
  capabilities?: Partial<CapabilityMap>;
}

/**
 * 403 unless the verified session's role in the clinic is one of `roles` (T-009). Use after
 * requireDock(), e.g. `router.post('/check-in', requireRole('receptionist', 'owner'), …)`.
 */
export function requireRole(...roles: Role[]) {
  return createMiddleware<DockEnv>(async (c, next) => {
    const role = c.get('role');
    if (!c.get('clinic') || !role)
      return c.json({ error: 'unauthenticated' satisfies DockErrorCode }, 401);
    if (!roles.includes(role))
      return c.json({ error: 'role_not_allowed' satisfies DockErrorCode }, 403);
    await next();
  });
}

/** Declares a dock API. `requireDock()` is applied by the station on mount, not by the dock. */
export function defineDockApi(
  manifest: DockManifest,
  build: DockApi['build'],
  options: Pick<DockApi, 'readableWhenOff'> = {},
): DockApi {
  return { manifest, build, ...options };
}

/** A Hono sub-app for one dock with requireDock() on every route. Mounted at /api/d/<dock>. */
export function createDockRouter(api: DockApi, source?: EntitlementSource): Hono<DockEnv> {
  const router = new Hono<DockEnv>();
  for (const path of api.readableWhenOff ?? []) {
    router.get(path, async (c, next) => {
      c.set('readableWhenOff', true);
      await next();
    });
  }
  router.use('*', requireDock(api.manifest, source));
  api.build(router);
  return router;
}

/**
 * Runs `fn` in one transaction as the request's user and clinic (withClinic), so every query is
 * under RLS and dk_<dock>_* rows are only visible while has_dock() is true (old records of some
 * docks stay readable, never writable: patient migration 0025).
 */
export async function clinicTx<T>(c: Context<DockEnv>, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const ctx = c.get('clinic');
  if (!ctx) throw new Error('clinicTx: no clinic context (requireDock must run first)');
  const router = c.get('clinicDb');
  if (router) return router.withClinic(ctx, fn);
  const db = c.get('db');
  if (!db) throw new Error('clinicTx: the station did not provide a database');
  return withClinic(db, ctx, fn);
}
