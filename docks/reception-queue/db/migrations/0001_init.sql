-- Dock reception-queue · 0001: front-desk check-in metadata and approved-Rx print tray.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_reception_queue_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_reception_queue_checkins (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  encounter_id      uuid NOT NULL,
  patient_id        uuid NOT NULL,
  fee_status        text NOT NULL DEFAULT 'due' CHECK (fee_status IN ('upi', 'cash', 'due')),
  fee_amount_paise  integer NOT NULL DEFAULT 50000 CHECK (fee_amount_paise >= 0),
  consent_ambient   boolean NOT NULL DEFAULT false,
  consent_whatsapp  boolean NOT NULL DEFAULT false,
  consent_language  text NOT NULL DEFAULT 'en' CHECK (consent_language IN ('en', 'hi')),
  notice_version    text NOT NULL DEFAULT '2026-12-v1' CHECK (btrim(notice_version) <> ''),
  checked_in_by     uuid NOT NULL,
  checked_in_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, encounter_id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX dk_reception_queue_checkins_clinic_idx
  ON dk_reception_queue_checkins (clinic_id, checked_in_at DESC);

SELECT app.enable_dock_rls('public.dk_reception_queue_checkins', 'reception-queue');

CREATE TABLE dk_reception_queue_print_tray (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  prescription_id   uuid NOT NULL REFERENCES prescriptions (id) ON DELETE CASCADE,
  encounter_id      uuid NOT NULL,
  patient_id        uuid NOT NULL,
  status            text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'printed')),
  printed_at        timestamptz,
  printed_by        uuid,
  whatsapp_sent_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, prescription_id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX dk_reception_queue_print_tray_clinic_idx
  ON dk_reception_queue_print_tray (clinic_id, status, created_at DESC);

SELECT app.enable_dock_rls('public.dk_reception_queue_print_tray', 'reception-queue');
