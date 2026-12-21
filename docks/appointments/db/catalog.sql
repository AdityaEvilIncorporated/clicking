-- Dock appointments: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('appointments', 'Appointments', 'v1', 'Day/week appointment slots, public online booking, and 1-click check-in to queue.')
ON CONFLICT (id) DO NOTHING;
