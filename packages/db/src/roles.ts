/** Database roles created by the migrations. Login and password are set per environment. */
export const DB_ROLES = {
  /** The API's role, in both DBs: not superuser, not owner, NOBYPASSRLS. */
  app: 'clinic_app',
  /** Better Auth's role (control plane): auth tables only. */
  auth: 'clinic_auth',
  /** The event_outbox dispatcher (patient 0006): delivery columns of event_outbox only. */
  outbox: 'clinic_outbox',
  /** The ambient-scribe audio sweeper (dock migration): EXECUTE on dk_ambient_scribe_record_sweep only. */
  scribeSweeper: 'clinic_scribe_sweeper',
  /** The mirror sync worker (control 0004): the sync queue and any clinic's snapshot. */
  sync: 'clinic_sync',
  /** NOLOGIN owner of the SECURITY DEFINER helpers. */
  security: 'clinic_security',
} as const;
