-- T-024 · patient 0011: prescription share tokens for C2 PIN-gated patient Rx cards (/p/rx/:token).
-- Stores ONLY the SHA-256 hash of the opaque URL token and the salted PBKDF2 hash of the 4-digit
-- PIN (zero raw token, zero raw PIN, zero PHI in URLs or storage keys).
-- Public C2 routes authenticate by token hash + PIN via two narrow SECURITY DEFINER helpers owned
-- by clinic_security (single-row lookup by exact 64-hex token_hash only; no list/enumeration path).

CREATE TABLE public.rx_share_tokens (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES public.clinic_mirror (clinic_id),
  prescription_id   uuid NOT NULL REFERENCES public.prescriptions (id) ON DELETE CASCADE,
  patient_id        uuid NOT NULL,
  token_hash        text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  pin_hash          text NOT NULL CHECK (btrim(pin_hash) <> ''),
  pdf_storage_key   text NOT NULL CHECK (
                      octet_length(pdf_storage_key) BETWEEN 1 AND 1024
                      AND split_part(pdf_storage_key, '/', 1) = 'clinics'
                      AND split_part(pdf_storage_key, '/', 2) = clinic_id::text
                      AND split_part(pdf_storage_key, '/', 3) = 'rx'
                    ),
  language          text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  clinic_name       text NOT NULL DEFAULT '',
  doctor_meta       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(doctor_meta) = 'object'),
  failed_attempts   integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until      timestamptz,
  expires_at        timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_accessed_at  timestamptz,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES public.patients (clinic_id, id)
);

CREATE INDEX rx_share_tokens_clinic_rx_idx
  ON public.rx_share_tokens (clinic_id, prescription_id, created_at DESC);
CREATE INDEX rx_share_tokens_expires_idx
  ON public.rx_share_tokens (expires_at);

SELECT app.force_rls('public.rx_share_tokens');

GRANT SELECT, INSERT, UPDATE, DELETE ON public.rx_share_tokens TO clinic_app;
CREATE POLICY clinic_isolation ON public.rx_share_tokens FOR ALL TO clinic_app
  USING (clinic_id = app.current_clinic_id())
  WITH CHECK (clinic_id = app.current_clinic_id());

-- Narrow read/update grants for clinic_security so the single-token SECURITY DEFINER helpers can
-- serve public C2 requests without giving clinic_app unauthenticated access to patient tables.
GRANT SELECT ON public.rx_share_tokens, public.prescriptions, public.patients TO clinic_security;
GRANT UPDATE (failed_attempts, locked_until, last_accessed_at) ON public.rx_share_tokens TO clinic_security;

CREATE POLICY security_read ON public.rx_share_tokens FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_update ON public.rx_share_tokens FOR UPDATE TO clinic_security
  USING (true) WITH CHECK (true);
CREATE POLICY security_read ON public.prescriptions FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON public.patients FOR SELECT TO clinic_security USING (true);

-- Strict single-row lookup by exact 64-hex SHA-256 token_hash. Cannot enumerate tokens.
CREATE FUNCTION app.lookup_rx_share_token(p_token_hash text)
RETURNS TABLE (
  id                    uuid,
  clinic_id             uuid,
  prescription_id       uuid,
  patient_id            uuid,
  pin_hash              text,
  pdf_storage_key       text,
  language              text,
  clinic_name           text,
  doctor_meta           jsonb,
  failed_attempts       integer,
  locked_until          timestamptz,
  expires_at            timestamptz,
  created_at            timestamptz,
  last_accessed_at      timestamptz,
  prescription_version  integer,
  structured_rx         jsonb,
  approved_at           timestamptz,
  patient_full_name     text,
  patient_age_years     integer,
  patient_sex           text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    t.id,
    t.clinic_id,
    t.prescription_id,
    t.patient_id,
    t.pin_hash,
    t.pdf_storage_key,
    t.language,
    t.clinic_name,
    t.doctor_meta,
    t.failed_attempts,
    t.locked_until,
    t.expires_at,
    t.created_at,
    t.last_accessed_at,
    p.version AS prescription_version,
    p.structured_rx,
    p.approved_at,
    pt.full_name AS patient_full_name,
    pt.age_years AS patient_age_years,
    pt.sex AS patient_sex
  FROM public.rx_share_tokens t
  JOIN public.prescriptions p
    ON p.id = t.prescription_id
   AND p.clinic_id = t.clinic_id
   AND p.status = 'approved'
  JOIN public.patients pt
    ON pt.id = t.patient_id
   AND pt.clinic_id = t.clinic_id
  WHERE p_token_hash IS NOT NULL
    AND p_token_hash ~ '^[0-9a-f]{64}$'
    AND t.token_hash = p_token_hash
  LIMIT 1
$$;

-- Atomically records a PIN verification attempt (success resets counters; failure increments and
-- locks for p_lock_minutes once p_max_attempts is reached). Uses FOR UPDATE to prevent races.
CREATE FUNCTION app.record_rx_share_attempt(
  p_token_hash    text,
  p_success       boolean,
  p_max_attempts  integer DEFAULT 5,
  p_lock_minutes  integer DEFAULT 15
)
RETURNS TABLE (
  failed_attempts   integer,
  locked_until      timestamptz,
  last_accessed_at  timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_row public.rx_share_tokens%ROWTYPE;
  v_max integer := GREATEST(1, COALESCE(p_max_attempts, 5));
  v_lock integer := GREATEST(1, COALESCE(p_lock_minutes, 15));
  v_next integer;
  v_until timestamptz;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT * INTO v_row
    FROM public.rx_share_tokens t
   WHERE t.token_hash = p_token_hash
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_success THEN
    UPDATE public.rx_share_tokens t
       SET failed_attempts = 0,
           locked_until = NULL,
           last_accessed_at = now()
     WHERE t.id = v_row.id
     RETURNING t.failed_attempts, t.locked_until, t.last_accessed_at
       INTO failed_attempts, locked_until, last_accessed_at;
    RETURN NEXT;
    RETURN;
  END IF;

  -- Already locked and lock has not expired: preserve lockout window.
  IF v_row.locked_until IS NOT NULL AND v_row.locked_until > now() THEN
    failed_attempts := v_row.failed_attempts;
    locked_until := v_row.locked_until;
    last_accessed_at := v_row.last_accessed_at;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_row.locked_until IS NOT NULL AND v_row.locked_until <= now() THEN
    v_next := 1;
  ELSE
    v_next := v_row.failed_attempts + 1;
  END IF;

  IF v_next >= v_max THEN
    v_until := now() + make_interval(mins => v_lock);
  ELSE
    v_until := NULL;
  END IF;

  UPDATE public.rx_share_tokens t
     SET failed_attempts = v_next,
         locked_until = v_until
   WHERE t.id = v_row.id
   RETURNING t.failed_attempts, t.locked_until, t.last_accessed_at
     INTO failed_attempts, locked_until, last_accessed_at;
  RETURN NEXT;
END
$$;

ALTER FUNCTION app.lookup_rx_share_token(text) OWNER TO clinic_security;
ALTER FUNCTION app.record_rx_share_attempt(text, boolean, integer, integer) OWNER TO clinic_security;

REVOKE ALL ON FUNCTION app.lookup_rx_share_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_rx_share_attempt(text, boolean, integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.lookup_rx_share_token(text) TO clinic_app;
GRANT EXECUTE ON FUNCTION app.record_rx_share_attempt(text, boolean, integer, integer) TO clinic_app;
