-- T-009 · patient 0009: per-clinic settings captured by the a1 onboarding (practice type, contact
-- number and letterhead for Rx printing, the owner's doctor credentials). Lives in the patient DB
-- next to the prescriptions that print with it (D-024); written by the API through
-- getClinicDb(clinicId) right after app.create_clinic_with_owner() commits in the control plane.

CREATE TABLE clinic_settings (
  clinic_id              uuid PRIMARY KEY REFERENCES clinic_mirror (clinic_id),
  practice_type          text NOT NULL DEFAULT 'solo' CHECK (practice_type IN ('solo', 'polyclinic', 'specialty')),
  -- The clinic's own contact number (printed on the letterhead), never a patient's.
  phone                  text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  letterhead             jsonb NOT NULL DEFAULT '{"mode":"blank","paper_size":"A4","top_margin_mm":28,"bottom_margin_mm":24}'::jsonb
                         CHECK (jsonb_typeof(letterhead) = 'object'),
  -- DoctorProfileSchema (registration number, council, qualifications) of an owner who consults.
  owner_doctor_profile   jsonb CHECK (owner_doctor_profile IS NULL OR jsonb_typeof(owner_doctor_profile) = 'object'),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

SELECT app.force_rls('public.clinic_settings');
GRANT SELECT, INSERT, UPDATE ON clinic_settings TO clinic_app;
-- Every active member reads their clinic's settings; only the owner writes them.
CREATE POLICY app_read ON clinic_settings FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id());
CREATE POLICY app_insert ON clinic_settings FOR INSERT TO clinic_app
  WITH CHECK (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner');
CREATE POLICY app_update ON clinic_settings FOR UPDATE TO clinic_app
  USING (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner')
  WITH CHECK (clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner');
