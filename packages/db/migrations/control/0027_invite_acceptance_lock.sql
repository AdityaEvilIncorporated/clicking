-- T-129 · control 0027: an invitation is the only way staff get into a clinic, so accepting one must
-- never win against withdrawing it. The loop read the waiting invitations without locking them: one
-- withdrawn a moment later still gave access, and its status went back to "accepted".
-- Same function as control 0008, with FOR UPDATE: the loop waits for a withdrawal in progress and
-- then skips the invitation, because it is no longer pending.
--
-- Signing in by email code gives no name, so the account is made as "New user"
-- (packages/station/src/auth/better-auth.ts). Both functions now give such an account the name the
-- owner typed on the invitation. A name that somebody already has is never changed.
-- No existing row changes.

CREATE OR REPLACE FUNCTION app.accept_clinic_invites() RETURNS integer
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
    SELECT id, clinic_id, role, doctor_profile, full_name
      FROM public.clinic_invites
     WHERE email = lower(v_email) AND status = 'pending'
     ORDER BY id
       FOR UPDATE
  LOOP
    -- DO NOTHING: someone who was removed keeps an inactive row, and an old invitation leaves it so.
    INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile, active)
    VALUES (r.clinic_id, v_user_id, r.role, r.doctor_profile, true)
    ON CONFLICT (clinic_id, user_id) DO NOTHING;

    UPDATE public.users SET full_name = btrim(r.full_name), updated_at = now()
     WHERE id = v_user_id AND full_name = 'New user' AND btrim(r.full_name) <> '';

    UPDATE public.clinic_invites
       SET status = 'accepted', accepted_at = now()
     WHERE id = r.id;
    v_accepted := v_accepted + 1;
  END LOOP;

  RETURN v_accepted;
END
$$;

-- Same as control 0008, plus the name.
CREATE OR REPLACE FUNCTION app.invite_clinic_member(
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

    UPDATE public.users SET full_name = v_name, updated_at = now()
     WHERE id = v_user_id AND full_name = 'New user' AND v_name <> '';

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
