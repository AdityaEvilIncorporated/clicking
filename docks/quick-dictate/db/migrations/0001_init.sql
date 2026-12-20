-- Dock quick-dictate · 0001: ephemeral push-to-talk clip audit rows (T-023).
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_quick_dictate_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).
--
-- No audio and no PHI are stored here: raw clip bytes are processed ephemerally in memory,
-- zeroed in a finally block, and wiped_at is recorded immediately (well under the 5-minute ceiling,
-- AGENTS A1.3), paired with a zero-PII audit_logs entry (`quick_dictate.audio_wiped`).

CREATE TABLE dk_quick_dictate_clips (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  encounter_id  uuid NOT NULL,
  created_by    uuid NOT NULL,
  status        text NOT NULL DEFAULT 'processing'
                CHECK (status IN ('processing', 'completed', 'wiped', 'failed')),
  duration_ms   integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0 AND duration_ms <= 60000),
  wiped_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX dk_quick_dictate_clips_encounter_idx
  ON dk_quick_dictate_clips (clinic_id, encounter_id, created_at DESC);

SELECT app.enable_dock_rls('public.dk_quick_dictate_clips', 'quick-dictate');
