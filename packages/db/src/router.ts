// getClinicDb(clinicId): the per-clinic patient DB router (D-024, T-018). Worker-safe.
//
//   control plane ── app.clinic_patient_route(clinic) ──► encrypted BYO URL | NULL, version
//        │                                                    │ decrypt (AES-256-GCM)
//        │                                                    ▼
//        │                               BYO clinic_app URL  or  DEFAULT_PATIENT_DATABASE_URL
//        │                                                    │ bounded LRU of connection pools
//        ▼                                                    ▼
//   per request: membership + mirror freshness check ──► withClinic(patientDb, ctx, fn) (RLS)
//
// URLs are held only in memory, never logged; errors carry fixed messages and codes.
import { sql, type SQL } from 'drizzle-orm';
import {
  createDb,
  readTogether,
  withClinic,
  type ClinicContext,
  type Db,
  type DbHandle,
  type Row,
  type Tx,
} from './client';
import { decryptPatientDbUrl, importClinicDbKeys, type ClinicDbKeys } from './crypto';
import {
  applyMirrorSnapshot,
  mirrorIsStale,
  readMirrorVersion,
  takeMirrorSnapshot,
} from './mirror';

export type ClinicDbErrorCode = 'clinic_not_found' | 'not_a_member' | 'invalid_clinic_id';

export class ClinicDbError extends Error {
  override readonly name = 'ClinicDbError';
  constructor(
    readonly code: ClinicDbErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ClinicDbRouterOptions {
  /** Control-plane handle: clinic_app for the API, clinic_sync for the sync worker. */
  control: Db;
  /** The shared Mumbai patient DB, clinic_app role (DEFAULT_PATIENT_DATABASE_URL). */
  defaultPatientDatabaseUrl: string;
  /** CLINIC_DB_ENCRYPTION_KEY (base64, 32 bytes), or keys already imported. */
  encryptionKey: string | ClinicDbKeys;
  /** Most patient DB pools kept open at once (LRU; the evicted pool is closed). Default 8. */
  maxPools?: number;
  /** Opens a pool for a URL. Default: createDb(url, { max: poolSize }). */
  connect?: (url: string) => DbHandle;
  /** Connections per patient DB pool for the default `connect`. Default 5 (Workers: use 1). */
  poolSize?: number;
}

export interface ClinicDbRouter {
  /** The clinic's patient DB (shared or BYO). Throws ClinicDbError('clinic_not_found'). */
  getClinicDb(clinicId: string): Promise<Db>;
  /**
   * The per-request check. Confirms in the control plane that ctx.userId is an ACTIVE member of
   * ctx.clinicId (else ClinicDbError('not_a_member')), refreshes the patient DB's mirrors if
   * they are older than the control plane or past refresh_after, and returns the patient DB.
   */
  ensureFresh(ctx: ClinicContext): Promise<Db>;
  /** ensureFresh + withClinic on the clinic's patient DB. */
  withClinic<T>(ctx: ClinicContext, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /**
   * A view of this router for ONE API call (T-117): it reads the clinic's route and checks the
   * mirror once, and shares the pools. ensureFresh() on it always reads again. Never keep it
   * after the call, and don't use it in a call that changes members or features and then relies
   * on withClinic() to bring the patient DB up to date.
   */
  forCall(): CallDbRouter;
  /** Open patient DB pools (for tests and metrics). */
  readonly size: number;
  /** Closes every pool this router opened. */
  close(): Promise<void>;
}

export interface CallDbRouter extends ClinicDbRouter {
  /** Hands over the row of clinicRouteQuery(), read in this call as this user in this clinic. */
  know(ctx: ClinicContext, row: Row | undefined): void;
}

/** The clinic's route, for readTogether(). `is_member` is about the user and clinic set there. */
export const clinicRouteQuery = (clinicId: string): SQL => sql`
    SELECT patient_db_url_enc, sync_version, is_member
      FROM app.clinic_patient_route(${clinicId}::uuid)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Route {
  enc: string | null;
  version: number;
  isMember: boolean;
}

function toRoute(r: Row | undefined): Route | null {
  if (!r) return null;
  return {
    enc: typeof r.patient_db_url_enc === 'string' ? r.patient_db_url_enc : null,
    version: Number(r.sync_version),
    isMember: r.is_member === true,
  };
}

interface Member {
  patient: Db;
  /** The control plane's version of the clinic's members and features. */
  version: number;
}

/** What the patient DB holds, as one value. Same source as readMirrorVersion(). */
const mirrorVersionValue = (clinicId: string): SQL =>
  sql`(SELECT to_jsonb(v) FROM app.clinic_mirror_version(${clinicId}::uuid) v)`;

function toMirrorVersion(held: unknown): { version: number; refreshAfter: Date | null } | null {
  if (!held) return null;
  const v = held as { version: number; refresh_after: string | null };
  return {
    version: Number(v.version),
    refreshAfter: v.refresh_after ? new Date(v.refresh_after) : null,
  };
}

/** Stops the first transaction of a call before it does anything: the mirror is out of date. */
class StaleMirror extends Error {}

export function createClinicDbRouter(opts: ClinicDbRouterOptions): ClinicDbRouter {
  const maxPools = opts.maxPools ?? 8;
  if (!Number.isInteger(maxPools) || maxPools < 1) throw new RangeError('maxPools must be >= 1');
  const connect = opts.connect ?? ((url: string) => createDb(url, { max: opts.poolSize ?? 5 }));
  /** URL → pool, least recently used first (Map keeps insertion order). */
  const pools = new Map<string, DbHandle>();
  /** ciphertext → plaintext URL, so a BYO URL is decrypted once per router. */
  const decrypted = new Map<string, string>();
  let keysP: Promise<ClinicDbKeys> | null = null;
  const keys = (): Promise<ClinicDbKeys> =>
    (keysP ??=
      typeof opts.encryptionKey === 'string'
        ? importClinicDbKeys(opts.encryptionKey)
        : Promise.resolve(opts.encryptionKey));

  function pool(url: string): Db {
    const hit = pools.get(url);
    if (hit) {
      pools.delete(url);
      pools.set(url, hit);
      return hit.db;
    }
    const handle = connect(url);
    pools.set(url, handle);
    while (pools.size > maxPools) {
      const [oldUrl, old] = pools.entries().next().value as [string, DbHandle];
      pools.delete(oldUrl);
      // In-flight queries get up to 5 s to finish before the pool closes.
      void old.sql.end({ timeout: 5 }).catch(() => undefined);
    }
    return handle.db;
  }

  async function resolve(clinicId: string, route: Route): Promise<Db> {
    if (route.enc === null) return pool(opts.defaultPatientDatabaseUrl);
    const cacheKey = `${clinicId}:${route.enc}`;
    let url = decrypted.get(cacheKey);
    if (url === undefined) {
      url = await decryptPatientDbUrl(await keys(), clinicId, route.enc);
      decrypted.set(cacheKey, url);
    }
    return pool(url);
  }

  function assertId(clinicId: string): void {
    if (!UUID.test(clinicId))
      throw new ClinicDbError('invalid_clinic_id', 'clinicId must be a uuid');
  }

  /** The control plane's word on this user and clinic, now. Refuses anyone but an active member. */
  async function memberRoute(ctx: ClinicContext, known?: Route | null): Promise<Member> {
    assertId(ctx.clinicId);
    const route =
      known === undefined
        ? toRoute((await readTogether(opts.control, ctx, [clinicRouteQuery(ctx.clinicId)]))[0]?.[0])
        : known;
    if (!route) throw new ClinicDbError('clinic_not_found', 'unknown clinic');
    if (!route.isMember) {
      throw new ClinicDbError('not_a_member', 'user is not an active member of this clinic');
    }
    return { version: route.version, patient: await resolve(ctx.clinicId, route) };
  }

  async function refresh(ctx: ClinicContext, patient: Db): Promise<void> {
    const snapshot = await takeMirrorSnapshot(opts.control, ctx.clinicId, ctx);
    if (!snapshot) {
      // Membership ended between the two control-plane reads.
      throw new ClinicDbError('not_a_member', 'user is not an active member of this clinic');
    }
    await applyMirrorSnapshot(patient, await keys(), snapshot);
  }

  /** withClinic, with the mirror checked in the same transaction, before `fn` starts. */
  async function checkedTx<T>(
    ctx: ClinicContext,
    { patient, version }: Member,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await withClinic(patient, ctx, fn, {
        value: mirrorVersionValue(ctx.clinicId),
        check: (held) => {
          if (mirrorIsStale(toMirrorVersion(held), version)) throw new StaleMirror();
        },
      });
    } catch (err) {
      if (!(err instanceof StaleMirror)) throw err;
    }
    await refresh(ctx, patient);
    return withClinic(patient, ctx, fn);
  }

  const router: ClinicDbRouter = {
    async getClinicDb(clinicId) {
      assertId(clinicId);
      const route = toRoute((await opts.control.execute<Row>(clinicRouteQuery(clinicId)))[0]);
      if (!route) throw new ClinicDbError('clinic_not_found', 'unknown clinic');
      return resolve(clinicId, route);
    },

    async ensureFresh(ctx) {
      const { patient, version } = await memberRoute(ctx);
      if (mirrorIsStale(await readMirrorVersion(patient, ctx.clinicId), version)) {
        await refresh(ctx, patient);
      }
      return patient;
    },

    async withClinic(ctx, fn) {
      return checkedTx(ctx, await memberRoute(ctx), fn);
    },

    forCall() {
      const known = new Map<string, Route | null>();
      const members = new Map<string, Promise<Member>>();
      /** Users and clinics whose mirror was found, or made, up to date in this call. */
      const fresh = new Set<string>();
      const keyOf = (ctx: ClinicContext) => `${ctx.userId}|${ctx.clinicId}`;
      const call: CallDbRouter = {
        know(ctx, row) {
          known.set(keyOf(ctx), toRoute(row));
        },
        getClinicDb: (clinicId) => router.getClinicDb(clinicId),
        async ensureFresh(ctx) {
          const key = keyOf(ctx);
          for (const seen of [known, members, fresh]) seen.delete(key);
          return router.ensureFresh(ctx);
        },
        async withClinic(ctx, fn) {
          const key = keyOf(ctx);
          let member = members.get(key);
          if (!member) {
            member = memberRoute(ctx, known.get(key));
            members.set(key, member);
            // A failed read is not an answer: the next one in this call asks again.
            member.catch(() => members.delete(key));
          }
          const found = await member;
          if (fresh.has(key)) return withClinic(found.patient, ctx, fn);
          return checkedTx(ctx, found, (tx) => {
            fresh.add(key);
            return fn(tx);
          });
        },
        forCall: () => router.forCall(),
        get size() {
          return router.size;
        },
        close: () => router.close(),
      };
      return call;
    },

    get size() {
      return pools.size;
    },

    async close() {
      const all = [...pools.values()];
      pools.clear();
      decrypted.clear();
      await Promise.all(all.map((h) => h.sql.end({ timeout: 5 }).catch(() => undefined)));
    },
  };
  return router;
}
