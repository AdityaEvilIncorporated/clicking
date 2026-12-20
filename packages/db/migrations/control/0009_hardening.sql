-- T-031 · control 0009: hardening follow-ups from T-009 and T-021 reviews.
--
-- 1. Prevent pinning a passing eval run as "latest" via a future-dated recorded_at: force
--    recorded_at := clock_timestamp() on every INSERT (no role can override).
-- 2. Require a 64-char SHA-256 report_sha256 from `pnpm evals --json` on any passing eval run.
-- 3. Track per-session TOTP verification timestamp (`sessions.totp_verified_at`) so admin routes
--    and `/two-factor/disable` require a fresh TOTP check within 12 hours on THIS session.

ALTER TABLE scribe_eval_runs
  ADD COLUMN report_sha256 text CHECK (report_sha256 IS NULL OR report_sha256 ~ '^[0-9a-f]{64}$');

CREATE OR REPLACE FUNCTION app.scribe_run_passes(r public.scribe_eval_runs) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT r.dataset = 'owner_clips'
     AND r.provider IN ('vertex', 'azure_bedrock')
     AND r.ai_mode = 'vertex_mumbai'
     AND r.hallucinated_rows = 0
     AND r.report_sha256 IS NOT NULL
     AND r.report_sha256 ~ '^[0-9a-f]{64}$'
     AND CASE WHEN 2 * r.tp + r.fp + r.fn = 0 THEN true
              ELSE (2 * r.tp)::numeric / (2 * r.tp + r.fp + r.fn) >= 0.92 END
$$;

CREATE FUNCTION app.scribe_eval_runs_force_recorded_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.recorded_at := clock_timestamp();
  RETURN NEW;
END
$$;

CREATE TRIGGER scribe_eval_runs_force_recorded_at
  BEFORE INSERT ON scribe_eval_runs
  FOR EACH ROW EXECUTE FUNCTION app.scribe_eval_runs_force_recorded_at();

REVOKE ALL ON FUNCTION app.scribe_eval_runs_force_recorded_at() FROM PUBLIC;

ALTER TABLE sessions
  ADD COLUMN totp_verified_at timestamptz;
