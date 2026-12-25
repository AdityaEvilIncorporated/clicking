-- T-056: a feature switch is sent to the clinic's patient database as it is saved, so public pages
-- (QR check-in, booking, TV) stop at once. The admin is not a member of the clinic, so it needs its
-- own way to read the same snapshot the sync uses. Super Admins only; anyone else gets NULL.
CREATE FUNCTION app.admin_mirror_snapshot(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN app.is_super_admin() THEN app.mirror_snapshot(p_clinic_id) END
$$;

ALTER FUNCTION app.admin_mirror_snapshot(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.admin_mirror_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.admin_mirror_snapshot(uuid) TO clinic_app;
