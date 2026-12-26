-- T-175 · patient 0037: every doctor has their own letterhead.
-- clinic_settings.letterhead stays as what a doctor who has saved none starts from.

CREATE TABLE doctor_letterheads (
  clinic_id   uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  user_id     uuid NOT NULL,
  -- LetterheadConfigSchema, the same as clinic_settings.letterhead.
  letterhead  jsonb NOT NULL CHECK (jsonb_typeof(letterhead) = 'object'),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, user_id)
);

SELECT app.force_rls('public.doctor_letterheads');
GRANT SELECT, INSERT, UPDATE ON doctor_letterheads TO clinic_app;
-- The whole clinic reads them: a colleague may open or print a prescription this doctor approved.
CREATE POLICY app_read ON doctor_letterheads FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id());
-- An owner or doctor writes their own and nobody else's.
CREATE POLICY app_insert ON doctor_letterheads FOR INSERT TO clinic_app
  WITH CHECK (clinic_id = app.current_clinic_id()
              AND app.current_clinic_role() IN ('owner', 'doctor')
              AND user_id = app.current_user_id());
CREATE POLICY app_update ON doctor_letterheads FOR UPDATE TO clinic_app
  USING (clinic_id = app.current_clinic_id()
         AND app.current_clinic_role() IN ('owner', 'doctor')
         AND user_id = app.current_user_id())
  WITH CHECK (clinic_id = app.current_clinic_id()
              AND app.current_clinic_role() IN ('owner', 'doctor')
              AND user_id = app.current_user_id());

-- The shared letterhead goes, whole, to everyone who ever saved it, so nothing they print changes
-- today. Everyone else goes on with the same look, but without the line about a doctor's
-- credentials, which was never theirs.
INSERT INTO doctor_letterheads (clinic_id, user_id, letterhead, updated_at)
SELECT cs.clinic_id, editor.user_id, cs.letterhead, cs.updated_at
  FROM clinic_settings cs
  JOIN LATERAL (
    SELECT DISTINCT a.actor_user_id AS user_id
      FROM audit_logs a
     WHERE a.clinic_id = cs.clinic_id
       AND a.actor_user_id IS NOT NULL
       AND (a.action = 'clinic.letterhead_updated'
            OR (a.action = 'clinic.settings_updated'
                AND 'letterhead' = ANY (string_to_array(a.metadata ->> 'sections', ','))))
  ) editor ON true;

-- Patient 0036 let a doctor write the letterhead everyone shared. Nobody may any more.
DROP FUNCTION app.save_clinic_letterhead(jsonb);
DROP POLICY security_all ON public.clinic_settings;
REVOKE ALL ON public.clinic_settings FROM clinic_security;

COMMENT ON COLUMN clinic_settings.letterhead IS
  'What a doctor who has not saved their own letterhead prints on. See doctor_letterheads.';
