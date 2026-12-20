-- T-029 · patient 0009: encrypted object storage in the patient DB (D-031 no-Google fallback).
-- Backs createPostgresStorage() in @clinic-os/station/storage (same ObjectStorage interface as
-- the GCS adapter). Bodies are AES-256-GCM ciphertext made in the app (key HKDF-derived from
-- CLINIC_DB_ENCRYPTION_KEY, context `storage`); this DB never sees a plaintext body or the key.
--
-- Keys: `<root>/<clinic_id>/<rest>` (clinics/<id>/rx/…, scribe-audio/<id>/<session>/…).
-- Two tables, same shape, split by key so backups can leave raw audio out (AGENTS A: raw audio
-- is deleted ≤ 5 min after the consultation, so it must never sit in a 14-day backup):
--   storage_objects    durable files (Rx PDFs, signatures).
--   storage_transient  raw audio: scribe-audio/<id>/… (T-020) and clinics/<id>/audio/….
--                      infra/backup/pg-backup.sh dumps its schema but never its rows.
-- Delete is a real DELETE (no soft delete, no tombstone, no history table).
--
-- Roles:
--   clinic_app              both tables, rows of app.current_clinic_id() only (RLS).
--   clinic_storage_sweeper  the 5-minute audio sweeper (T-020 cron): storage_transient ONLY,
--                           across clinics, and never the ciphertext column (it can list,
--                           delete and write empty markers, not read audio). Narrow like
--                           clinic_outbox (0006): NOSUPERUSER, NOBYPASSRLS, member of nothing.
--
-- If T-020/T-021/T-009 land patient migrations first, renumber this file at merge.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_storage_sweeper') THEN
    CREATE ROLE clinic_storage_sweeper NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'clinic_storage_sweeper'
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'clinic_storage_sweeper must not be superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
    WHERE r.rolname = 'clinic_storage_sweeper'
  ) THEN
    RAISE EXCEPTION 'clinic_storage_sweeper must not be a member of any role';
  END IF;
END
$$;

-- app: the CHECK constraints call app.storage_key_is_transient().
GRANT USAGE ON SCHEMA app, public TO clinic_storage_sweeper;

-- Which table a key belongs to. IMMUTABLE so CHECK constraints can use it; mirrored in
-- packages/station/src/storage/postgres.ts (isTransientKey).
CREATE FUNCTION app.storage_key_is_transient(p_key text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT split_part(p_key, '/', 1) = 'scribe-audio'
      OR (split_part(p_key, '/', 1) = 'clinics' AND split_part(p_key, '/', 3) = 'audio')
$$;
REVOKE ALL ON FUNCTION app.storage_key_is_transient(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.storage_key_is_transient(text) TO clinic_app, clinic_storage_sweeper;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['storage_objects', 'storage_transient'] LOOP
    EXECUTE format($ddl$
      CREATE TABLE public.%1$I (
        clinic_id uuid NOT NULL REFERENCES public.clinic_mirror (clinic_id),
        key text NOT NULL,
        content_type text NOT NULL,
        size integer NOT NULL,
        ciphertext bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (clinic_id, key),
        -- Same key rules as assertValidKey(), plus <root>/<clinic_id>/<rest>.
        CONSTRAINT %1$s_key_shape CHECK (
          octet_length(key) <= 1024
          AND key ~ '^[A-Za-z0-9][A-Za-z0-9._/-]*$'
          AND key !~ '(^|/)\.{1,2}(/|$)' AND key !~ '//' AND key !~ '/$'
          AND split_part(key, '/', 2) = clinic_id::text
          AND split_part(key, '/', 3) <> ''
        ),
        CONSTRAINT %1$s_content_type CHECK (
          octet_length(content_type) BETWEEN 1 AND 255 AND content_type !~ '[[:cntrl:]]'
        ),
        -- Hard ceiling; the adapter's per-object cap (default 5 MB) is lower.
        CONSTRAINT %1$s_size CHECK (size BETWEEN 0 AND 26214400),
        -- version byte (1) + IV (12) + body + GCM tag (16): a plaintext body can't slip in.
        CONSTRAINT %1$s_ciphertext CHECK (
          octet_length(ciphertext) = size + 29 AND get_byte(ciphertext, 0) = 1
        )
      )$ddl$, t);
    PERFORM app.force_rls(format('public.%I', t)::regclass);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO clinic_app', t);
    EXECUTE format(
      'CREATE POLICY clinic_isolation ON public.%I FOR ALL TO clinic_app '
      'USING (clinic_id = app.current_clinic_id()) WITH CHECK (clinic_id = app.current_clinic_id())', t);
  END LOOP;
END
$$;

ALTER TABLE public.storage_objects
  ADD CONSTRAINT storage_objects_not_audio CHECK (NOT app.storage_key_is_transient(key));
ALTER TABLE public.storage_transient
  ADD CONSTRAINT storage_transient_audio_only CHECK (app.storage_key_is_transient(key));

-- The sweeper: every clinic's raw-audio rows, but no ciphertext reads and no other table.
-- No UPDATE: replacing a ciphertext in place would need SELECT on it; the sweeper's put is
-- DELETE + INSERT instead.
GRANT SELECT (clinic_id, key, content_type, size, created_at, updated_at),
      INSERT (clinic_id, key, content_type, size, ciphertext),
      DELETE
  ON public.storage_transient TO clinic_storage_sweeper;
CREATE POLICY audio_sweeper ON public.storage_transient FOR ALL TO clinic_storage_sweeper
  USING (true) WITH CHECK (true);

CREATE INDEX storage_transient_created_at ON public.storage_transient (created_at);
