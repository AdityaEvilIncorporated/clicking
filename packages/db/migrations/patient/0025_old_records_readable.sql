-- T-123 · patient 0025: records made with a dock stay readable after the dock is switched off.
--
-- A dock migration calls this once for each table that holds such records, after enable_dock_rls():
--   SELECT app.keep_dock_records_readable('public.dk_billing_invoices');
-- It adds one policy for SELECT only: a member still reads the own clinic's rows. The
-- dock_isolation policy is unchanged and is the only one that allows INSERT, UPDATE and DELETE, so
-- while the dock is off nothing can be added, changed or removed. Which roles may read which
-- records is decided by the dock's API, as it is while the dock is on.

CREATE FUNCTION app.keep_dock_records_readable(p_table regclass) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  -- Only a table that enable_dock_rls() has checked and locked down: a dk_ table in public, with
  -- clinic_id uuid NOT NULL and forced row security.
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
    'CREATE POLICY old_records_read ON %s FOR SELECT TO clinic_app '
    'USING (clinic_id = (SELECT app.current_clinic_id()))', p_table);
END
$$;
REVOKE ALL ON FUNCTION app.keep_dock_records_readable(regclass) FROM PUBLIC;
