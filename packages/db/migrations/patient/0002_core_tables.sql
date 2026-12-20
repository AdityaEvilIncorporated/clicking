-- T-005/T-018 · patient 0002: the patient-side tables (D-024), moved from T-005's 0002 with no
-- column changes. The clinic and user tables live in the control plane, so:
--   * clinic_id columns reference clinic_mirror (this DB's registry of the clinics it serves,
--     created by the first signed mirror refresh, patient 0007) instead of clinics;
--   * user-id columns (recorded_by, doctor_id, approved_by, actor_user_id) are plain uuids: a
--     foreign key can't cross databases. RLS write checks keep them to members where it matters.
-- Column names and allowed values mirror @clinic-os/schemas exactly; packages/db tests check it.
-- Cross-table references inside a clinic use composite (clinic_id, id) keys.

-- ───────────── Mirrors of control-plane decisions (refreshed only by patient 0007) ─────────────

CREATE TABLE clinic_mirror (
  clinic_id       uuid PRIMARY KEY,
  -- control-plane clinic_sync_state.version of the snapshot applied, and when it was taken.
  version         bigint NOT NULL CHECK (version > 0),
  snapshot_at     timestamptz NOT NULL,
  -- Next time the dock set can change by the clock alone; the API refreshes after it.
  refresh_after   timestamptz,
  synced_at       timestamptz NOT NULL DEFAULT now()
);

-- Enabled docks per clinic (D-024 `clinic_docks_cache`). has_dock() reads it.
CREATE TABLE clinic_docks_cache (
  clinic_id    uuid NOT NULL REFERENCES clinic_mirror (clinic_id) ON DELETE CASCADE,
  dock_id      text NOT NULL CHECK (dock_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND length(dock_id) <= 40),
  -- NULL = until changed; otherwise the dock is off from this time even without a refresh.
  expires_at   timestamptz,
  PRIMARY KEY (clinic_id, dock_id)
);

-- Active members per clinic. app.current_clinic_id() reads it: no row, no access.
CREATE TABLE clinic_members_cache (
  clinic_id   uuid NOT NULL REFERENCES clinic_mirror (clinic_id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  role        text NOT NULL CHECK (role IN ('owner', 'doctor', 'receptionist', 'nurse')),
  PRIMARY KEY (clinic_id, user_id)
);
CREATE INDEX clinic_members_cache_user_idx ON clinic_members_cache (user_id);

-- ───────────── Patients and the consultation record ─────────────

CREATE TABLE patients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  -- E.164 and NOT unique: families share a phone.
  phone         text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  full_name     text NOT NULL CHECK (btrim(full_name) <> ''),
  age_years     integer CHECK (age_years BETWEEN 0 AND 130),
  sex           text CHECK (sex IN ('male', 'female', 'other')),
  weight_kg     numeric(5, 2) CHECK (weight_kg > 0 AND weight_kg <= 400),
  abha_number   text CHECK (abha_number ~ '^[0-9]{2}-?[0-9]{4}-?[0-9]{4}-?[0-9]{4}$'),
  allergies     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(allergies) = 'array'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, id)
);
CREATE INDEX patients_clinic_phone_idx ON patients (clinic_id, phone);
CREATE INDEX patients_full_name_trgm_idx ON patients USING gin (full_name gin_trgm_ops);

CREATE TABLE consents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id       uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('ambient_recording', 'whatsapp_rx', 'abdm_share')),
  granted          boolean NOT NULL,
  notice_version   text NOT NULL CHECK (btrim(notice_version) <> ''),
  language         text NOT NULL CHECK (language IN ('en', 'hi')),
  recorded_by      uuid NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX consents_patient_idx ON consents (clinic_id, patient_id, purpose, recorded_at DESC);

CREATE TABLE encounters (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id       uuid NOT NULL,
  doctor_id        uuid,
  token_number     integer NOT NULL CHECK (token_number > 0),
  status           text NOT NULL CHECK (status IN ('waiting', 'in_consult', 'completed', 'skipped', 'cancelled')),
  queue_position   integer CHECK (queue_position >= 0),
  vitals           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(vitals) = 'object'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, id),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id),
  CHECK (status = 'waiting' OR queue_position IS NULL),
  CHECK (status NOT IN ('in_consult', 'completed') OR doctor_id IS NOT NULL)
);
CREATE INDEX encounters_queue_idx ON encounters (clinic_id, status, queue_position);

CREATE TABLE prescriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  encounter_id    uuid NOT NULL,
  version         integer NOT NULL CHECK (version > 0),
  status          text NOT NULL CHECK (status IN ('draft', 'approved')),
  structured_rx   jsonb NOT NULL CHECK (jsonb_typeof(structured_rx) = 'object'),
  ai_draft_rx     jsonb CHECK (ai_draft_rx IS NULL OR jsonb_typeof(ai_draft_rx) = 'object'),
  edit_diff       jsonb CHECK (edit_diff IS NULL OR jsonb_typeof(edit_diff) = 'array'),
  approved_at     timestamptz,
  approved_by     uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (encounter_id, version),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id),
  CHECK (
    (status = 'approved' AND approved_at IS NOT NULL AND approved_by IS NOT NULL)
    OR (status = 'draft' AND approved_at IS NULL AND approved_by IS NULL)
  )
);

-- ───────────── Drug master (T-008 fills it; global rows have clinic_id NULL) ─────────────

CREATE TABLE drugs_master (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL = global master row; set = that clinic's "Add Custom Brand" row.
  clinic_id      uuid REFERENCES clinic_mirror (clinic_id),
  brand_name     text NOT NULL CHECK (btrim(brand_name) <> ''),
  generic_salt   text NOT NULL CHECK (btrim(generic_salt) <> ''),
  strength       text,
  dosage_form    text,
  manufacturer   text,
  schedule       text CHECK (schedule IN ('H', 'H1', 'X')),
  source         text NOT NULL CHECK (source IN ('cdci', 'snomed_ct_india', 'brand_csv', 'custom')),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drugs_master_brand_trgm_idx ON drugs_master USING gin (brand_name gin_trgm_ops);
CREATE INDEX drugs_master_salt_trgm_idx ON drugs_master USING gin (generic_salt gin_trgm_ops);
CREATE INDEX drugs_master_clinic_idx ON drugs_master (clinic_id);

CREATE TABLE alias_phonetics (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drug_id      uuid NOT NULL REFERENCES drugs_master (id) ON DELETE CASCADE,
  alias        text NOT NULL CHECK (btrim(alias) <> ''),
  dmetaphone   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (drug_id, alias)
);
CREATE INDEX alias_phonetics_dmetaphone_idx ON alias_phonetics (dmetaphone);
CREATE INDEX alias_phonetics_alias_trgm_idx ON alias_phonetics USING gin (alias gin_trgm_ops);

-- ───────────── Ports: event outbox and audit log ─────────────

CREATE TABLE event_outbox (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  type              text NOT NULL CHECK (type IN ('encounter.created', 'rx.approved', 'invoice.paid')),
  idempotency_key   text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  -- ids only, never names, phones or Rx text (AGENTS A1.3).
  payload           jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  version           integer NOT NULL DEFAULT 1 CHECK (version = 1),
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  published_at      timestamptz,
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error        text,
  UNIQUE (clinic_id, idempotency_key)
);
CREATE INDEX event_outbox_unpublished_idx ON event_outbox (occurred_at) WHERE published_at IS NULL;

CREATE TABLE audit_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL only for platform (super admin) actions.
  clinic_id       uuid REFERENCES clinic_mirror (clinic_id),
  actor_user_id   uuid,
  action          text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  entity_type     text NOT NULL CHECK (btrim(entity_type) <> ''),
  entity_id       uuid,
  -- ids and codes only, no PII (AGENTS A1.3).
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_clinic_idx ON audit_logs (clinic_id, occurred_at DESC);

