-- T-187 · control 0047: nobody can remove the first Super Admin. Zero PHI: one user id.
-- Run it before the API that uses it: the Team page reads the new table.
--
-- The first Super Admin keeps the level for good. No Super Admin, and not the person themselves, can
-- lower or remove them or delete their account. The rule is on the tables, so it holds for every
-- writer. A lost phone still works as before: another Super Admin resets their authenticator.
--
-- The app can only read who it is. infra/server/first-admin.sh writes it, and only while no real
-- Super Admin has signed in.

CREATE TABLE first_super_admin (
  only_one  boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT
);
SELECT app.force_rls('public.first_super_admin');

GRANT SELECT ON first_super_admin TO clinic_app, clinic_security;
CREATE POLICY app_super_read ON first_super_admin FOR SELECT TO clinic_app
  USING ((SELECT app.is_super_admin()));
CREATE POLICY security_read ON first_super_admin FOR SELECT TO clinic_security USING (true);

-- A system that is in use already: the person first-admin.sh made Super Admin last (a mistyped
-- address before that lost its access). Without such a record, the oldest Super Admin account.
INSERT INTO first_super_admin (user_id)
SELECT u.id
  FROM users u
  LEFT JOIN platform_audit_events e
    ON e.actor_user_id = u.id AND e.action = 'admin.first_super_admin'
 WHERE u.is_super_admin
 ORDER BY e.created_at DESC NULLS LAST, u.created_at, u.id
 LIMIT 1;

CREATE FUNCTION app.trg_keep_first_super_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.first_super_admin f WHERE f.user_id = OLD.id) THEN
    RAISE EXCEPTION 'the first super admin cannot be removed'
      USING ERRCODE = 'check_violation', HINT = 'first_super_admin';
  END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END
$$;
ALTER FUNCTION app.trg_keep_first_super_admin() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.trg_keep_first_super_admin() FROM PUBLIC;

CREATE TRIGGER users_keep_first_super_admin_update BEFORE UPDATE OF is_super_admin ON users
  FOR EACH ROW WHEN (OLD.is_super_admin AND NOT NEW.is_super_admin)
  EXECUTE FUNCTION app.trg_keep_first_super_admin();
CREATE TRIGGER users_keep_first_super_admin_delete BEFORE DELETE ON users
  FOR EACH ROW WHEN (OLD.is_super_admin)
  EXECUTE FUNCTION app.trg_keep_first_super_admin();
