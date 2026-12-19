-- T-005 · 0002: Station + entitlement tables (docs/MASTER-PLAN.md §7).
-- Column names and allowed values mirror @clinic-os/schemas exactly; packages/db tests check it.
-- Timestamps are timestamptz (stored UTC, shown IST). Money is integer paise.
-- Cross-table references inside a clinic use composite (clinic_id, id) keys, so a row can never
-- point at another clinic's patient, encounter or user membership.

-- ───────────── Better Auth tables (snake_case; mapped in packages/station/auth, T-009) ─────────────

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text NOT NULL UNIQUE CHECK (email = lower(email) AND email LIKE '%_@_%'),
  email_verified   boolean NOT NULL DEFAULT false,
  full_name        text NOT NULL CHECK (btrim(full_name) <> ''),
  image            text,
  is_super_admin   boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token        text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  ip_address   text,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE accounts (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_id                 text NOT NULL,
  provider_id                text NOT NULL,
  access_token               text,
  refresh_token              text,
  id_token                   text,
  access_token_expires_at    timestamptz,
  refresh_token_expires_at   timestamptz,
  scope                      text,
  password                   text,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX accounts_user_id_idx ON accounts (user_id);

CREATE TABLE verifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier   text NOT NULL,
  value        text NOT NULL,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verifications_identifier_idx ON verifications (identifier);

-- ───────────── Clinics and people ─────────────

CREATE TABLE clinics (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  city          text CHECK (city IS NULL OR btrim(city) <> ''),
  state         text CHECK (state IS NULL OR btrim(state) <> ''),
  timezone      text NOT NULL DEFAULT 'Asia/Kolkata' CHECK (timezone = 'Asia/Kolkata'),
  -- India only (AGENTS A1.4, D-009, T-014).
  data_region   text NOT NULL CHECK (data_region IN ('ap-mumbai-1', 'ap-hyderabad-1')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clinic_memberships (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics (id),
  user_id          uuid NOT NULL REFERENCES users (id),
  role             text NOT NULL CHECK (role IN ('owner', 'doctor', 'receptionist', 'nurse')),
  doctor_profile   jsonb CHECK (doctor_profile IS NULL OR jsonb_typeof(doctor_profile) = 'object'),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, user_id),
  -- A doctor membership carries a doctor_profile; no other role does (MembershipSchema).
  CHECK ((role = 'doctor') = (doctor_profile IS NOT NULL))
);
CREATE INDEX clinic_memberships_user_id_idx ON clinic_memberships (user_id);

CREATE TABLE patients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics (id),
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
  clinic_id        uuid NOT NULL REFERENCES clinics (id),
  patient_id       uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('ambient_recording', 'whatsapp_rx', 'abdm_share')),
  granted          boolean NOT NULL,
  notice_version   text NOT NULL CHECK (btrim(notice_version) <> ''),
  language         text NOT NULL CHECK (language IN ('en', 'hi')),
  recorded_by      uuid NOT NULL REFERENCES users (id),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX consents_patient_idx ON consents (clinic_id, patient_id, purpose, recorded_at DESC);

CREATE TABLE encounters (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics (id),
  patient_id       uuid NOT NULL,
  doctor_id        uuid REFERENCES users (id),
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
  clinic_id       uuid NOT NULL REFERENCES clinics (id),
  encounter_id    uuid NOT NULL,
  version         integer NOT NULL CHECK (version > 0),
  status          text NOT NULL CHECK (status IN ('draft', 'approved')),
  structured_rx   jsonb NOT NULL CHECK (jsonb_typeof(structured_rx) = 'object'),
  ai_draft_rx     jsonb CHECK (ai_draft_rx IS NULL OR jsonb_typeof(ai_draft_rx) = 'object'),
  edit_diff       jsonb CHECK (edit_diff IS NULL OR jsonb_typeof(edit_diff) = 'array'),
  approved_at     timestamptz,
  approved_by     uuid REFERENCES users (id),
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
  clinic_id      uuid REFERENCES clinics (id),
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
  clinic_id         uuid NOT NULL REFERENCES clinics (id),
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
  clinic_id       uuid REFERENCES clinics (id),
  actor_user_id   uuid REFERENCES users (id),
  action          text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  entity_type     text NOT NULL CHECK (btrim(entity_type) <> ''),
  entity_id       uuid,
  -- ids and codes only, no PII (AGENTS A1.3).
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_clinic_idx ON audit_logs (clinic_id, occurred_at DESC);

-- ───────────── Docks and entitlements ─────────────

CREATE TABLE docks (
  id            text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND length(id) <= 40),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  tier          text NOT NULL CHECK (tier IN ('mvp', 'v1', 'v2', 'shell')),
  description   text NOT NULL CHECK (btrim(description) <> ''),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dock_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dock_id       text NOT NULL REFERENCES docks (id),
  version       text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  manifest      jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  released_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dock_id, version)
);

CREATE TABLE plans (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key                   text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]*$'),
  name                  text NOT NULL CHECK (btrim(name) <> ''),
  monthly_price_paise   integer NOT NULL CHECK (monthly_price_paise >= 0),
  active                boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plan_docks (
  plan_id        uuid NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  dock_id        text NOT NULL REFERENCES docks (id),
  -- { "<meter_key>": <monthly limit or null for unlimited> }
  meter_limits   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(meter_limits) = 'object'),
  PRIMARY KEY (plan_id, dock_id)
);

CREATE TABLE clinic_subscriptions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics (id),
  plan_id      uuid NOT NULL REFERENCES plans (id),
  status       text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  starts_at    timestamptz NOT NULL DEFAULT now(),
  ends_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
-- At most one live subscription per clinic.
CREATE UNIQUE INDEX clinic_subscriptions_one_live_idx
  ON clinic_subscriptions (clinic_id) WHERE status IN ('trialing', 'active');

CREATE TABLE clinic_dock_overrides (
  clinic_id    uuid NOT NULL REFERENCES clinics (id),
  dock_id      text NOT NULL REFERENCES docks (id),
  -- false = switched off for this clinic even if the plan includes it.
  enabled      boolean NOT NULL,
  source       text NOT NULL CHECK (source IN ('override', 'trial')),
  expires_at   timestamptz,
  reason       text,
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, dock_id),
  CHECK (source <> 'trial' OR expires_at IS NOT NULL)
);

CREATE TABLE dock_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics (id),
  dock_id        text NOT NULL REFERENCES docks (id),
  requested_by   uuid NOT NULL REFERENCES users (id),
  note           text,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'declined')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz,
  CHECK ((status = 'open') = (resolved_at IS NULL))
);

CREATE TABLE usage_meters (
  clinic_id      uuid NOT NULL REFERENCES clinics (id),
  dock_id        text NOT NULL REFERENCES docks (id),
  meter_key      text NOT NULL CHECK (meter_key ~ '^[a-z][a-z0-9_]*$'),
  period_start   date NOT NULL CHECK (extract(day FROM period_start) = 1),
  used           integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, dock_id, meter_key, period_start)
);

CREATE TABLE feature_flags (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_.]*$'),
  -- NULL = global default; set = per-clinic override.
  clinic_id     uuid REFERENCES clinics (id),
  enabled       boolean NOT NULL DEFAULT false,
  description   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (key, clinic_id)
);
