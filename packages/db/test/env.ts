import { DEV_CONTROL_DATABASE_URL, DEV_PATIENT_DATABASE_URL } from '../src/index';
import { DB_ROLES } from '../src/roles';
import { DEV_ROLE_PASSWORD } from '../src/dev';

/*
 * Throwaway test databases (loopback only, see global-setup), D-024 topology:
 *   control  clinic_os_test_control  on the control server  (127.0.0.1:5432)
 *   patient  clinic_os_test_patient  on the patient server  (127.0.0.1:5434): the shared patient DB
 *   byo      clinic_os_test_byo      on the control server: a clinic's own patient DB (BYO). It
 *            shares a server (and so the cluster-wide roles) with the control plane on purpose:
 *            both migration sets must coexist there.
 * Every database is owned and migrated by clinic_migrator: NOSUPERUSER, NOBYPASSRLS, CREATEROLE,
 * like the owner role of a managed Postgres (Supabase/Aiven), never the local superuser.
 */
export const MIGRATOR = 'clinic_migrator';

const at = (base: string, db: string, user: string): string => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  u.username = user;
  u.password = DEV_ROLE_PASSWORD;
  return u.toString();
};
const adminAt = (base: string): string => {
  const u = new URL(base);
  u.pathname = '/postgres';
  return u.toString();
};

export const DBS = {
  control: { base: DEV_CONTROL_DATABASE_URL, name: 'clinic_os_test_control' },
  patient: { base: DEV_PATIENT_DATABASE_URL, name: 'clinic_os_test_patient' },
  byo: { base: DEV_CONTROL_DATABASE_URL, name: 'clinic_os_test_byo' },
} as const;
export type DbName = keyof typeof DBS;

/** Superuser URLs of the two local servers (create/drop databases and the migrator role only). */
export const ADMIN_URLS = [adminAt(DEV_CONTROL_DATABASE_URL), adminAt(DEV_PATIENT_DATABASE_URL)];

export const ownerUrl = (db: DbName): string => at(DBS[db].base, DBS[db].name, MIGRATOR);
export const roleUrl = (db: DbName, role: string): string => at(DBS[db].base, DBS[db].name, role);

export const CONTROL_OWNER_URL = ownerUrl('control');
export const PATIENT_OWNER_URL = ownerUrl('patient');
export const BYO_OWNER_URL = ownerUrl('byo');
export const CONTROL_APP_URL = roleUrl('control', DB_ROLES.app);
export const CONTROL_AUTH_URL = roleUrl('control', DB_ROLES.auth);
export const CONTROL_SYNC_URL = roleUrl('control', DB_ROLES.sync);
export const PATIENT_APP_URL = roleUrl('patient', DB_ROLES.app);
export const PATIENT_OUTBOX_URL = roleUrl('patient', DB_ROLES.outbox);
export const BYO_APP_URL = roleUrl('byo', DB_ROLES.app);
/** The audio sweeper's role (patient 0010, T-029). */
export const PATIENT_SWEEPER_URL = roleUrl('patient', DB_ROLES.storageSweeper);
export const BYO_SWEEPER_URL = roleUrl('byo', DB_ROLES.storageSweeper);
