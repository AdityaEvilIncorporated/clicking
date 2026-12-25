-- T-145 · patient 0034: the clinic's owner can take a copy of everything the clinic recorded, also of
-- features that are switched off.
--
-- A dock migration calls this once for each table that holds such records, after enable_dock_rls():
--   SELECT app.let_owner_download('public.dk_billing_day_closes');
-- It adds one policy for SELECT only. The rows show only in a transaction that says it is the
-- download (app.clinic_export = 'on', set by apps/api/src/clinic-export-routes.ts and nowhere else)
-- and only to an owner of that clinic. Every other request sees what it saw before: a switched-off
-- feature stays closed. Tables with keep_dock_records_readable() (patient 0025) don't need this.

CREATE FUNCTION app.is_owner_download() RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(current_setting('app.clinic_export', true) = 'on'
                  AND app.current_clinic_role() = 'owner', false)
$$;
REVOKE ALL ON FUNCTION app.is_owner_download() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_owner_download() TO clinic_app;

CREATE FUNCTION app.let_owner_download(p_table regclass) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  -- Only a table that enable_dock_rls() has checked and locked down, as in patient 0025.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'dock_isolation'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'clinic_id' AND a.attnotnull
                         AND a.atttypid = 'uuid'::regtype AND NOT a.attisdropped
     WHERE c.oid = p_table AND c.relname LIKE 'dk\_%' AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION '% needs app.enable_dock_rls() first', p_table;
  END IF;
  EXECUTE format(
    'CREATE POLICY owner_download ON %s FOR SELECT TO clinic_app '
    'USING (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.is_owner_download()))', p_table);
END
$$;
REVOKE ALL ON FUNCTION app.let_owner_download(regclass) FROM PUBLIC;
