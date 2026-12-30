-- Dock offline-use: its row in the control plane's dock catalogue (applied on every migrate, idempotent).
-- In no plan: off for every clinic until AnAtom switches it on for one (docs/OFFLINE.md, rule 8).

INSERT INTO docks (id, name, tier, description)
VALUES ('offline-use', 'Work without internet', 'v1', 'A clinic computer that the owner approves keeps today’s patients, so they can still be read while the internet is down.')
ON CONFLICT (id) DO NOTHING;
