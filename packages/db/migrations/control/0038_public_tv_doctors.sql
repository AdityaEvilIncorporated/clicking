-- T-163 · control 0038: narrow SECURITY DEFINER doctor name + cabin lookup for public TV boards.
-- Runs as clinic_security (non-superuser safe per L-042). Returns only non-sensitive display
-- fields (user_id, full_name, cabin) when the clinic has tv-board enabled.

GRANT SELECT (clinic_id, user_id, role, active, doctor_profile) ON public.clinic_memberships TO clinic_security;
GRANT SELECT (id, full_name) ON public.users TO clinic_security;

CREATE FUNCTION app.lookup_public_clinic_doctors(p_clinic_id uuid)
RETURNS TABLE (
  user_id    uuid,
  full_name  text,
  cabin      text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    m.user_id,
    u.full_name,
    nullif(btrim(m.doctor_profile->>'cabin'), '') AS cabin
  FROM public.clinic_memberships m
  JOIN public.users u ON u.id = m.user_id
  WHERE p_clinic_id IS NOT NULL
    AND app.dock_enabled(p_clinic_id, 'tv-board')
    AND m.clinic_id = p_clinic_id
    AND m.active
    AND m.role IN ('owner', 'doctor')
  ORDER BY u.full_name, m.user_id
$$;

ALTER FUNCTION app.lookup_public_clinic_doctors(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.lookup_public_clinic_doctors(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_public_clinic_doctors(uuid) TO clinic_app;
