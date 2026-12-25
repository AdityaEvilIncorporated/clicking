-- T-041 · patient 0012: extensible per-clinic settings jsonb (e.g. whatsapp_daily_digest_enabled).
ALTER TABLE clinic_settings
  ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(settings) = 'object');
