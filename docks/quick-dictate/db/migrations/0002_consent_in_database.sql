-- Dock quick-dictate · 0002: no clip without the patient's agreement, in the database too (T-095).
-- The row is written right before the clip is sent.

CREATE TRIGGER dk_quick_dictate_clips_consent
  BEFORE INSERT ON dk_quick_dictate_clips
  FOR EACH ROW EXECUTE FUNCTION app.require_recording_consent();
