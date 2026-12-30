-- T-181 · control 0041: the clinics a patient can choose between on one booking page.
-- Another clinic is offered only when both belong to one active owner, both have appointments
-- switched on (a paused clinic has not) and at least one owner or doctor works in both. Two clinics
-- that only share a visiting doctor are never shown on each other's page. Public display columns
-- only, no PHI. The clinic itself is in the list, for its address. `doctor_ids` lets the API keep only clinics where a shared doctor has open times.

GRANT SELECT (address) ON public.clinics TO clinic_security;

CREATE FUNCTION app.lookup_booking_clinics(p_clinic_id uuid)
RETURNS TABLE (
  id          uuid,
  name        text,
  slug        text,
  city        text,
  address     text,
  doctor_ids  uuid[]
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT c.id, c.name, c.slug, c.city, c.address, shared.doctor_ids
    FROM public.clinics c
    CROSS JOIN LATERAL (
      SELECT array_agg(here.user_id ORDER BY here.user_id) AS doctor_ids
        FROM public.clinic_memberships here
        JOIN public.clinic_memberships there ON there.user_id = here.user_id
       WHERE here.clinic_id = p_clinic_id AND here.active AND here.role IN ('owner', 'doctor')
         AND there.clinic_id = c.id AND there.active AND there.role IN ('owner', 'doctor')
    ) shared
   WHERE c.id IN (
           SELECT m2.clinic_id
             FROM public.clinic_memberships m1
             JOIN public.clinic_memberships m2 ON m2.user_id = m1.user_id
            WHERE m1.clinic_id = p_clinic_id AND m1.active AND m1.role = 'owner'
              AND m2.active AND m2.role = 'owner'
         )
     AND app.dock_enabled(p_clinic_id, 'appointments')
     AND app.dock_enabled(c.id, 'appointments')
   ORDER BY c.name, c.id
   LIMIT 10
$$;

ALTER FUNCTION app.lookup_booking_clinics(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.lookup_booking_clinics(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_booking_clinics(uuid) TO clinic_app;
