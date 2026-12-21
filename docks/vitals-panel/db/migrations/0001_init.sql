-- Dock vitals-panel · 0001: longitudinal structured vitals entries.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_vitals_panel_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_vitals_panel_entries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id    uuid NOT NULL,
  encounter_id  uuid,
  bp_sys        integer CHECK (bp_sys IS NULL OR bp_sys BETWEEN 40 AND 300),
  bp_dia        integer CHECK (bp_dia IS NULL OR bp_dia BETWEEN 20 AND 200),
  temp_f        numeric(5, 2) CHECK (temp_f IS NULL OR (temp_f >= 85 AND temp_f <= 115)),
  weight_kg     numeric(5, 2) CHECK (weight_kg IS NULL OR (weight_kg > 0 AND weight_kg <= 400)),
  pulse         integer CHECK (pulse IS NULL OR pulse BETWEEN 20 AND 260),
  spo2          integer CHECK (spo2 IS NULL OR spo2 BETWEEN 40 AND 100),
  height_cm     numeric(5, 2) CHECK (height_cm IS NULL OR (height_cm > 0 AND height_cm <= 250)),
  recorded_by   uuid,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id),
  CHECK (bp_sys IS NULL OR bp_dia IS NULL OR bp_dia < bp_sys)
);

CREATE INDEX dk_vitals_panel_entries_patient_idx
  ON dk_vitals_panel_entries (clinic_id, patient_id, recorded_at DESC);

CREATE INDEX dk_vitals_panel_entries_encounter_idx
  ON dk_vitals_panel_entries (clinic_id, encounter_id)
  WHERE encounter_id IS NOT NULL;

SELECT app.enable_dock_rls('public.dk_vitals_panel_entries', 'vitals-panel');
