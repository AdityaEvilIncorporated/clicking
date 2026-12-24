-- T-070 · control 0014: admin access levels. Zero PHI: user ids, admin emails and levels only.
--
--   super_admin  users.is_super_admin, as before (every existing policy keeps its meaning).
--   editor       a row in admin_staff. Drafts of texts and branding; reads nothing here yet.
--   support      a row in admin_staff. Reads clinic setup, declines feature requests.
--
-- clinic_app can only read admin_staff and admin_invites. Every change goes through the functions
-- below, which check the caller again after taking one shared lock, so an admin who was just
-- removed cannot finish an action.

CREATE TABLE admin_staff (
  user_id      uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  level        text NOT NULL CHECK (level IN ('editor', 'support')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_invites (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  level         text NOT NULL CHECK (level IN ('super_admin', 'editor', 'support')),
  invited_by    uuid NOT NULL REFERENCES users (id),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '7 days',
  accepted_at   timestamptz,
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL))
);
CREATE UNIQUE INDEX admin_invites_pending_idx ON admin_invites (email) WHERE status = 'pending';

SELECT app.force_rls('public.admin_staff');
SELECT app.force_rls('public.admin_invites');

-- ───────────── Who is calling ─────────────

GRANT SELECT ON admin_staff TO clinic_security;
CREATE POLICY security_read ON admin_staff FOR SELECT TO clinic_security USING (true);

CREATE FUNCTION app.admin_level() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN u.is_super_admin THEN 'super_admin' ELSE a.level END
    FROM public.users u LEFT JOIN public.admin_staff a ON a.user_id = u.id
   WHERE u.id = app.current_user_id()
$$;
ALTER FUNCTION app.admin_level() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.admin_level() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_level() TO clinic_app;

GRANT SELECT ON admin_staff, admin_invites TO clinic_app;
CREATE POLICY app_super_read ON admin_staff FOR SELECT TO clinic_app USING (app.is_super_admin());
CREATE POLICY app_super_read ON admin_invites FOR SELECT TO clinic_app USING (app.is_super_admin());

-- ───────────── There is always a Super Admin ─────────────
-- Holds for every writer, not only the functions below. Two Super Admins leaving at the same time
-- queue on the lock, and the second one counts after the first has committed.

CREATE FUNCTION app.lock_admin_people() RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$ SELECT pg_advisory_xact_lock(hashtextextended('app.admin_people', 0)) $$;
REVOKE ALL ON FUNCTION app.lock_admin_people() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_admin_people() TO clinic_security;

CREATE FUNCTION app.trg_keep_super_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.lock_admin_people();
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.is_super_admin) THEN
    RAISE EXCEPTION 'the admin needs at least one super admin'
      USING ERRCODE = 'check_violation', HINT = 'last_super_admin';
  END IF;
  RETURN NULL;
END
$$;
ALTER FUNCTION app.trg_keep_super_admin() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.trg_keep_super_admin() FROM PUBLIC;

CREATE TRIGGER users_keep_super_admin_update AFTER UPDATE OF is_super_admin ON users
  FOR EACH ROW WHEN (OLD.is_super_admin AND NOT NEW.is_super_admin)
  EXECUTE FUNCTION app.trg_keep_super_admin();
CREATE TRIGGER users_keep_super_admin_delete AFTER DELETE ON users
  FOR EACH ROW WHEN (OLD.is_super_admin)
  EXECUTE FUNCTION app.trg_keep_super_admin();

-- ───────────── Changing admin people (Super Admin only) ─────────────

-- Takes the lock, then checks the caller. The API calls it first in the transaction, so the "old
-- value" it records cannot change before the new one is saved.
CREATE FUNCTION app.begin_admin_people_change() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF app.admin_level() IS NOT DISTINCT FROM 'super_admin' THEN
    PERFORM app.lock_admin_people();
  END IF;
  IF app.admin_level() IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'only a super admin can manage admin people'
      USING ERRCODE = 'insufficient_privilege', HINT = 'not_super_admin';
  END IF;
END
$$;

-- Invitations that no longer have a Super Admin behind them, or whose person was just removed.
CREATE FUNCTION app.revoke_invites_of(p_user_id uuid) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  UPDATE public.admin_invites i SET status = 'revoked'
   WHERE i.status = 'pending'
     AND (i.invited_by = p_user_id
          OR i.email = (SELECT u.email FROM public.users u WHERE u.id = p_user_id))
$$;
REVOKE ALL ON FUNCTION app.revoke_invites_of(uuid) FROM PUBLIC;

-- The functions below return false when there is no such admin person or invitation.
CREATE FUNCTION app.set_admin_level(p_user_id uuid, p_level text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.begin_admin_people_change();
  IF p_level IS NULL OR p_level NOT IN ('super_admin', 'editor', 'support') THEN
    RAISE EXCEPTION 'unknown admin level' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_super_admin)
     AND NOT EXISTS (SELECT 1 FROM public.admin_staff a WHERE a.user_id = p_user_id) THEN
    RETURN false;
  END IF;
  IF p_level = 'super_admin' THEN
    UPDATE public.users SET is_super_admin = true WHERE id = p_user_id AND NOT is_super_admin;
    DELETE FROM public.admin_staff WHERE user_id = p_user_id;
  ELSE
    INSERT INTO public.admin_staff (user_id, level) VALUES (p_user_id, p_level)
    ON CONFLICT (user_id) DO UPDATE SET level = EXCLUDED.level, updated_at = now();
    UPDATE public.users SET is_super_admin = false WHERE id = p_user_id AND is_super_admin;
    PERFORM app.revoke_invites_of(p_user_id);
  END IF;
  RETURN true;
END
$$;

CREATE FUNCTION app.remove_admin(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.begin_admin_people_change();
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_super_admin)
     AND NOT EXISTS (SELECT 1 FROM public.admin_staff a WHERE a.user_id = p_user_id) THEN
    RETURN false;
  END IF;
  PERFORM app.revoke_invites_of(p_user_id);
  DELETE FROM public.admin_staff WHERE user_id = p_user_id;
  UPDATE public.users SET is_super_admin = false WHERE id = p_user_id AND is_super_admin;
  DELETE FROM public.sessions WHERE user_id = p_user_id;
  RETURN true;
END
$$;

-- For a lost phone. The person is signed out and sets up a new authenticator at the next sign-in.
-- Nobody resets their own: until the new one is set up, the emailed code alone opens the account.
CREATE FUNCTION app.reset_admin_authenticator(p_user_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.begin_admin_people_change();
  IF p_user_id = app.current_user_id() THEN
    RAISE EXCEPTION 'another super admin must reset your authenticator'
      USING ERRCODE = 'check_violation', HINT = 'self_reset';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_super_admin)
     AND NOT EXISTS (SELECT 1 FROM public.admin_staff a WHERE a.user_id = p_user_id) THEN
    RETURN false;
  END IF;
  DELETE FROM public.two_factors WHERE user_id = p_user_id;
  UPDATE public.users SET two_factor_enabled = false WHERE id = p_user_id;
  DELETE FROM public.sessions WHERE user_id = p_user_id;
  RETURN true;
END
$$;

-- ───────────── Invitations ─────────────

CREATE FUNCTION app.invite_admin(p_id uuid, p_email text, p_level text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
BEGIN
  PERFORM app.begin_admin_people_change();
  IF EXISTS (
    SELECT 1 FROM public.users u LEFT JOIN public.admin_staff a ON a.user_id = u.id
     WHERE u.email = v_email AND (u.is_super_admin OR a.user_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'this person already has admin access'
      USING ERRCODE = 'check_violation', HINT = 'already_admin';
  END IF;
  UPDATE public.admin_invites SET status = 'revoked' WHERE email = v_email AND status = 'pending';
  INSERT INTO public.admin_invites (id, email, level, invited_by)
  VALUES (p_id, v_email, p_level, app.current_user_id());
END
$$;

CREATE FUNCTION app.revoke_admin_invite(p_invite_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.begin_admin_people_change();
  UPDATE public.admin_invites SET status = 'revoked' WHERE id = p_invite_id AND status = 'pending';
  RETURN FOUND;
END
$$;

-- The invited person's own step, after signing in with a code sent to the invited address. They
-- have no admin level yet, so this function writes its own history row, in the same transaction.
CREATE FUNCTION app.accept_admin_invite() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user public.users;
  v_invite public.admin_invites;
BEGIN
  SELECT u.* INTO v_user FROM public.users u
   WHERE u.id = app.current_user_id() AND u.email_verified;
  IF v_user.id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.admin_invites i WHERE i.email = v_user.email AND i.status = 'pending'
  ) THEN
    RETURN NULL;
  END IF;
  PERFORM app.lock_admin_people();
  IF app.admin_level() IS NOT NULL THEN
    RETURN NULL;
  END IF;
  UPDATE public.admin_invites i SET status = 'accepted', accepted_at = now()
   WHERE i.email = v_user.email AND i.status = 'pending' AND i.expires_at > now()
  RETURNING i.* INTO v_invite;
  IF v_invite.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_invite.level = 'super_admin' THEN
    UPDATE public.users SET is_super_admin = true WHERE id = v_user.id;
  ELSE
    INSERT INTO public.admin_staff (user_id, level) VALUES (v_user.id, v_invite.level);
  END IF;
  INSERT INTO public.platform_audit_events (actor_user_id, action, target, metadata)
  VALUES (v_user.id, 'admin.invite_accepted', 'admin:' || v_user.id,
          jsonb_build_object('before', NULL, 'after', jsonb_build_object('level', v_invite.level)));
  RETURN v_invite.level;
END
$$;

REVOKE ALL ON FUNCTION app.begin_admin_people_change(), app.set_admin_level(uuid, text),
  app.remove_admin(uuid), app.reset_admin_authenticator(uuid), app.invite_admin(uuid, text, text),
  app.revoke_admin_invite(uuid), app.accept_admin_invite() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_admin_people_change(), app.set_admin_level(uuid, text),
  app.remove_admin(uuid), app.reset_admin_authenticator(uuid), app.invite_admin(uuid, text, text),
  app.revoke_admin_invite(uuid), app.accept_admin_invite() TO clinic_app;

-- ───────────── Support: sees clinic setup, declines requests ─────────────
-- (SELECT …) makes Postgres work the level out once per query instead of once per row.

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clinics', 'clinic_memberships', 'clinic_subscriptions', 'clinic_dock_overrides',
    'dock_requests', 'usage_meters', 'clinic_scribe_settings', 'scribe_eval_runs'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY app_support_read ON public.%I FOR SELECT TO clinic_app '
      'USING ((SELECT app.admin_level()) = ''support'')', t);
  END LOOP;
END
$$;
CREATE POLICY app_support_read ON users FOR SELECT TO clinic_app USING (
  (SELECT app.admin_level()) = 'support' AND id IN (SELECT m.user_id FROM clinic_memberships m)
);

-- Answering a request changes its status and nothing else, for every level.
REVOKE UPDATE ON dock_requests FROM clinic_app;
GRANT UPDATE (status, resolved_at) ON dock_requests TO clinic_app;
CREATE POLICY app_support_decline ON dock_requests FOR UPDATE TO clinic_app
  USING ((SELECT app.admin_level()) = 'support' AND status = 'open')
  WITH CHECK ((SELECT app.admin_level()) = 'support' AND status = 'declined');

CREATE POLICY app_support_insert ON platform_audit_events FOR INSERT TO clinic_app
  WITH CHECK (
    app.admin_level() = 'support'
    AND actor_user_id = app.current_user_id()
    AND action = 'request.declined'
  );
