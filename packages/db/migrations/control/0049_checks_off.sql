-- T-190 · control 0049: a Super Admin may switch a prescription check off for one clinic (D-067).
-- Zero PHI. Run it before the API that uses it: every signed-in call reads app.checks_off().
--
-- Every check is on until a row here says otherwise. Each change is a new row with who, when and why,
-- and no row is ever changed, so the reason stays after the check is on again. The newest row of a
-- clinic and a check counts. Patient consent, the doctor's approval, the scribe gate and the deletion
-- of recordings are not in the list on purpose: no row can name them.

CREATE TABLE clinic_check_changes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics (id),
  check_id    text NOT NULL
              CHECK (check_id IN ('allergy', 'duplicate', 'max_dose', 'schedule', 'missing_dose')),
  off         boolean NOT NULL,
  reason      text CHECK (char_length(reason) <= 300),
  changed_by  uuid NOT NULL REFERENCES users (id),
  changed_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT clinic_check_off_needs_reason
    CHECK (NOT off OR char_length(btrim(coalesce(reason, ''))) >= 5)
);
CREATE INDEX clinic_check_changes_latest_idx
  ON clinic_check_changes (clinic_id, check_id, changed_at DESC, id DESC);

SELECT app.force_rls('public.clinic_check_changes');

CREATE FUNCTION app.trg_check_changes_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'changes to the checks are append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
REVOKE ALL ON FUNCTION app.trg_check_changes_keep() FROM PUBLIC;
CREATE TRIGGER clinic_check_changes_append_only BEFORE UPDATE OR DELETE ON clinic_check_changes
  FOR EACH ROW EXECUTE FUNCTION app.trg_check_changes_keep();

GRANT SELECT, INSERT ON clinic_check_changes TO clinic_app;
CREATE POLICY app_admin_read ON clinic_check_changes FOR SELECT TO clinic_app
  USING ((SELECT app.admin_level()) IN ('super_admin', 'support'));
CREATE POLICY app_super_add ON clinic_check_changes FOR INSERT TO clinic_app
  WITH CHECK ((SELECT app.is_super_admin()) AND changed_by = app.current_user_id());
GRANT SELECT ON clinic_check_changes TO clinic_security;
CREATE POLICY security_read ON clinic_check_changes FOR SELECT TO clinic_security USING (true);

-- The checks that are off, as a JSON list, for a person who works in the clinic. Anyone else gets
-- an empty list, which means that every check runs.
CREATE FUNCTION app.checks_off(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_agg(latest.check_id ORDER BY latest.check_id) FILTER (WHERE latest.off), '[]')
    FROM (SELECT DISTINCT ON (k.check_id) k.check_id, k.off
            FROM public.clinic_check_changes k
           WHERE k.clinic_id = p_clinic_id
             AND EXISTS (SELECT 1 FROM public.clinic_memberships m
                          WHERE m.clinic_id = p_clinic_id AND m.active
                            AND m.user_id = app.current_user_id())
           ORDER BY k.check_id, k.changed_at DESC, k.id DESC) latest
$$;
ALTER FUNCTION app.checks_off(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.checks_off(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.checks_off(uuid) TO clinic_app;
