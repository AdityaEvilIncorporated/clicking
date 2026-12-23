-- Dock qr-checkin: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('qr-checkin', 'QR Self Check-In', 'v1', 'Walk-in patients check in from their phone by QR; reception confirms who they are before they join the queue.')
ON CONFLICT (id) DO NOTHING;
