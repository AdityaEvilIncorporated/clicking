/** Database roles created by migration 0001. Login and password are set per environment. */
export const DB_ROLES = {
  /** The API's role: not superuser, not owner, NOBYPASSRLS. */
  app: 'clinic_app',
  /** Better Auth's role: auth tables only. */
  auth: 'clinic_auth',
  /** NOLOGIN owner of the SECURITY DEFINER lookup helpers. */
  security: 'clinic_security',
} as const;
