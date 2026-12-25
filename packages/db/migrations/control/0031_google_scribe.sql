-- T-095 · control 0031: paid Google writes the draft for one or two consenting clinics (D-033,
-- owner's decision 2026-12-25). Zero PHI: counts, seconds, a model name and rupees.
--
-- This path sends the sound of a visit to paid Google Cloud, which may handle it outside India. It
-- stands apart from the India-only gate of 0007, which does not change:
--   * one switch per clinic, off by default, changed by a Super Admin only, on for at most two;
--   * it goes on, and every single recording is let through, only while the owner has recorded that
--     the clinic agreement and the patient notice are in use and that Google's memory copy is off,
--     and the clinic's latest test on this path, one step from sound with the same model, passes;
--   * each clinic has a monthly limit in rupees. Every call is written down before the sound leaves.
-- The patient's own agreement lives in the patient database, which checks it there (patient 0031).

-- ───────────── Test runs on this path ─────────────

ALTER TABLE scribe_eval_runs
  DROP CONSTRAINT scribe_eval_runs_ai_mode_check,
  ADD CONSTRAINT scribe_eval_runs_ai_mode_check
    CHECK (ai_mode IN ('mock', 'dev_synthetic', 'vertex_mumbai', 'vertex_global')),
  ADD COLUMN model_id text CHECK (model_id ~ '^[a-z0-9][a-z0-9.-]{1,63}$'),
  ADD COLUMN reading text CHECK (reading IN ('one_step', 'text_first')),
  ADD CONSTRAINT scribe_eval_runs_google_says_how
    CHECK (ai_mode <> 'vertex_global' OR (model_id IS NOT NULL AND reading IS NOT NULL));

-- ───────────── The switch ─────────────

CREATE TABLE clinic_google_scribe (
  clinic_id          uuid PRIMARY KEY REFERENCES clinics (id),
  enabled            boolean NOT NULL DEFAULT false,
  model_id           text CHECK (model_id ~ '^[a-z0-9][a-z0-9.-]{1,63}$'),
  monthly_limit_inr  integer CHECK (monthly_limit_inr BETWEEN 50 AND 20000),
  -- What only the owner can know. Cleared when the system goes on real data.
  agreement_in_use   boolean NOT NULL DEFAULT false,
  consent_in_use     boolean NOT NULL DEFAULT false,
  memory_copy_off    boolean NOT NULL DEFAULT false,
  updated_by         uuid REFERENCES users (id),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (model_id IS NOT NULL AND monthly_limit_inr IS NOT NULL))
);

-- One row per call to Google, written before the sound is sent. cost_paise starts as the most the
-- call is expected to cost and is replaced by the real figure when Google answers. A call without
-- an answer keeps the first figure, because Google may still charge for it.
CREATE TABLE google_scribe_calls (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics (id),
  model_id    text NOT NULL,
  seconds     integer NOT NULL CHECK (seconds BETWEEN 0 AND 7200),
  cost_paise  integer NOT NULL CHECK (cost_paise BETWEEN 0 AND 1000000),
  started_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at  timestamptz
);
CREATE INDEX google_scribe_calls_month_idx ON google_scribe_calls (clinic_id, started_at);

SELECT app.force_rls('public.clinic_google_scribe');
SELECT app.force_rls('public.google_scribe_calls');

GRANT SELECT, INSERT, UPDATE ON clinic_google_scribe TO clinic_app;
CREATE POLICY app_super_admin ON clinic_google_scribe FOR ALL TO clinic_app
  USING (app.is_super_admin())
  WITH CHECK (app.is_super_admin() AND updated_by = app.current_user_id());
GRANT SELECT ON google_scribe_calls TO clinic_app;
CREATE POLICY app_super_admin ON google_scribe_calls FOR SELECT TO clinic_app
  USING (app.is_super_admin());

-- ───────────── The rule ─────────────

-- The clinic's latest test of this model on this path: the owner's clips, one step from sound,
-- 0 made-up doses and drug F1 >= 0.92, as in 0007.
CREATE FUNCTION app.google_scribe_test_passed(p_clinic_id uuid, p_model_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce((
    SELECT r.dataset = 'owner_clips'
       AND r.provider = 'vertex'
       AND r.reading = 'one_step'
       AND r.hallucinated_rows = 0
       AND r.report_sha256 IS NOT NULL
       AND CASE WHEN 2 * r.tp + r.fp + r.fn = 0 THEN false
                ELSE (2 * r.tp)::numeric / (2 * r.tp + r.fp + r.fn) >= 0.92 END
      FROM public.scribe_eval_runs r
     WHERE r.clinic_id = p_clinic_id AND r.ai_mode = 'vertex_global' AND r.model_id = p_model_id
     ORDER BY r.recorded_at DESC, r.id DESC
     LIMIT 1), false)
$$;

-- What is missing before sound may go to Google. NULL = nothing. The names are shown as sentences
-- by packages/scribe/src/google.ts.
CREATE FUNCTION app.google_scribe_missing(g public.clinic_google_scribe) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN NOT g.agreement_in_use THEN 'google_agreement_missing'
    WHEN NOT g.consent_in_use THEN 'google_consent_form_missing'
    WHEN NOT g.memory_copy_off THEN 'google_memory_on'
    WHEN NOT app.google_scribe_test_passed(g.clinic_id, g.model_id) THEN 'google_test_missing'
  END
$$;

-- This calendar month in India.
CREATE FUNCTION app.google_scribe_spent_paise(p_clinic_id uuid) RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(k.cost_paise), 0)
    FROM public.google_scribe_calls k
   WHERE k.clinic_id = p_clinic_id
     AND k.started_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
$$;

-- The switch goes on only when nothing is missing, and for at most two clinics. Off always works.
CREATE FUNCTION app.google_scribe_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_missing text;
BEGIN
  NEW.updated_at := now();
  IF NOT NEW.enabled THEN
    RETURN NEW;
  END IF;
  -- A new limit for a clinic that is already on needs no new check.
  IF TG_OP = 'UPDATE' AND OLD.enabled AND OLD.clinic_id = NEW.clinic_id
     AND (OLD.model_id, OLD.agreement_in_use, OLD.consent_in_use, OLD.memory_copy_off)
         IS NOT DISTINCT FROM
         (NEW.model_id, NEW.agreement_in_use, NEW.consent_in_use, NEW.memory_copy_off) THEN
    RETURN NEW;
  END IF;
  v_missing := app.google_scribe_missing(NEW);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'paid Google: %', v_missing
      USING ERRCODE = 'check_violation', CONSTRAINT = v_missing;
  END IF;
  -- One at a time, so two clinics switched on together can't both take the last place.
  PERFORM pg_advisory_xact_lock(hashtextextended('google-scribe-clinics', 0));
  IF (SELECT count(*) FROM public.clinic_google_scribe g
       WHERE g.enabled AND g.clinic_id <> NEW.clinic_id) >= 2 THEN
    RAISE EXCEPTION 'paid Google: two clinics have it already'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'google_two_clinics';
  END IF;
  -- A clinic uses one path at a time.
  UPDATE public.clinic_scribe_settings SET live = false WHERE clinic_id = NEW.clinic_id AND live;
  RETURN NEW;
END
$$;
CREATE TRIGGER clinic_google_scribe_check
  BEFORE INSERT OR UPDATE ON clinic_google_scribe
  FOR EACH ROW EXECUTE FUNCTION app.google_scribe_check();

CREATE FUNCTION app.scribe_one_path() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.clinic_google_scribe g
              WHERE g.clinic_id = NEW.clinic_id AND g.enabled) THEN
    RAISE EXCEPTION 'scribe gate: this clinic uses paid Google'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER clinic_scribe_settings_one_path
  BEFORE INSERT OR UPDATE ON clinic_scribe_settings
  FOR EACH ROW WHEN (NEW.live) EXECUTE FUNCTION app.scribe_one_path();

-- Ticks made while trying Soma say nothing about real patients, so a change of the data mode takes
-- them away and switches every clinic off.
CREATE FUNCTION app.google_scribe_data_mode_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.clinic_google_scribe
     SET enabled = false, agreement_in_use = false, consent_in_use = false;
  RETURN NULL;
END
$$;
CREATE TRIGGER system_settings_close_google_scribe
  AFTER UPDATE ON system_settings
  FOR EACH ROW WHEN (OLD.data_mode IS DISTINCT FROM NEW.data_mode)
  EXECUTE FUNCTION app.google_scribe_data_mode_changed();

-- ───────────── What the server asks ─────────────

-- NULL: this clinic does not use paid Google. Otherwise:
--   refusal        why no sound may be sent now, or null
--   start_refusal  the same, and also when so little is left that a long visit could pass the limit
CREATE FUNCTION app.google_scribe_status(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
           'model_id', x.model_id,
           'refusal', coalesce(x.missing, CASE WHEN x.left_paise <= 0 THEN 'google_limit_reached' END),
           'start_refusal', coalesce(x.missing, CASE WHEN x.left_paise < 2000 THEN 'google_limit_reached' END),
           'test_only', x.test_only)
    FROM (
      SELECT g.model_id,
             app.google_scribe_missing(g) AS missing,
             g.monthly_limit_inr * 100 - app.google_scribe_spent_paise(g.clinic_id) AS left_paise,
             NOT EXISTS (SELECT 1 FROM public.system_settings s
                          WHERE s.id = 1 AND s.data_mode <> 'synthetic') AS test_only
        FROM public.clinic_google_scribe g
       WHERE g.clinic_id = p_clinic_id AND g.enabled
         AND ((g.clinic_id = app.current_clinic_id() AND app.current_clinic_role() IS NOT NULL)
              OR app.is_super_admin())
    ) x
$$;

-- Asked right before the sound leaves, by the doctor whose recording it is. Checks everything again
-- and writes the call down. Returns {"call_id": …} or {"refusal": …}.
CREATE FUNCTION app.google_scribe_begin(p_model_id text, p_seconds integer, p_reserve_paise integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  g public.clinic_google_scribe;
  v_missing text;
  v_id uuid;
BEGIN
  IF app.current_clinic_role() IS NULL OR app.current_clinic_role() NOT IN ('owner', 'doctor') THEN
    RAISE EXCEPTION 'paid Google: doctors only' USING ERRCODE = '42501';
  END IF;
  -- The lock puts a clinic's calls in line, and a switch being turned off is waited for.
  SELECT * INTO g FROM public.clinic_google_scribe c
   WHERE c.clinic_id = app.current_clinic_id() AND c.enabled FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('refusal', 'scribe_not_live');
  END IF;
  v_missing := app.google_scribe_missing(g);
  IF v_missing IS NULL AND g.model_id IS DISTINCT FROM p_model_id THEN
    v_missing := 'google_test_missing';
  END IF;
  IF v_missing IS NULL
     AND app.google_scribe_spent_paise(g.clinic_id) >= g.monthly_limit_inr * 100 THEN
    v_missing := 'google_limit_reached';
  END IF;
  IF v_missing IS NOT NULL THEN
    RETURN jsonb_build_object('refusal', v_missing);
  END IF;
  INSERT INTO public.google_scribe_calls (clinic_id, model_id, seconds, cost_paise)
  VALUES (g.clinic_id, p_model_id, p_seconds, p_reserve_paise)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('call_id', v_id);
END
$$;

-- The real cost, once, for a call of the current clinic.
CREATE FUNCTION app.google_scribe_settle(p_call_id uuid, p_cost_paise integer) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.google_scribe_calls
     SET cost_paise = p_cost_paise, settled_at = clock_timestamp()
   WHERE id = p_call_id AND settled_at IS NULL AND clinic_id = app.current_clinic_id()
     AND app.current_clinic_role() IN ('owner', 'doctor')
$$;

REVOKE ALL ON FUNCTION app.google_scribe_test_passed(uuid, text),
  app.google_scribe_missing(public.clinic_google_scribe), app.google_scribe_spent_paise(uuid),
  app.google_scribe_check(), app.scribe_one_path(), app.google_scribe_data_mode_changed(),
  app.google_scribe_status(uuid), app.google_scribe_begin(text, integer, integer),
  app.google_scribe_settle(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.google_scribe_status(uuid),
  app.google_scribe_begin(text, integer, integer), app.google_scribe_settle(uuid, integer) TO clinic_app;
-- For the admin page. They run with the caller's rights, so only a Super Admin gets real answers.
GRANT EXECUTE ON FUNCTION app.google_scribe_test_passed(uuid, text),
  app.google_scribe_spent_paise(uuid) TO clinic_app;
