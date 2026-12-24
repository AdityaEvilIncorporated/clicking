-- T-072, T-114 · patient 0021.
-- 1. dock_settings: what a clinic changed about its features. Only changes are stored; everything
--    else comes from the dock's own definition, which also checks each value when it is read.
-- 2. owner_registrations: each owner's own registration details. clinic_settings held one profile
--    with no name on it, so in a clinic with two owners nobody could tell whose it was (T-088).

-- ───────────── 1. Feature settings ─────────────

CREATE TABLE dock_settings (
  clinic_id   uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  -- A dock id, or _clinic for a value that several docks share (token letters, consultation fee).
  dock_id     text NOT NULL CHECK (dock_id = '_clinic' OR dock_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  -- Consent settings are the same for every clinic. The API refuses them and so does this.
  key         text NOT NULL CHECK (
                key ~ '^[a-z][a-z0-9_]{0,59}$'
                AND key NOT IN ('require_ambient_consent', 'consent_notice_version')
              ),
  value       jsonb NOT NULL CHECK (octet_length(value::text) <= 4000),
  updated_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, dock_id, key)
);

SELECT app.force_rls('public.dock_settings');
GRANT SELECT, INSERT, UPDATE ON dock_settings TO clinic_app;
CREATE POLICY app_read ON dock_settings FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id());
CREATE POLICY app_insert ON dock_settings FOR INSERT TO clinic_app
  WITH CHECK (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
              AND updated_by = app.current_user_id());
CREATE POLICY app_update ON dock_settings FOR UPDATE TO clinic_app
  USING (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner')
  WITH CHECK (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
              AND updated_by = app.current_user_id());

-- The waiting-room TV and the self check-in page have no signed-in member, so RLS shows them
-- nothing. They may read exactly these two values, which they display anyway, and only while the
-- clinic has the feature.
GRANT SELECT ON dock_settings TO clinic_security;
CREATE POLICY security_public_read ON dock_settings FOR SELECT TO clinic_security
  USING ((dock_id, key) IN (('_clinic', 'token_prefix'), ('qr-checkin', 'symptom_chips')));

CREATE FUNCTION app.public_dock_setting(p_clinic_id uuid, p_dock_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT s.value
    FROM public.dock_settings s
   WHERE s.clinic_id = p_clinic_id
     AND (app.current_clinic_id() IS NULL OR app.current_clinic_id() = p_clinic_id)
     AND app.dock_enabled(p_clinic_id, p_dock_id)
     AND CASE p_dock_id
           WHEN 'tv-board' THEN s.dock_id = '_clinic' AND s.key = 'token_prefix'
           WHEN 'qr-checkin' THEN s.dock_id = 'qr-checkin' AND s.key = 'symptom_chips'
           ELSE false
         END
$$;
ALTER FUNCTION app.public_dock_setting(uuid, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.public_dock_setting(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_dock_setting(uuid, text) TO clinic_app;

-- ───────────── 2. Each owner's own registration ─────────────

CREATE TABLE owner_registrations (
  clinic_id       uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  user_id         uuid NOT NULL,
  -- DoctorProfileSchema, the same as a doctor's membership holds in the control plane.
  doctor_profile  jsonb NOT NULL CHECK (jsonb_typeof(doctor_profile) = 'object'),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, user_id)
);

SELECT app.force_rls('public.owner_registrations');
GRANT SELECT, INSERT, UPDATE ON owner_registrations TO clinic_app;
-- The whole clinic reads them: reception reprints an owner's prescription with these details.
CREATE POLICY app_read ON owner_registrations FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id());
-- An owner writes their own and nobody else's.
CREATE POLICY app_insert ON owner_registrations FOR INSERT TO clinic_app
  WITH CHECK (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
              AND user_id = app.current_user_id());
CREATE POLICY app_update ON owner_registrations FOR UPDATE TO clinic_app
  USING (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
         AND user_id = app.current_user_id())
  WITH CHECK (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
              AND user_id = app.current_user_id());

-- The saved profile goes to a person only when the append-only audit log shows that they saved it
-- and nobody else ever did. In any other clinic each owner is asked for their own. Another owner's
-- signature upload used to land in the same profile without counting as a save, so a signature is
-- kept only when its file (signatures/<user id>-…) is this person's.
INSERT INTO owner_registrations (clinic_id, user_id, doctor_profile, updated_at)
SELECT cs.clinic_id, saver.user_id,
       CASE WHEN strpos(coalesce(cs.owner_doctor_profile ->> 'signature_url', ''),
                        'signatures%2F' || saver.user_id::text) > 0
            THEN cs.owner_doctor_profile
            ELSE cs.owner_doctor_profile || '{"signature_url": null}'::jsonb
       END,
       cs.updated_at
  FROM clinic_settings cs
  JOIN LATERAL (
    SELECT (array_agg(a.actor_user_id))[1] AS user_id
      FROM audit_logs a
     WHERE a.clinic_id = cs.clinic_id
       AND (a.action = 'clinic.created'
            OR (a.action = 'clinic.settings_updated'
                AND 'doctor_profile' = ANY (string_to_array(a.metadata ->> 'sections', ','))))
    HAVING count(DISTINCT a.actor_user_id) = 1 AND count(*) = count(a.actor_user_id)
  ) saver ON true
 WHERE cs.owner_doctor_profile IS NOT NULL;

COMMENT ON COLUMN clinic_settings.owner_doctor_profile IS
  'Retired by patient 0021: never read or written. See owner_registrations.';
