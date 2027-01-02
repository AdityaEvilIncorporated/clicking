-- T-191 · control 0050: a Super Admin may switch off the voice test for one clinic (D-068).
-- Zero PHI. Run it before the API that uses it.
--
-- Paid Google (0031) needs the clinic's latest test on this path to pass. From here a Super Admin can
-- lift that one condition for one clinic, with a saved reason, in the same append-only list as the
-- prescription checks (0049). It stays needed at every other clinic. Everything else 0031 asks for
-- stays: the agreement, the patient notice, Google's memory copy, the monthly limit, two clinics at
-- most, and the patient's own agreement in the patient database (patient 0031). The India-only
-- scribe keeps its test without exception (0007, 0024).

ALTER TABLE clinic_check_changes
  DROP CONSTRAINT clinic_check_changes_check_id_check,
  ADD CONSTRAINT clinic_check_changes_check_id_check
    CHECK (check_id IN ('allergy', 'duplicate', 'max_dose', 'schedule', 'missing_dose', 'voice_test'));

-- Is the voice test switched off for this clinic? The newest row counts; no row means it is needed.
CREATE FUNCTION app.voice_test_off(p_clinic_id uuid) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce((
    SELECT k.off FROM public.clinic_check_changes k
     WHERE k.clinic_id = p_clinic_id AND k.check_id = 'voice_test'
     ORDER BY k.changed_at DESC, k.id DESC
     LIMIT 1), false)
$$;
REVOKE ALL ON FUNCTION app.voice_test_off(uuid) FROM PUBLIC;

-- As in 0042, but the test may be switched off. The switch, every recording and every call to Google
-- ask this again, so voice stops at once when the test is needed again.
CREATE OR REPLACE FUNCTION app.google_scribe_missing(g public.clinic_google_scribe) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN NOT g.agreement_in_use THEN 'google_agreement_missing'
    WHEN (SELECT a.voice_outside_india IS NOT TRUE FROM public.clinic_agreements a
           WHERE a.clinic_id = g.clinic_id ORDER BY a.agreed_at DESC LIMIT 1) THEN 'google_agreement_missing'
    WHEN NOT g.consent_in_use THEN 'google_consent_form_missing'
    WHEN NOT g.memory_copy_off THEN 'google_memory_on'
    WHEN NOT app.google_scribe_test_passed(g.clinic_id, g.model_id)
         AND NOT app.voice_test_off(g.clinic_id) THEN 'google_test_missing'
  END
$$;

-- As in 0031, plus `untested`: voice works here without a passed test, and the doctor is told.
CREATE OR REPLACE FUNCTION app.google_scribe_status(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
           'model_id', x.model_id,
           'refusal', coalesce(x.missing, CASE WHEN x.left_paise <= 0 THEN 'google_limit_reached' END),
           'start_refusal', coalesce(x.missing, CASE WHEN x.left_paise < 2000 THEN 'google_limit_reached' END),
           'test_only', x.test_only,
           'untested', x.untested)
    FROM (
      SELECT g.model_id,
             app.google_scribe_missing(g) AS missing,
             g.monthly_limit_inr * 100 - app.google_scribe_spent_paise(g.clinic_id) AS left_paise,
             NOT EXISTS (SELECT 1 FROM public.system_settings s
                          WHERE s.id = 1 AND s.data_mode <> 'synthetic') AS test_only,
             NOT app.google_scribe_test_passed(g.clinic_id, g.model_id) AS untested
        FROM public.clinic_google_scribe g
       WHERE g.clinic_id = p_clinic_id AND g.enabled
         AND ((g.clinic_id = app.current_clinic_id() AND app.current_clinic_role() IS NOT NULL)
              OR app.is_super_admin())
    ) x
$$;
