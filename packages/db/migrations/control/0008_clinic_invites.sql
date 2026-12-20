-- T-026 · control 0008: staff invitations for a clinic (Settings -> Team & Roles, a11).
-- Zero PHI: clinic id, staff email/name/role and invite state only.

CREATE TABLE clinic_invites (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics (id),
  email           text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  full_name       text NOT NULL CHECK (btrim(full_name) <> ''),
  role            text NOT NULL CHECK (role IN ('owner', 'doctor', 'receptionist', 'nurse')),
  doctor_profile  jsonb CHECK (doctor_profile IS NULL OR jsonb_typeof(doctor_profile) = 'object'),
  invited_by      uuid NOT NULL REFERENCES users (id),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  accepted_at     timestamptz,
  CHECK ((role = 'doctor') = (doctor_profile IS NOT NULL)),
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL))
);

CREATE UNIQUE INDEX clinic_invites_pending_idx
  ON clinic_invites (clinic_id, email) WHERE status = 'pending';
CREATE INDEX clinic_invites_email_idx
  ON clinic_invites (email) WHERE status = 'pending';

SELECT app.force_rls('public.clinic_invites');

GRANT SELECT, INSERT, UPDATE, DELETE ON clinic_invites TO clinic_app;
CREATE POLICY app_read ON clinic_invites FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id() OR app.is_super_admin());
CREATE POLICY app_manage ON clinic_invites FOR ALL TO clinic_app
  USING ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin())
  WITH CHECK ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin());

-- Invites a staff member by email as the clinic owner. If a user with that email already exists,
-- adds (or reactivates) their clinic_memberships row immediately; otherwise records a pending
-- invite that is accepted automatically when they sign in.
CREATE FUNCTION app.invite_clinic_member(
  p_clinic_id uuid,
  p_email text,
  p_full_name text,
  p_role text,
  p_doctor_profile jsonb DEFAULT NULL
) RETURNS TABLE (outcome text, member_user_id uuid, invite_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_actor uuid := app.current_user_id();
  v_email text := lower(btrim(p_email));
  v_name text := btrim(p_full_name);
  v_user_id uuid;
  v_invite_id uuid;
BEGIN
  IF v_actor IS NULL OR p_clinic_id IS DISTINCT FROM app.current_clinic_id() OR app.current_clinic_role() <> 'owner' THEN
    RAISE EXCEPTION 'only the clinic owner can invite staff'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT u.id INTO v_user_id FROM public.users u WHERE u.email = v_email LIMIT 1;
  IF v_user_id IS NOT NULL THEN
    INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile, active)
    VALUES (p_clinic_id, v_user_id, p_role, p_doctor_profile, true)
    ON CONFLICT (clinic_id, user_id) DO UPDATE
      SET role = EXCLUDED.role,
          doctor_profile = EXCLUDED.doctor_profile,
          active = true;

    UPDATE public.clinic_invites
       SET status = 'accepted', accepted_at = now()
     WHERE clinic_id = p_clinic_id AND email = v_email AND status = 'pending';

    RETURN QUERY SELECT 'member'::text, v_user_id, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO public.clinic_invites (clinic_id, email, full_name, role, doctor_profile, invited_by, status)
  VALUES (p_clinic_id, v_email, v_name, p_role, p_doctor_profile, v_actor, 'pending')
  ON CONFLICT (clinic_id, email) WHERE status = 'pending'
  DO UPDATE SET
    full_name = EXCLUDED.full_name,
    role = EXCLUDED.role,
    doctor_profile = EXCLUDED.doctor_profile,
    invited_by = EXCLUDED.invited_by
  RETURNING id INTO v_invite_id;

  RETURN QUERY SELECT 'invited'::text, NULL::uuid, v_invite_id;
END
$$;

-- Accepts any pending invites matching the signed-in user's email.
CREATE FUNCTION app.accept_clinic_invites() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := app.current_user_id();
  v_email text;
  v_accepted integer := 0;
  r record;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = v_user_id;
  IF v_email IS NULL THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT id, clinic_id, role, doctor_profile
      FROM public.clinic_invites
     WHERE email = lower(v_email) AND status = 'pending'
  LOOP
    INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile, active)
    VALUES (r.clinic_id, v_user_id, r.role, r.doctor_profile, true)
    ON CONFLICT (clinic_id, user_id) DO NOTHING;

    UPDATE public.clinic_invites
       SET status = 'accepted', accepted_at = now()
     WHERE id = r.id;
    v_accepted := v_accepted + 1;
  END LOOP;

  RETURN v_accepted;
END
$$;

REVOKE ALL ON FUNCTION app.invite_clinic_member(uuid, text, text, text, jsonb),
  app.accept_clinic_invites() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invite_clinic_member(uuid, text, text, text, jsonb),
  app.accept_clinic_invites() TO clinic_app;
