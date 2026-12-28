-- T-161 · control 0037: public Contact Us enquiries & in-app Report a Problem inbox.
-- Stores contact enquiries from the landing page (kind = 'contact') and problem reports from
-- clinic staff across all roles (kind = 'problem'). Zero PHI: staff are reminded never to include
-- patient details.

CREATE TABLE public.support_submissions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           text NOT NULL CHECK (kind IN ('contact', 'problem')),
  status         text NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  clinic_id      uuid REFERENCES public.clinics (id) ON DELETE SET NULL,
  user_id        uuid REFERENCES public.users (id) ON DELETE SET NULL,
  reporter_role  text CHECK (reporter_role IS NULL OR reporter_role IN ('owner', 'doctor', 'receptionist', 'nurse', 'lab')),
  reporter_name  text NOT NULL CHECK (btrim(reporter_name) <> '' AND length(reporter_name) <= 120),
  reporter_email text CHECK (reporter_email IS NULL OR length(reporter_email) <= 160),
  contact_number text CHECK (contact_number IS NULL OR length(contact_number) <= 32),
  clinic_name    text CHECK (clinic_name IS NULL OR length(clinic_name) <= 160),
  category       text NOT NULL DEFAULT 'general'
                   CHECK (category IN ('demo', 'pricing', 'general', 'bug', 'billing_print', 'scribe', 'appointments', 'lab', 'other')),
  page_path      text CHECK (page_path IS NULL OR length(page_path) <= 200),
  subject        text NOT NULL CHECK (btrim(subject) <> '' AND length(subject) <= 160),
  message        text NOT NULL CHECK (btrim(message) <> '' AND length(message) <= 2000),
  admin_note     text CHECK (admin_note IS NULL OR length(admin_note) <= 1000),
  resolved_by    uuid REFERENCES public.users (id) ON DELETE SET NULL,
  resolved_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX support_submissions_status_created_idx
  ON public.support_submissions (status, created_at DESC);

CREATE INDEX support_submissions_kind_status_idx
  ON public.support_submissions (kind, status, created_at DESC);

CREATE INDEX support_submissions_clinic_idx
  ON public.support_submissions (clinic_id, created_at DESC)
  WHERE clinic_id IS NOT NULL;

SELECT app.force_rls('public.support_submissions');

GRANT SELECT, INSERT ON public.support_submissions TO clinic_app;
GRANT UPDATE (status, admin_note, resolved_by, resolved_at, updated_at)
  ON public.support_submissions TO clinic_app;

-- Any active clinic member (owner, doctor, receptionist, nurse, lab) may file a problem report
-- for their own clinic, and read back only the problem reports they filed themselves.
CREATE POLICY app_staff_insert ON public.support_submissions
  FOR INSERT TO clinic_app
  WITH CHECK (
    kind = 'problem'
    AND user_id = app.current_user_id()
    AND clinic_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.clinic_memberships m
       WHERE m.clinic_id = support_submissions.clinic_id
         AND m.user_id = app.current_user_id()
         AND m.active
    )
  );

CREATE POLICY app_staff_own_read ON public.support_submissions
  FOR SELECT TO clinic_app
  USING (kind = 'problem' AND user_id = app.current_user_id());

-- Super Admins and Support admins can read and triage every submission.
CREATE POLICY app_admin_read ON public.support_submissions
  FOR SELECT TO clinic_app
  USING ((SELECT app.admin_level()) IN ('super_admin', 'support'));

CREATE POLICY app_admin_update ON public.support_submissions
  FOR UPDATE TO clinic_app
  USING ((SELECT app.admin_level()) IN ('super_admin', 'support'))
  WITH CHECK ((SELECT app.admin_level()) IN ('super_admin', 'support'));

-- Unauthenticated Contact Us submission goes through clinic_security so visitors can never read
-- or write arbitrary rows.
GRANT SELECT, INSERT ON public.support_submissions TO clinic_security;
CREATE POLICY security_insert_contact ON public.support_submissions
  FOR INSERT TO clinic_security
  WITH CHECK (kind = 'contact');
CREATE POLICY security_select_contact ON public.support_submissions
  FOR SELECT TO clinic_security
  USING (kind = 'contact');

CREATE FUNCTION app.submit_public_contact(
  p_name text,
  p_clinic_name text,
  p_phone text,
  p_email text,
  p_category text,
  p_subject text,
  p_message text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_id uuid;
  v_name text := btrim(coalesce(p_name, ''));
  v_clinic text := nullif(btrim(coalesce(p_clinic_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_cat text := coalesce(nullif(btrim(p_category), ''), 'demo');
  v_subject text := btrim(coalesce(p_subject, ''));
  v_message text := btrim(coalesce(p_message, ''));
BEGIN
  IF v_cat NOT IN ('demo', 'pricing', 'general') THEN
    RAISE EXCEPTION 'invalid contact category' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_phone IS NULL AND v_email IS NULL THEN
    RAISE EXCEPTION 'phone or email required' USING ERRCODE = 'check_violation';
  END IF;
  IF v_subject = '' THEN
    v_subject := CASE v_cat
      WHEN 'demo' THEN 'Demo request'
      WHEN 'pricing' THEN 'Pricing enquiry'
      ELSE 'Contact enquiry'
    END;
  END IF;

  INSERT INTO public.support_submissions (
    kind, status, reporter_name, reporter_email, contact_number,
    clinic_name, category, subject, message
  ) VALUES (
    'contact', 'open', v_name, v_email, v_phone,
    v_clinic, v_cat, left(v_subject, 160), left(v_message, 2000)
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END
$$;

ALTER FUNCTION app.submit_public_contact(text, text, text, text, text, text, text)
  OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.submit_public_contact(text, text, text, text, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_public_contact(text, text, text, text, text, text, text)
  TO clinic_app;

-- Let support admins record support.updated in the shared audit history alongside request.declined.
DROP POLICY IF EXISTS app_support_insert ON public.platform_audit_events;
CREATE POLICY app_support_insert ON public.platform_audit_events
  FOR INSERT TO clinic_app
  WITH CHECK (
    app.admin_level() = 'support'
    AND actor_user_id = app.current_user_id()
    AND action IN ('request.declined', 'support.updated')
  );
