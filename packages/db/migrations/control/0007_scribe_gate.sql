-- T-021 · control 0007: the per-clinic scribe gate (AGENTS A3, docs/04 §6, D-024).
--
-- Placement: control plane. An eval run row holds only counts, the provider, the AI mode and who
-- recorded it: no transcript, draft, audio or case text, so no PHI (the column-name guard in
-- packages/db/test/control.db.test.ts stays green). The live switch is a per-clinic setting next to
-- the entitlements, and the dock entitlement for ambient-scribe stays a separate question.
-- (Numbered 0007 because the T-009 auth port takes control 0006; the runner applies by name.)
--
-- Rule (same as scribeGateDecision in @clinic-os/scribe): the ambient scribe can be live for a
-- clinic only while the clinic's LATEST eval run is on the owner's clips, ran a real India
-- pipeline (vertex | azure_bedrock under AI_MODE=vertex_mumbai), has 0 hallucinated dose rows and
-- drug F1 >= 0.92. The check is a trigger, so it binds every role: clinic owners, super admins
-- and the migration owner alike (no override). A later failing run switches the scribe off.

CREATE TABLE scribe_eval_runs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinics (id),
  dataset            text NOT NULL CHECK (dataset IN ('owner_clips', 'synthetic_gold')),
  provider           text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,30}$'),
  ai_mode            text NOT NULL CHECK (ai_mode IN ('mock', 'dev_synthetic', 'vertex_mumbai')),
  cases              integer NOT NULL CHECK (cases > 0),
  tp                 integer NOT NULL CHECK (tp >= 0),
  fp                 integer NOT NULL CHECK (fp >= 0),
  fn                 integer NOT NULL CHECK (fn >= 0),
  predicted_rows     integer NOT NULL CHECK (predicted_rows >= 0),
  hallucinated_rows  integer NOT NULL CHECK (hallucinated_rows >= 0 AND hallucinated_rows <= predicted_rows),
  -- Pipeline build that produced the run (git sha or version), so a result can be traced.
  pipeline_version   text NOT NULL CHECK (pipeline_version ~ '^[A-Za-z0-9._-]{1,64}$'),
  recorded_by        uuid REFERENCES users (id),
  recorded_at        timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX scribe_eval_runs_latest_idx ON scribe_eval_runs (clinic_id, recorded_at DESC, id DESC);

CREATE TABLE clinic_scribe_settings (
  clinic_id    uuid PRIMARY KEY REFERENCES clinics (id),
  live         boolean NOT NULL DEFAULT false,
  -- The run that justified the last change (required while live).
  eval_run_id  uuid REFERENCES scribe_eval_runs (id),
  changed_by   uuid REFERENCES users (id),
  changed_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT live OR eval_run_id IS NOT NULL)
);

SELECT app.force_rls('public.scribe_eval_runs');
SELECT app.force_rls('public.clinic_scribe_settings');

-- ───────────── The rule ─────────────

CREATE FUNCTION app.scribe_run_passes(r public.scribe_eval_runs) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT r.dataset = 'owner_clips'
     AND r.provider IN ('vertex', 'azure_bedrock')
     AND r.ai_mode = 'vertex_mumbai'
     AND r.hallucinated_rows = 0
     AND CASE WHEN 2 * r.tp + r.fp + r.fn = 0 THEN true
              ELSE (2 * r.tp)::numeric / (2 * r.tp + r.fp + r.fn) >= 0.92 END
$$;

-- Latest run of a clinic (newest recorded_at, then id). Invoker rights: called only from the
-- SECURITY DEFINER gate trigger below (runs as the migration owner, so it sees every run).
CREATE FUNCTION app.latest_scribe_eval_run(p_clinic_id uuid) RETURNS public.scribe_eval_runs
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT r.* FROM public.scribe_eval_runs r
   WHERE r.clinic_id = p_clinic_id
   ORDER BY r.recorded_at DESC, r.id DESC
   LIMIT 1
$$;

-- SECURITY DEFINER (migration owner) so the check reads the true latest run whatever the caller's
-- RLS; clinic_app gets no EXECUTE on the helpers.
CREATE FUNCTION app.scribe_gate_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  latest public.scribe_eval_runs;
BEGIN
  NEW.changed_at := now();
  IF NOT NEW.live THEN
    RETURN NEW;
  END IF;
  latest := app.latest_scribe_eval_run(NEW.clinic_id);
  IF latest.id IS NULL THEN
    RAISE EXCEPTION 'scribe gate: no eval run recorded for this clinic'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
  END IF;
  IF NEW.eval_run_id IS DISTINCT FROM latest.id THEN
    RAISE EXCEPTION 'scribe gate: eval_run_id must be the clinic''s latest eval run'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
  END IF;
  IF NOT app.scribe_run_passes(latest) THEN
    RAISE EXCEPTION 'scribe gate: latest eval run does not pass (0%% hallucinated doses, drug F1 >= 92%%, owner clips, India pipeline)'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scribe_gate';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER clinic_scribe_settings_gate
  BEFORE INSERT OR UPDATE ON clinic_scribe_settings
  FOR EACH ROW EXECUTE FUNCTION app.scribe_gate_check();

-- A newer run that fails turns the scribe off for that clinic (SECURITY DEFINER: the recorder
-- may not be allowed to write settings itself).
CREATE FUNCTION app.scribe_run_recorded() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.scribe_run_passes(NEW) THEN
    UPDATE public.clinic_scribe_settings
       SET live = false, eval_run_id = NEW.id, changed_by = NEW.recorded_by
     WHERE clinic_id = NEW.clinic_id AND live;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER scribe_eval_runs_recorded
  AFTER INSERT ON scribe_eval_runs
  FOR EACH ROW EXECUTE FUNCTION app.scribe_run_recorded();

-- Eval runs are append-only evidence.
CREATE FUNCTION app.scribe_eval_runs_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'scribe_eval_runs is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER scribe_eval_runs_append_only
  BEFORE UPDATE OR DELETE ON scribe_eval_runs
  FOR EACH ROW EXECUTE FUNCTION app.scribe_eval_runs_immutable();

REVOKE ALL ON FUNCTION app.scribe_run_passes(public.scribe_eval_runs),
  app.latest_scribe_eval_run(uuid), app.scribe_gate_check(), app.scribe_run_recorded(),
  app.scribe_eval_runs_immutable() FROM PUBLIC;

-- ───────────── Who may do what (clinic_app) ─────────────
-- Runs: the clinic's members read their own; only a super admin records one (admin portal, T-010),
-- as themselves. The migration owner (CLI) records through its migration_owner policy.
GRANT SELECT, INSERT ON scribe_eval_runs TO clinic_app;
CREATE POLICY app_read ON scribe_eval_runs FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id() OR app.is_super_admin());
CREATE POLICY app_record ON scribe_eval_runs FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND recorded_by = app.current_user_id());

-- Live switch: the clinic owner (or a super admin) flips it; the trigger above decides if it may be on.
GRANT SELECT, INSERT, UPDATE ON clinic_scribe_settings TO clinic_app;
CREATE POLICY app_read ON clinic_scribe_settings FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id() OR app.is_super_admin());
CREATE POLICY app_write ON clinic_scribe_settings FOR INSERT TO clinic_app
  WITH CHECK ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin());
CREATE POLICY app_update ON clinic_scribe_settings FOR UPDATE TO clinic_app
  USING ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin())
  WITH CHECK ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin());
