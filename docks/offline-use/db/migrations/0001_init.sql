-- Dock offline-use · 0001: the computers that may keep today's patients (T-170, docs/OFFLINE.md).
-- Applied to every PATIENT DB (D-024). Holds no patient data.

CREATE TABLE dk_offline_use_computers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  label         text NOT NULL CHECK (btrim(label) <> '' AND length(label) <= 60),
  status        text NOT NULL DEFAULT 'requested'
                CHECK (status IN ('requested', 'approved', 'removed')),
  requested_by  uuid NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  -- The owner who approved or removed it last.
  decided_by    uuid,
  decided_at    timestamptz,
  CONSTRAINT dk_offline_use_computers_decided
    CHECK (status = 'requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  UNIQUE (clinic_id, id)
);
CREATE INDEX dk_offline_use_computers_clinic_idx
  ON dk_offline_use_computers (clinic_id, requested_at DESC);

SELECT app.enable_dock_rls('public.dk_offline_use_computers', 'offline-use');
