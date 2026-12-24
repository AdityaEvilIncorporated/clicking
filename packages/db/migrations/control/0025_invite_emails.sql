-- T-126 · control 0025: invitations are emailed. Run it before the API that uses it.
-- No existing row changes: earlier invitations show "email not sent", which is true.

-- When the email provider last accepted the invitation email. NULL = never.
ALTER TABLE clinic_invites ADD COLUMN emailed_at timestamptz;

-- One row per email that was started, so that every server counts the same ones. Only the function
-- below reads or writes it, and it drops rows after a day. Never PHI: staff addresses only.
CREATE TABLE clinic_invite_emails (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics (id),
  email       text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinic_invite_emails_clinic_idx ON clinic_invite_emails (clinic_id, started_at);
SELECT app.force_rls('public.clinic_invite_emails');

-- Asks to send one email: about a waiting invitation (p_invite_id), or to someone who was added at
-- once because they had an account (p_user_id). `outcome`:
--   sending   counted; the caller sends it after the transaction commits
--   wait      this person got one less than a minute ago
--   limit     5 to this person, or 30 from this clinic, in the last 24 hours. Sign-in codes share
--             the provider's daily limit, so one clinic must not be able to use it up.
--   not_found the invitation is not waiting any more, or the person is not in the clinic
-- An address counts per clinic, not per invitation row: cancelling and inviting again is no way round.
CREATE FUNCTION app.start_invite_email(p_clinic_id uuid, p_invite_id uuid, p_user_id uuid)
RETURNS TABLE (
  outcome text, email text, full_name text, role text, clinic_name text, sender_name text
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  v_to record;
  v_outcome text := 'sending';
BEGIN
  IF NOT app.is_super_admin()
     AND (p_clinic_id IS DISTINCT FROM app.current_clinic_id()
          OR app.current_clinic_role() IS DISTINCT FROM 'owner') THEN
    RAISE EXCEPTION 'only a clinic owner can send invitations'
      USING ERRCODE = 'insufficient_privilege', HINT = 'not_owner';
  END IF;

  IF p_invite_id IS NOT NULL THEN
    SELECT i.email, i.full_name, i.role INTO v_to
      FROM public.clinic_invites i
     WHERE i.id = p_invite_id AND i.clinic_id = p_clinic_id AND i.status = 'pending'
       FOR UPDATE;
  ELSE
    SELECT lower(u.email) AS email, u.full_name, m.role INTO v_to
      FROM public.clinic_memberships m JOIN public.users u ON u.id = m.user_id
     WHERE m.user_id = p_user_id AND m.clinic_id = p_clinic_id AND m.active;
  END IF;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found', NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- After the invitation's own row lock: inviting holds that row first too, so nobody waits in a ring.
  PERFORM pg_advisory_xact_lock(hashtextextended('invite-email:' || p_clinic_id::text, 0));
  DELETE FROM public.clinic_invite_emails e
   WHERE e.clinic_id = p_clinic_id AND e.started_at <= now() - interval '24 hours';
  SELECT CASE
           WHEN count(*) >= 30 OR count(*) FILTER (WHERE e.email = v_to.email) >= 5 THEN 'limit'
           WHEN max(e.started_at) FILTER (WHERE e.email = v_to.email)
                > clock_timestamp() - interval '1 minute' THEN 'wait'
           ELSE 'sending'
         END
    INTO v_outcome
    FROM public.clinic_invite_emails e WHERE e.clinic_id = p_clinic_id;
  IF v_outcome = 'sending' THEN
    INSERT INTO public.clinic_invite_emails (clinic_id, email, started_at)
    VALUES (p_clinic_id, v_to.email, clock_timestamp());
  END IF;

  RETURN QUERY
    SELECT v_outcome, v_to.email::text, v_to.full_name::text, v_to.role::text, c.name,
           (SELECT u.full_name FROM public.users u WHERE u.id = app.current_user_id())
      FROM public.clinics c WHERE c.id = p_clinic_id;
END
$$;

-- What the clinic's own removal does (control 0013), for a removal from the admin: someone who
-- still works at another clinic, or a Super Admin, stays signed in; anyone else is signed out.
CREATE FUNCTION app.sign_out_without_clinic(p_user_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only a super admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM public.sessions s
   WHERE s.user_id = p_user_id
     AND NOT EXISTS (SELECT 1 FROM public.clinic_memberships m
                      WHERE m.user_id = p_user_id AND m.active)
     AND NOT EXISTS (SELECT 1 FROM public.users u
                      WHERE u.id = p_user_id AND u.is_super_admin);
END
$$;

-- Someone who signed in before anyone invited them is called "New user". Adding them from the admin
-- gives them the name typed there, as the clinic's own invitation does (control 0027).
CREATE FUNCTION app.name_new_user(p_user_id uuid, p_full_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only a super admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.users SET full_name = btrim(p_full_name), updated_at = now()
   WHERE id = p_user_id AND full_name = 'New user' AND btrim(p_full_name) <> '';
END
$$;

REVOKE ALL ON FUNCTION app.start_invite_email(uuid, uuid, uuid),
  app.sign_out_without_clinic(uuid), app.name_new_user(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_invite_email(uuid, uuid, uuid),
  app.sign_out_without_clinic(uuid), app.name_new_user(uuid, text) TO clinic_app;
