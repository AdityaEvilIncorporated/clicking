-- T-184 · control 0044: "Multiple clinics" is a feature with a switch. Zero PHI. Run it before the API
-- that uses it: that API asks app.may_add_clinic() with every session.
--
-- The switch decides one thing: whether the clinic's owner may add another clinic. Clinics that exist
-- keep working, and switching between them never depends on it. An owner of several clinics may add one
-- while the switch is on in any of them, so a new clinic does not need the feature itself.

INSERT INTO docks (id, name, tier, description)
VALUES ('multi-location', 'Multiple clinics', 'v1',
        'The owner can add another clinic, up to 3. Clinics they already have never depend on it.')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, tier = EXCLUDED.tier, description = EXCLUDED.description;

-- Until now every owner could add clinics, so nothing changes for a clinic until its switch is turned
-- off. Templates get it too: they are only copied into new deals.
INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
SELECT c.id, 'multi-location', true, 'override', 'Every clinic had this before it got a switch (T-184)'
  FROM clinics c
ON CONFLICT (clinic_id, dock_id) DO NOTHING;
INSERT INTO plan_docks (plan_id, dock_id)
SELECT p.id, 'multi-location' FROM plans p
ON CONFLICT DO NOTHING;

-- Whether the signed-in person may add a clinic now. The first one never needs the switch.
CREATE FUNCTION app.may_add_clinic() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT app.current_user_id() IS NOT NULL
     AND (count(*) = 0
          OR ((count(*) < 3 OR coalesce(app.is_super_admin(), false))
              AND bool_or(app.dock_enabled(m.clinic_id, 'multi-location'))))
    FROM public.clinic_memberships m
   WHERE m.user_id = app.current_user_id() AND m.role = 'owner' AND m.active
$$;
ALTER FUNCTION app.may_add_clinic() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.may_add_clinic() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.may_add_clinic() TO clinic_app, CURRENT_USER;

-- As in control 0006, and: refused when the switch is off.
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

  RETURN v_clinic_id;
END
$$;
