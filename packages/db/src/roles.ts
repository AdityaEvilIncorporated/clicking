/** Database roles created by the migrations. Login and password are set per environment. */
export const DB_ROLES = {
  /** The API's role, in both DBs: not superuser, not owner, NOBYPASSRLS. */
  app: 'clinic_app',
  /** Better Auth's role (control plane): auth tables only. */
  auth: 'clinic_auth',
  /** The event_outbox dispatcher (patient 0006): delivery columns of event_outbox only. */
  outbox: 'clinic_outbox',
  /** The 5-minute audio sweeper (patient 0009, T-029): storage_transient minus ciphertext only. */
  storageSweeper: 'clinic_storage_sweeper',
  /** The mirror sync worker (control 0004): the sync queue and any clinic's snapshot. */
  sync: 'clinic_sync',
  /** NOLOGIN owner of the SECURITY DEFINER helpers. */
  security: 'clinic_security',
} as const;
