-- T-018 · control 0002: control-plane tables (D-024). Moved unchanged from T-005's 0002 (plus the
-- encrypted BYO patient DB columns on clinics). Zero PHI: no patients, consents, encounters,
-- prescriptions, audit logs, drug master or dk_* tables here (test: control.db.test.ts).
-- Timestamps are timestamptz (UTC, shown IST). Money is integer paise.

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

-- ───────────── Clinics and memberships ─────────────

CREATE TABLE clinics (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (btrim(name) <> ''),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  city          text CHECK (city IS NULL OR btrim(city) <> ''),
  state         text CHECK (state IS NULL OR btrim(state) <> ''),
  timezone      text NOT NULL DEFAULT 'Asia/Kolkata' CHECK (timezone = 'Asia/Kolkata'),
  -- India only (AGENTS A1.4, D-009, T-014).
  data_region   text NOT NULL CHECK (data_region IN ('ap-mumbai-1', 'ap-hyderabad-1')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Bring-your-own patient DB (D-024, T-018). NULL = the shared patient DB
  -- (DEFAULT_PATIENT_DATABASE_URL). Otherwise the clinic_app URL of the clinic's own Mumbai
  -- Postgres, AES-256-GCM encrypted under CLINIC_DB_ENCRYPTION_KEY by packages/db/src/crypto.ts
  -- ('v1.' + base64url(iv | ciphertext | tag), AAD bound to the clinic id). Never plaintext.
  patient_db_url_enc      text CHECK (patient_db_url_enc IS NULL OR patient_db_url_enc ~ '^v1\.[A-Za-z0-9_-]{40,}$'),
  -- Where the owner confirmed that DB lives (must be Mumbai, D-019), recorded at onboarding.
  patient_db_region_note  text CHECK (patient_db_region_note IS NULL OR btrim(patient_db_region_note) <> ''),
  patient_db_verified_at  timestamptz,
  CHECK ((patient_db_url_enc IS NULL) = (patient_db_region_note IS NULL)),
  CHECK ((patient_db_url_enc IS NULL) = (patient_db_verified_at IS NULL))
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
