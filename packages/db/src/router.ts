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
import { sql } from 'drizzle-orm';
import {
  createDb,
  withClinic,
  type ClinicContext,
  type Db,
  type DbHandle,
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
  /** Open patient DB pools (for tests and metrics). */
  readonly size: number;
  /** Closes every pool this router opened. */
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Route {
  enc: string | null;
  version: number;
  isMember: boolean;
}

type Row = Record<string, unknown>;

async function readRoute(q: Db | Tx, clinicId: string): Promise<Route | null> {
  const rows = await q.execute<Row>(sql`
    SELECT patient_db_url_enc, sync_version, is_member
      FROM app.clinic_patient_route(${clinicId}::uuid)`);
  const r = rows[0];
  if (!r) return null;
  return {
    enc: typeof r.patient_db_url_enc === 'string' ? r.patient_db_url_enc : null,
    version: Number(r.sync_version),
    isMember: r.is_member === true,
  };
}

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

  const router: ClinicDbRouter = {
    async getClinicDb(clinicId) {
      assertId(clinicId);
      const route = await readRoute(opts.control, clinicId);
      if (!route) throw new ClinicDbError('clinic_not_found', 'unknown clinic');
      return resolve(clinicId, route);
    },

    async ensureFresh(ctx) {
      assertId(ctx.clinicId);
      const route = await withClinic(opts.control, ctx, (tx) => readRoute(tx, ctx.clinicId));
      if (!route) throw new ClinicDbError('clinic_not_found', 'unknown clinic');
      if (!route.isMember) {
        throw new ClinicDbError('not_a_member', 'user is not an active member of this clinic');
      }
      const patient = await resolve(ctx.clinicId, route);
      if (mirrorIsStale(await readMirrorVersion(patient, ctx.clinicId), route.version)) {
        const snapshot = await takeMirrorSnapshot(opts.control, ctx.clinicId, ctx);
        if (!snapshot) {
          // Membership ended between the two control-plane reads.
          throw new ClinicDbError('not_a_member', 'user is not an active member of this clinic');
        }
        await applyMirrorSnapshot(patient, await keys(), snapshot);
      }
      return patient;
    },

    async withClinic(ctx, fn) {
      return withClinic(await router.ensureFresh(ctx), ctx, fn);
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
