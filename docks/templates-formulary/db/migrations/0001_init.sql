-- Dock templates-formulary · 0001: reusable Rx protocol templates.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_templates_formulary_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_templates_formulary_templates (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  created_by        uuid,
  name              text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 120),
  tag               text NOT NULL DEFAULT 'General' CHECK (btrim(tag) <> '' AND length(tag) <= 60),
  chief_complaints  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(chief_complaints) = 'array'),
  diagnosis         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(diagnosis) = 'array'),
  advice            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(advice) = 'array'),
  medications       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(medications) = 'array'),
  follow_up         jsonb CHECK (follow_up IS NULL OR jsonb_typeof(follow_up) = 'object'),
  use_count         integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  last_used_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX dk_templates_formulary_templates_clinic_idx
  ON dk_templates_formulary_templates (clinic_id, use_count DESC, updated_at DESC);

CREATE INDEX dk_templates_formulary_templates_clinic_tag_idx
  ON dk_templates_formulary_templates (clinic_id, tag);

SELECT app.enable_dock_rls('public.dk_templates_formulary_templates', 'templates-formulary');
