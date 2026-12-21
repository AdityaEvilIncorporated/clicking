-- Dock reception-queue: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('reception-queue', 'Reception Queue', 'mvp', 'Unified walk-in check-in, live SSE token queue, DPDP consent capture, and ready-to-print Rx tray.')
ON CONFLICT (id) DO NOTHING;
