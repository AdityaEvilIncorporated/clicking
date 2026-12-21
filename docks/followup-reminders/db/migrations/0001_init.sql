-- Dock followup-reminders · 0001: scheduled post-visit follow-up reminders.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_followup_reminders_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_followup_reminders_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id      uuid NOT NULL,
  encounter_id    uuid,
  prescription_id uuid REFERENCES prescriptions (id) ON DELETE CASCADE,
  due_date        date NOT NULL,
  language        text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'dismissed', 'completed')),
  channel         text NOT NULL DEFAULT 'wa_me' CHECK (channel IN ('wa_me', 'meta_cloud')),
  consent_granted boolean NOT NULL DEFAULT false,
  sent_at         timestamptz,
  sent_by         uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id)
);

-- Guarantees idempotent rx.approved event_outbox ingestion even under at-least-once retries.
CREATE UNIQUE INDEX dk_followup_reminders_items_rx_uidx
  ON dk_followup_reminders_items (clinic_id, prescription_id)
  WHERE prescription_id IS NOT NULL;

CREATE INDEX dk_followup_reminders_items_clinic_due_idx
  ON dk_followup_reminders_items (clinic_id, status, due_date ASC);

CREATE INDEX dk_followup_reminders_items_clinic_patient_idx
  ON dk_followup_reminders_items (clinic_id, patient_id, due_date DESC);

SELECT app.enable_dock_rls('public.dk_followup_reminders_items', 'followup-reminders');
