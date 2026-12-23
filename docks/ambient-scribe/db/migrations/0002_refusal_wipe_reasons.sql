-- Dock ambient-scribe · 0002: wipe reasons for audio the server may no longer hold (T-065).
-- consent_withdrawn: the patient's latest ambient_recording consent is no longer granted.
-- scribe_off: the clinic's scribe gate was switched off while a session was open.

ALTER TABLE dk_ambient_scribe_sessions
  DROP CONSTRAINT dk_ambient_scribe_sessions_wipe_reason_check;
ALTER TABLE dk_ambient_scribe_sessions
  ADD CONSTRAINT dk_ambient_scribe_sessions_wipe_reason_check CHECK (wipe_reason IN (
    'extracted', 'extraction_failed', 'discarded',
    'sweeper_finished', 'sweeper_idle', 'orphan',
    'consent_withdrawn', 'scribe_off'));
