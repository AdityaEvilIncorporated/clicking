-- Dock teleconsult: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('teleconsult', 'Video Teleconsult', 'shell', 'Browser video consultation room with instant digital Rx sharing.')
ON CONFLICT (id) DO NOTHING;
