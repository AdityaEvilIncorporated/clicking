-- T-009 · 0005: Better Auth two_factors, clinic_settings, and self-onboarding create_clinic_with_owner().

-- ───────────── Better Auth two-factor support ─────────────

ALTER TABLE public.users
  ADD COLUMN two_factor_enabled boolean NOT NULL DEFAULT false;

GRANT INSERT (two_factor_enabled), UPDATE (two_factor_enabled) ON public.users TO clinic_auth;

CREATE TABLE public.two_factors (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                     uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  secret                      text NOT NULL,
  backup_codes                text NOT NULL,
  verified                    boolean NOT NULL DEFAULT true,
  failed_verification_count   integer NOT NULL DEFAULT 0 CHECK (failed_verification_count >= 0),
  locked_until                timestamptz
);
CREATE INDEX two_factors_user_id_idx ON public.two_factors (user_id);
CREATE INDEX two_factors_secret_idx ON public.two_factors (secret);

ALTER TABLE public.two_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.two_factors FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.two_factors FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.two_factors TO clinic_auth;
CREATE POLICY auth_all ON public.two_factors FOR ALL TO clinic_auth USING (true) WITH CHECK (true);

-- ───────────── Clinic onboarding & letterhead settings ─────────────

CREATE TABLE public.clinic_settings (
  clinic_id              uuid PRIMARY KEY REFERENCES public.clinics (id),
  practice_type          text NOT NULL DEFAULT 'solo' CHECK (practice_type IN ('solo', 'polyclinic', 'specialty')),
  phone                  text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  letterhead             jsonb NOT NULL DEFAULT '{"mode":"blank","paper_size":"A4","top_margin_mm":28,"bottom_margin_mm":24}'::jsonb
                         CHECK (jsonb_typeof(letterhead) = 'object'),
  owner_doctor_profile   jsonb CHECK (owner_doctor_profile IS NULL OR jsonb_typeof(owner_doctor_profile) = 'object'),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.clinic_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinic_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.clinic_settings FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.clinic_settings TO clinic_app;
CREATE POLICY app_read ON public.clinic_settings FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id() OR app.is_super_admin());
CREATE POLICY app_write ON public.clinic_settings FOR ALL TO clinic_app
  USING ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin())
  WITH CHECK ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin());

-- Ensure the migration/function owner role can insert during self-onboarding even if non-superuser.
DO $$
BEGIN
  EXECUTE format('CREATE POLICY owner_onboarding_clinics ON public.clinics FOR INSERT TO %I WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY owner_onboarding_memberships ON public.clinic_memberships FOR INSERT TO %I WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY owner_onboarding_settings ON public.clinic_settings FOR INSERT TO %I WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY owner_onboarding_subs ON public.clinic_subscriptions FOR INSERT TO %I WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY owner_onboarding_audit ON public.audit_logs FOR INSERT TO %I WITH CHECK (true)', current_user);
  EXECUTE format('CREATE POLICY owner_onboarding_plans ON public.plans FOR SELECT TO %I USING (true)', current_user);
END
$$;

-- ───────────── Self-onboarding: create clinic + owner membership atomically ─────────────

CREATE FUNCTION app.create_clinic_with_owner(
  p_name text,
  p_slug text,
  p_city text DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_data_region text DEFAULT 'ap-mumbai-1',
  p_practice_type text DEFAULT 'solo',
  p_phone text DEFAULT NULL,
  p_letterhead jsonb DEFAULT '{"mode":"blank","paper_size":"A4","top_margin_mm":28,"bottom_margin_mm":24}'::jsonb,
  p_owner_doctor_profile jsonb DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := app.current_user_id();
  v_clinic_id uuid;
  v_plan_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'authentication required to create a clinic'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.clinics (name, slug, city, state, data_region)
  VALUES (p_name, p_slug, p_city, p_state, p_data_region)
  RETURNING id INTO v_clinic_id;

  INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile)
  VALUES (v_clinic_id, v_user_id, 'owner', NULL);

  INSERT INTO public.clinic_settings (clinic_id, practice_type, phone, letterhead, owner_doctor_profile)
  VALUES (
    v_clinic_id,
    p_practice_type,
    p_phone,
    coalesce(p_letterhead, '{"mode":"blank","paper_size":"A4","top_margin_mm":28,"bottom_margin_mm":24}'::jsonb),
    p_owner_doctor_profile
  );

  SELECT id INTO v_plan_id FROM public.plans WHERE key = 'mvp_pilot' AND active LIMIT 1;
  IF v_plan_id IS NOT NULL THEN
    INSERT INTO public.clinic_subscriptions (clinic_id, plan_id, status)
    VALUES (v_clinic_id, v_plan_id, 'active');
  END IF;

  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (
    v_clinic_id,
    v_user_id,
    'clinic.created',
    'clinic',
    v_clinic_id,
    jsonb_build_object('data_region', p_data_region, 'practice_type', p_practice_type)
  );

  RETURN v_clinic_id;
END
$$;

REVOKE ALL ON FUNCTION app.create_clinic_with_owner(text, text, text, text, text, text, text, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_clinic_with_owner(text, text, text, text, text, text, text, jsonb, jsonb) TO clinic_app;
