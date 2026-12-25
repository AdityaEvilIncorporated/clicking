-- Dock ambient-scribe · 0005: no recording without the patient's agreement, in the database too
-- (T-095). The API asks first and answers with a sentence; this stops a path that forgot to ask.
-- Checked when a recording starts and when it is finished, which is right before the sound is sent.

CREATE TRIGGER dk_ambient_scribe_sessions_consent_start
  BEFORE INSERT ON dk_ambient_scribe_sessions
  FOR EACH ROW EXECUTE FUNCTION app.require_recording_consent();

CREATE TRIGGER dk_ambient_scribe_sessions_consent_finish
  BEFORE UPDATE ON dk_ambient_scribe_sessions
  FOR EACH ROW WHEN (OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL)
  EXECUTE FUNCTION app.require_recording_consent();
