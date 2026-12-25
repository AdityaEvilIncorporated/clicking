-- Dock templates-formulary: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES (
  'templates-formulary',
  'Templates and formulary',
  'mvp',
  'Reusable Rx protocol templates and personal doctor formulary with 1-tap apply into consultation.'
)
ON CONFLICT (id) DO NOTHING;
