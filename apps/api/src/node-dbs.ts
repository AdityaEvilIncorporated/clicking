import { createDb, type Db, type DbHandle } from '@clinic-os/db/client';
import { createClinicDbRouter, type ClinicDbRouter } from '@clinic-os/db/router';
import type { SharedObjects } from './index';

/*
 * Connections and sign-in objects that live as long as the API on our own server (T-117). Making
 * them for every call was a large part of the call's processing.
 *
 * Shared: open connections, the sign-in library set up with our settings, and the storage client.
 * Never shared: who is signed in, their clinic, its features, its route, or a patient's data. Each
 * transaction sets its own user and clinic, and Postgres forgets both when it ends, as it already
 * had to behind PgBouncer.
 */

/** As in PgBouncer (infra/server/api.sh), so that calls wait here and not in its queue. */
const POOL = { control: 8, patient: 8, auth: 4 };
/** Below PgBouncer's and the network's own limits, so that no dead connection is picked up. */
const IDLE_SECONDS = 60;
/** Clinics with their own database are few. Closing a pool could cut off another call's work. */
const MAX_PATIENT_DBS = 64;

interface Open {
  control: DbHandle;
  clinicDb: ClinicDbRouter;
  defaultPatient: DbHandle;
}

export function createSharedObjects(): SharedObjects & { close(): Promise<void> } {
  const open = new Map<string, Open>();
  const auths = new Map<string, DbHandle>();
  let settings: { key: string; kept: ReturnType<SharedObjects['forSettings']> } | undefined;
  const connect = (url: string, max: number) => createDb(url, { max, idleSeconds: IDLE_SECONDS });

  function databases(control: string, patient: string, encryptionKey: string): Open {
    const id = JSON.stringify([control, patient, encryptionKey]);
    let found = open.get(id);
    if (!found) {
      const handle = connect(control, POOL.control);
      const defaultPatient = connect(patient, POOL.patient);
      found = {
        control: handle,
        defaultPatient,
        clinicDb: createClinicDbRouter({
          control: handle.db,
          defaultPatientDatabaseUrl: patient,
          encryptionKey,
          maxPools: MAX_PATIENT_DBS,
          connect: (url) => (url === patient ? defaultPatient : connect(url, POOL.patient)),
        }),
      };
      open.set(id, found);
    }
    return found;
  }

  return {
    async withDbs(urls, _ctx, fn) {
      if (!urls.control) throw new Error('CONTROL_DATABASE_URL is not configured');
      if (!urls.defaultPatient) throw new Error('DEFAULT_PATIENT_DATABASE_URL is not configured');
      if (!urls.encryptionKey) throw new Error('CLINIC_DB_ENCRYPTION_KEY is not configured');
      const o = databases(urls.control, urls.defaultPatient, urls.encryptionKey);
      return fn({
        control: o.control,
        clinicDb: o.clinicDb,
        getDefaultPatientDb: (): Db => o.defaultPatient.db,
      });
    },
    authDb(url) {
      let handle = auths.get(url);
      if (!handle) auths.set(url, (handle = connect(url, POOL.auth)));
      return handle;
    },
    forSettings(snapshot) {
      const key = JSON.stringify(snapshot);
      if (settings?.key !== key) settings = { key, kept: {} };
      return settings.kept;
    },
    async close() {
      const handles = [...open.values()].flatMap((o) => [o.control, o.defaultPatient]);
      await Promise.all([...open.values()].map((o) => o.clinicDb.close()));
      await Promise.all([...handles, ...auths.values()].map((h) => h.sql.end({ timeout: 2 })));
      open.clear();
      auths.clear();
    },
  };
}
