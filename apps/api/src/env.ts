/** Worker bindings (T-015, T-018). Values are Worker secrets / `.dev.vars`; names match `.env.example`. */
export interface Env {
  /**
   * Control plane (users, clinics, memberships, plans, entitlements; never PHI, D-024), as the
   * clinic_app role (never the owner role). Add `?sslmode=require` for managed Postgres.
   */
  CONTROL_DATABASE_URL?: string;
  /** The shared Mumbai patient DB, clinic_app role. Clinics with their own DB override it. */
  DEFAULT_PATIENT_DATABASE_URL?: string;
  /** base64 32-byte key: decrypts clinics' own patient DB URLs and signs mirror refreshes. */
  CLINIC_DB_ENCRYPTION_KEY?: string;
  /** GCS asia-south1 (T-015): ambient-scribe audio (T-020), signatures, Rx PDFs. */
  GCP_SA_KEY_JSON?: string;
  GCS_BUCKET?: string;
  /** mock | dev_synthetic | vertex_mumbai (D-027, T-019). Unset = mock. */
  AI_MODE?: string;
}
