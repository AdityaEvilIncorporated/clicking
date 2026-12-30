-- T-185 · control 0045: a clinic that a new person makes by signing up is closed at first too, like one
-- that somebody adds (control 0044): until AnAtom has set its price and its owner has agreed. Zero PHI.
--
-- Only clinics made from now on by signing up or adding. One that exists, or that AnAtom makes in the
-- admin and invites its owner to, never comes through this function and is not touched.

-- As in control 0044, and: closed at first, always.
CREATE OR REPLACE FUNCTION app.create_clinic_with_owner(
  p_name text,
  p_slug text,
  p_city text DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_data_region text DEFAULT 'ap-mumbai-1'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := app.current_user_id();
  v_clinic_id uuid;
  v_plan_id uuid;
  v_owned int;
BEGIN
  IF v_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user_id) THEN
    RAISE EXCEPTION 'authentication required to create a clinic'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Abuse guard: a normal account may own at most 3 clinics (1–5 doctor practices).
  SELECT count(*) INTO v_owned
    FROM public.clinic_memberships m
   WHERE m.user_id = v_user_id AND m.role = 'owner' AND m.active;
  IF v_owned >= 3
     AND NOT coalesce((SELECT u.is_super_admin FROM public.users u WHERE u.id = v_user_id), false) THEN
    RAISE EXCEPTION 'clinic limit reached for this account'
      USING ERRCODE = 'check_violation', HINT = 'clinic_limit';
  END IF;
  IF NOT app.may_add_clinic() THEN
    RAISE EXCEPTION 'adding clinics is switched off for this account'
      USING ERRCODE = 'check_violation', HINT = 'add_clinic_off';
  END IF;

  INSERT INTO public.clinics (name, slug, city, state, data_region)
  VALUES (p_name, p_slug, p_city, p_state, p_data_region)
  RETURNING id INTO v_clinic_id;

  INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile)
  VALUES (v_clinic_id, v_user_id, 'owner', NULL);

  SELECT p.id INTO v_plan_id FROM public.plans p WHERE p.key = 'mvp_pilot' AND p.active LIMIT 1;
  IF v_plan_id IS NOT NULL THEN
    INSERT INTO public.clinic_subscriptions (clinic_id, plan_id, status)
    VALUES (v_clinic_id, v_plan_id, 'active');
  END IF;

  INSERT INTO public.clinics_to_open (clinic_id, added_by) VALUES (v_clinic_id, v_user_id);

  RETURN v_clinic_id;
END
$$;
