-- Dock fee-tally: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('fee-tally', 'Fee Tally', 'mvp', 'Cash/UPI per-visit fee tally, unpaid queue tracker, and daily close ledger.')
ON CONFLICT (id) DO NOTHING;
