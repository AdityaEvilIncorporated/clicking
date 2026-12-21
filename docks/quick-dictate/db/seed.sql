-- Dock quick-dictate: no seed rows. Ephemeral dictation clip audit rows only exist during active
-- consultations, and raw audio is never persisted or seeded (AGENTS A1.3). Kept as a no-op so the
-- seed runner stays uniform.
SELECT 1;
