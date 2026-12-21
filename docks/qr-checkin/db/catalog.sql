-- Dock qr-checkin: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('qr-checkin', 'QR Self Check-In', 'v1', 'Mobile QR walk-in self check-in with family chips, DPDP consents, and instant token issuance.')
ON CONFLICT (id) DO NOTHING;
