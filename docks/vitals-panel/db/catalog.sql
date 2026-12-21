-- Dock vitals-panel: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES (
  'vitals-panel',
  'Vitals panel',
  'mvp',
  'Structured clinical vitals entry, longitudinal SVG sparklines, and pediatric weight sync.'
)
ON CONFLICT (id) DO NOTHING;
