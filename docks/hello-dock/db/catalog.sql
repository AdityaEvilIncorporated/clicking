-- Dock hello-dock: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('hello-dock', 'Hello dock', 'shell', 'Sample dock proving the dock framework: lazy page, gated API, RLS-isolated table.')
ON CONFLICT (id) DO NOTHING;
