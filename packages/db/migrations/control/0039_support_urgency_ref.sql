-- T-167 · control 0039: support urgency + error reference + doctor credential sync helper.
-- Zero PHI: error_ref holds only an opaque server support code (e.g. ERR-...), never patient data.

ALTER TABLE public.support_submissions
  ADD COLUMN urgency text NOT NULL DEFAULT 'normal'
    CHECK (urgency IN ('normal', 'urgent')),
  ADD COLUMN error_ref text
    CHECK (error_ref IS NULL OR length(error_ref) <= 40);

ALTER TABLE public.support_submissions
  DROP CONSTRAINT support_submissions_category_check,
  ADD CONSTRAINT support_submissions_category_check
    CHECK (category IN (
      'demo',
      'pricing',
      'general',
      'bug',
      'billing_print',
      'scribe',
      'appointments',
      'lab',
      'reception',
      'other'
    ));

CREATE INDEX support_submissions_urgency_status_idx
  ON public.support_submissions (urgency, status, created_at DESC)
  WHERE urgency = 'urgent';

-- Copy a doctor's own credentials (registration, council, qualifications, specialty, signature)
-- from one active doctor membership to their other active doctor memberships while preserving
-- each target clinic's own cabin. Never touches another user's rows.
CREATE FUNCTION app.sync_own_doctor_profile(p_source_clinic_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := app.current_user_id();
  v_src jsonb;
  v_creds jsonb;
  v_updated integer;
BEGIN
  IF v_user_id IS NULL OR p_source_clinic_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT m.doctor_profile
    INTO v_src
    FROM public.clinic_memberships m
   WHERE m.clinic_id = p_source_clinic_id
     AND m.user_id = v_user_id
     AND m.role = 'doctor'
     AND m.active
     AND m.doctor_profile IS NOT NULL
   LIMIT 1;

  IF v_src IS NULL THEN
    RETURN 0;
  END IF;

  v_creds := v_src - 'cabin';

  UPDATE public.clinic_memberships m
     SET doctor_profile =
       (CASE
          WHEN v_creds->>'signature_url' IS NULL AND m.doctor_profile->>'signature_url' IS NOT NULL
            THEN v_creds || jsonb_build_object('signature_url', m.doctor_profile->'signature_url')
          ELSE v_creds
        END)
       || (CASE
             WHEN m.doctor_profile ? 'cabin'
               THEN jsonb_build_object('cabin', m.doctor_profile->'cabin')
             ELSE '{}'::jsonb
           END)
   WHERE m.user_id = v_user_id
     AND m.clinic_id <> p_source_clinic_id
     AND m.role = 'doctor'
     AND m.active
     AND m.doctor_profile IS NOT NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END
$$;

REVOKE ALL ON FUNCTION app.sync_own_doctor_profile(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sync_own_doctor_profile(uuid) TO clinic_app;
