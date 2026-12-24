-- T-125 · control 0024: trying the ambient scribe on a system that holds only test data (D-048, D-052).
--
-- The rule of 0007 stays: with real data only a passing run of the India pipeline on the owner's
-- clips opens the scribe. This adds one narrower way in: on a database marked as a test system, in
-- test-data mode, a passing run of a real model through `dev_synthetic` counts too. The limits are
-- the same (0 made-up doses, drug F1 >= 0.92, owner's clips, report hash). The stand-in never counts.
--
-- The database can't see APP_ENV, so the mark is its answer to "is this production?". It starts off,
-- only the migration login can set it, and switching to real data clears it. A database nobody
-- marked, production included, behaves exactly as before. The API also refuses when APP_ENV is
-- production or missing.
--
--   Set it once, with the migration login:  UPDATE system_settings SET test_system = true;

ALTER TABLE system_settings
  ADD COLUMN test_system boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT system_settings_test_system_is_synthetic
    CHECK (NOT test_system OR data_mode = 'synthetic');

-- Runs as the caller, so current_user is who really asks.
CREATE FUNCTION app.system_settings_test_system() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.data_mode <> 'synthetic' THEN
    NEW.test_system := false;
  ELSIF NEW.test_system
    AND (TG_OP = 'INSERT' OR NOT OLD.test_system)
    AND NOT pg_has_role(
      current_user,
      (SELECT c.relowner FROM pg_class c WHERE c.oid = TG_RELID),
      'USAGE'
    )
  THEN
    RAISE EXCEPTION 'only the migration login may mark a test system'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER system_settings_test_system
  BEFORE INSERT OR UPDATE ON system_settings
  FOR EACH ROW EXECUTE FUNCTION app.system_settings_test_system();

-- May a run through `dev_synthetic` open the scribe here? The consult screen asks on every load.
CREATE FUNCTION app.scribe_test_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.system_settings s
     WHERE s.id = 1 AND s.test_system AND s.data_mode = 'synthetic')
$$;

-- The same limits as app.scribe_run_passes (0009), for a real model through dev_synthetic.
CREATE FUNCTION app.scribe_test_run_passes(r public.scribe_eval_runs) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT r.dataset = 'owner_clips'
     AND r.provider IN ('gemini_dev', 'vertex', 'azure_bedrock')
     AND r.ai_mode = 'dev_synthetic'
     AND r.hallucinated_rows = 0
     AND r.report_sha256 IS NOT NULL
     AND r.report_sha256 ~ '^[0-9a-f]{64}$'
     AND CASE WHEN 2 * r.tp + r.fp + r.fn = 0 THEN true
              ELSE (2 * r.tp)::numeric / (2 * r.tp + r.fp + r.fn) >= 0.92 END
$$;

-- As in 0007, plus the test-system way in. The settings row is locked while the switch is set, so
-- a change of the data mode at the same moment waits, and then closes this clinic too.
CREATE OR REPLACE FUNCTION app.scribe_gate_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  latest public.scribe_eval_runs;
BEGIN
  NEW.changed_at := now();
  IF NOT NEW.live THEN
    RETURN NEW;
  END IF;
  latest := app.latest_scribe_eval_run(NEW.clinic_id);
  IF latest.id IS NULL THEN
    RAISE EXCEPTION 'scribe gate: no eval run recorded for this clinic'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
  END IF;
  IF NEW.eval_run_id IS DISTINCT FROM latest.id THEN
    RAISE EXCEPTION 'scribe gate: eval_run_id must be the clinic''s latest eval run'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
  END IF;
  IF app.scribe_run_passes(latest) THEN
    RETURN NEW;
  END IF;
  IF app.scribe_test_run_passes(latest) THEN
    PERFORM 1 FROM public.system_settings s
      WHERE s.id = 1 AND s.test_system AND s.data_mode = 'synthetic'
      FOR SHARE;
    IF FOUND THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'scribe gate: latest eval run does not pass (0%% hallucinated doses, drug F1 >= 92%%, owner clips, India pipeline)'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
END
$$;

-- A newer run that does not open the gate here turns the scribe off for that clinic.
CREATE OR REPLACE FUNCTION app.scribe_run_recorded() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT (
    app.scribe_run_passes(NEW)
    OR (app.scribe_test_run_passes(NEW) AND app.scribe_test_allowed())
  ) THEN
    UPDATE public.clinic_scribe_settings
       SET live = false, eval_run_id = NEW.id, changed_by = NEW.recorded_by
     WHERE clinic_id = NEW.clinic_id AND live;
  END IF;
  RETURN NULL;
END
$$;

-- Changing the data mode, or taking the mark away, closes every clinic that was opened for a test.
-- Nothing opens it again by itself.
CREATE FUNCTION app.scribe_close_test_clinics() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.clinic_scribe_settings c
     SET live = false
   WHERE c.live
     AND app.scribe_run_passes(app.latest_scribe_eval_run(c.clinic_id)) IS NOT TRUE;
  RETURN NULL;
END
$$;
CREATE TRIGGER system_settings_close_test_scribe
  AFTER UPDATE ON system_settings
  FOR EACH ROW
  WHEN (OLD.data_mode IS DISTINCT FROM NEW.data_mode OR (OLD.test_system AND NOT NEW.test_system))
  EXECUTE FUNCTION app.scribe_close_test_clinics();

REVOKE ALL ON FUNCTION app.system_settings_test_system(), app.scribe_test_allowed(),
  app.scribe_test_run_passes(public.scribe_eval_runs), app.scribe_close_test_clinics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.scribe_test_allowed() TO clinic_app;
