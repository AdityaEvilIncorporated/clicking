-- T-043 · control 0012: public unauthenticated clinic lookup by slug for C4 QR self check-in.
-- Exposes only non-secret clinic display columns + qr-checkin dock status via clinic_security;
-- never allows listing/enumerating clinics or reading encrypted patient DB routes.

GRANT SELECT (id, name, slug, city, state) ON public.clinics TO clinic_security;

CREATE FUNCTION app.lookup_public_clinic_by_slug(p_slug text)
RETURNS TABLE (
  id                  uuid,
  name                text,
  slug                text,
  city                text,
  state               text,
  qr_checkin_enabled  boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    c.id,
    c.name,
    c.slug,
    c.city,
    c.state,
    app.dock_enabled(c.id, 'qr-checkin') AS qr_checkin_enabled
  FROM public.clinics c
  WHERE p_slug IS NOT NULL
    AND p_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    AND c.slug = p_slug
  LIMIT 1
$$;

ALTER FUNCTION app.lookup_public_clinic_by_slug(text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.lookup_public_clinic_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_public_clinic_by_slug(text) TO clinic_app;
