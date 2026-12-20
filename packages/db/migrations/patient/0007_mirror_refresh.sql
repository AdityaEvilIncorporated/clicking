-- T-018 · patient 0007: signed refresh of the control-plane mirrors (D-024).
--
-- The API (or the sync worker) takes a snapshot of a clinic's enabled docks and active members
-- from the control plane (control 0004, app.mirror_snapshot), signs the JSON text with
-- HMAC-SHA256 under a key derived from CLINIC_DB_ENCRYPTION_KEY (packages/db/src/mirror.ts),
-- and calls app.apply_clinic_mirror(payload, signature) as clinic_app. This function:
--   * refuses a missing or wrong signature (so SQL injection as clinic_app can't add itself to
--     another clinic's membership mirror or switch docks on);
--   * refuses a snapshot that is older than the one applied (version, then snapshot time), so a
--     replayed old snapshot can't bring back a removed member;
--   * replaces the clinic's dock and member rows, and registers the clinic (clinic_mirror) on its
--     first refresh.
-- The verification key lives in app.mirror_key, readable only by clinic_security. The migration
-- owner installs it (app.install_mirror_key, called by `pnpm --filter @clinic-os/db migrate`
-- and by BYO onboarding with the same derived key).

CREATE TABLE app.mirror_key (
  id           integer PRIMARY KEY CHECK (id = 1),
  key          bytea NOT NULL CHECK (length(key) = 32),
  installed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON app.mirror_key FROM PUBLIC;
GRANT SELECT ON app.mirror_key TO clinic_security;

-- Owner only (not granted to any app role).
CREATE FUNCTION app.install_mirror_key(p_key bytea) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  INSERT INTO app.mirror_key (id, key) VALUES (1, p_key)
  ON CONFLICT (id) DO UPDATE SET key = EXCLUDED.key, installed_at = now()
$$;
REVOKE ALL ON FUNCTION app.install_mirror_key(bytea) FROM PUBLIC;

-- pgcrypto's hmac(), wherever the extension lives (public locally/Aiven, `extensions` on
-- Supabase). Resolved once, here, so no SECURITY DEFINER function needs a wide search_path.
DO $$
DECLARE v_schema text;
BEGIN
  SELECT n.nspname INTO v_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
   WHERE e.extname = 'pgcrypto';
  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'pgcrypto is required in a patient DB';
  END IF;
  EXECUTE format(
    'CREATE FUNCTION app.hmac_sha256(p_data bytea, p_key bytea) RETURNS bytea '
    'LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog '
    'AS $f$ SELECT %I.hmac(p_data, p_key, ''sha256'') $f$', v_schema);
END
$$;
REVOKE ALL ON FUNCTION app.hmac_sha256(bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.hmac_sha256(bytea, bytea) TO clinic_security;

CREATE FUNCTION app.apply_clinic_mirror(p_payload text, p_signature text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_key bytea;
  v jsonb;
  v_clinic uuid;
  v_version bigint;
  v_snapshot timestamptz;
  v_cur record;
BEGIN
  SELECT k.key INTO v_key FROM app.mirror_key k WHERE k.id = 1;
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'mirror key is not installed in this patient DB'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_payload IS NULL OR p_signature IS NULL OR p_signature !~ '^[0-9a-f]{64}$'
     OR app.hmac_sha256(convert_to(p_payload, 'UTF8'), v_key) <> decode(p_signature, 'hex') THEN
    RAISE EXCEPTION 'mirror snapshot signature is invalid'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v := p_payload::jsonb;
  IF (v ->> 'v') IS DISTINCT FROM '1' OR jsonb_typeof(v -> 'docks') <> 'array'
     OR jsonb_typeof(v -> 'members') <> 'array' THEN
    RAISE EXCEPTION 'mirror snapshot has an unknown shape' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_clinic := (v ->> 'clinic_id')::uuid;
  v_version := (v ->> 'version')::bigint;
  v_snapshot := (v ->> 'snapshot_at')::timestamptz;

  SELECT m.version, m.snapshot_at INTO v_cur
    FROM public.clinic_mirror m WHERE m.clinic_id = v_clinic FOR UPDATE;
  IF FOUND AND (v_cur.version > v_version
                OR (v_cur.version = v_version AND v_cur.snapshot_at >= v_snapshot)) THEN
    RETURN false; -- older or same snapshot: nothing to do
  END IF;

  INSERT INTO public.clinic_mirror (clinic_id, version, snapshot_at, refresh_after, synced_at)
  VALUES (v_clinic, v_version, v_snapshot, (v ->> 'refresh_after')::timestamptz, now())
  ON CONFLICT (clinic_id) DO UPDATE
    SET version = EXCLUDED.version, snapshot_at = EXCLUDED.snapshot_at,
        refresh_after = EXCLUDED.refresh_after, synced_at = now();

  DELETE FROM public.clinic_docks_cache WHERE clinic_id = v_clinic;
  INSERT INTO public.clinic_docks_cache (clinic_id, dock_id, expires_at)
  SELECT v_clinic, d ->> 'dock_id', (d ->> 'expires_at')::timestamptz
    FROM jsonb_array_elements(v -> 'docks') AS d;

  DELETE FROM public.clinic_members_cache WHERE clinic_id = v_clinic;
  INSERT INTO public.clinic_members_cache (clinic_id, user_id, role)
  SELECT v_clinic, (m ->> 'user_id')::uuid, m ->> 'role'
    FROM jsonb_array_elements(v -> 'members') AS m;
  RETURN true;
END
$$;

-- What the API compares with the control plane's version on each request.
CREATE FUNCTION app.clinic_mirror_version(p_clinic_id uuid)
RETURNS TABLE (version bigint, snapshot_at timestamptz, refresh_after timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT m.version, m.snapshot_at, m.refresh_after FROM public.clinic_mirror m
   WHERE m.clinic_id = p_clinic_id
$$;

ALTER FUNCTION app.apply_clinic_mirror(text, text) OWNER TO clinic_security;
ALTER FUNCTION app.clinic_mirror_version(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.apply_clinic_mirror(text, text), app.clinic_mirror_version(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_clinic_mirror(text, text), app.clinic_mirror_version(uuid)
  TO clinic_app;

GRANT INSERT, UPDATE, DELETE ON clinic_mirror, clinic_docks_cache, clinic_members_cache TO clinic_security;
CREATE POLICY security_write ON clinic_mirror FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_write ON clinic_docks_cache FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_write ON clinic_members_cache FOR ALL TO clinic_security USING (true) WITH CHECK (true);
