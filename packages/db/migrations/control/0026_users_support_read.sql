-- T-127: the same access to `users`, without reading every clinic's memberships for everyone.
-- admin_level() is NULL for ordinary people. `NULL AND x` still has to work out x, so each read of
-- `users` went through all memberships of all clinics. An empty level is a plain "no" and stops there.
ALTER POLICY app_support_read ON users USING (
  (SELECT coalesce(app.admin_level(), '')) = 'support'
  AND id IN (SELECT m.user_id FROM clinic_memberships m)
);
