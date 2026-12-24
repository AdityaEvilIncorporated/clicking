-- T-094 · control 0016: each clinic has its own deal (D-034). Zero PHI.
--
--   clinic_deals       one row per version: price, features and limits. A row never changes; a change
--                      is a new version that starts now or later. The version in force is the newest
--                      one that has started, so saving a new version also replaces every older one
--                      that was still waiting to start.
--   clinic_deal_notes  private notes of one version, for Super Admins only. A table of its own,
--                      because clinic_app reads for clinics and admins alike and row security works
--                      on rows, not columns.
--
-- A plan is a template: it is copied into a deal and never read again. clinic_subscriptions stays
-- the on/off state (trialing, active, past due, cancelled), and clinic_dock_overrides still win
-- over the deal. Nothing here can hold a safety check or the scribe gate: `features` accepts only
-- ids from docks, each with an add-on price and usage limits.

CREATE TABLE clinic_deals (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinics (id),
  version            integer NOT NULL CHECK (version > 0),
  effective_from     timestamptz NOT NULL DEFAULT now(),
  -- The plan it was copied from. Information only.
  template_plan_id   uuid REFERENCES plans (id),
  name               text NOT NULL CHECK (btrim(name) <> ''),
  billing_period     text NOT NULL CHECK (billing_period IN ('monthly', 'quarterly', 'yearly')),
  -- Money is integer paise. The amount, the discount and add-on prices are per billing period.
  amount_paise       integer NOT NULL CHECK (amount_paise >= 0),
  gst                text NOT NULL CHECK (gst IN ('none', 'included', 'extra')),
  setup_fee_paise    integer NOT NULL DEFAULT 0 CHECK (setup_fee_paise >= 0),
  discount_paise     integer NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  -- Last day of the discount (IST).
  discount_ends_on   date,
  -- { "<dock id>": { "addon_price_paise": 49900 or null, "limits": { "<meter key>": 600 or null } } }
  -- null price = part of the amount; null limit = unlimited.
  features           jsonb NOT NULL,
  trial_ends_on      date,
  starts_on          date NOT NULL,
  renews_on          date,
  created_by         uuid REFERENCES users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, version),
  CHECK (effective_from >= created_at),
  CHECK (discount_paise <= amount_paise),
  CHECK ((discount_paise > 0) = (discount_ends_on IS NOT NULL)),
  CHECK (renews_on >= starts_on)
);

CREATE TABLE clinic_deal_notes (
  deal_id   uuid PRIMARY KEY REFERENCES clinic_deals (id),
  notes     text NOT NULL CHECK (btrim(notes) <> '' AND length(notes) <= 4000)
);

SELECT app.force_rls('public.clinic_deals');
SELECT app.force_rls('public.clinic_deal_notes');

-- ───────────── Only real features, and nothing else, inside a deal ─────────────

CREATE FUNCTION app.trg_check_deal_features() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_dock text;
  v_feature jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now(); -- With the CHECK on effective_from: no version starts in the past.
  END IF;
  IF jsonb_typeof(NEW.features) <> 'object' THEN
    RAISE EXCEPTION 'features must be an object' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_dock, v_feature IN SELECT f.key, f.value FROM jsonb_each(NEW.features) f LOOP
    IF NOT EXISTS (SELECT 1 FROM public.docks d WHERE d.id = v_dock) THEN
      RAISE EXCEPTION 'unknown feature in a deal' USING ERRCODE = 'check_violation';
    END IF;
    IF jsonb_typeof(v_feature) IS DISTINCT FROM 'object'
       OR v_feature - 'addon_price_paise' - 'limits' <> '{}'::jsonb
       OR jsonb_typeof(v_feature -> 'limits') IS DISTINCT FROM 'object'
       OR NOT app.is_count_or_null(v_feature -> 'addon_price_paise') THEN
      RAISE EXCEPTION 'a feature holds an add-on price and limits only' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_each(v_feature -> 'limits') l WHERE NOT app.is_count_or_null(l.value)) THEN
      RAISE EXCEPTION 'a limit is a whole number or null' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;

-- A whole number from 0, or null. A missing value (SQL NULL) is false.
CREATE FUNCTION app.is_count_or_null(p_value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(
    jsonb_typeof(p_value) = 'null'
    OR (jsonb_typeof(p_value) = 'number' AND (p_value #>> '{}') ~ '^[0-9]{1,15}$'), false)
$$;

CREATE TRIGGER clinic_deals_check_features BEFORE INSERT OR UPDATE ON clinic_deals
  FOR EACH ROW EXECUTE FUNCTION app.trg_check_deal_features();

-- ───────────── A clinic's first deal is a copy of its plan ─────────────

-- Does nothing when the clinic already has a deal. Without a plan the deal is empty.
-- A stored limit that is not a whole number counts as unlimited today, so it is copied as null.
CREATE FUNCTION app.copy_plan_to_first_deal(
  p_clinic_id uuid, p_plan_id uuid, p_status text, p_starts_at timestamptz, p_ends_at timestamptz
) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  INSERT INTO public.clinic_deals (
    clinic_id, version, template_plan_id, name, billing_period, amount_paise, gst, features,
    trial_ends_on, starts_on, renews_on, created_by)
  SELECT p_clinic_id, 1, p.id, coalesce(p.name, 'No plan'), 'monthly',
         coalesce(p.monthly_price_paise, 0), 'none',
         coalesce((
           SELECT jsonb_object_agg(pd.dock_id, jsonb_build_object(
                    'addon_price_paise', NULL,
                    'limits', coalesce((
                      SELECT jsonb_object_agg(l.key,
                               CASE WHEN app.is_count_or_null(l.value) THEN l.value ELSE 'null'::jsonb END)
                        FROM jsonb_each(pd.meter_limits) l), '{}'::jsonb)))
             FROM public.plan_docks pd WHERE pd.plan_id = p.id), '{}'::jsonb),
         CASE WHEN p_status = 'trialing' THEN (p_ends_at AT TIME ZONE 'Asia/Kolkata')::date END,
         (coalesce(p_starts_at, now()) AT TIME ZONE 'Asia/Kolkata')::date,
         CASE WHEN p_status <> 'trialing' THEN (p_ends_at AT TIME ZONE 'Asia/Kolkata')::date END,
         app.current_user_id()
    FROM (SELECT 1) AS one LEFT JOIN public.plans p ON p.id = p_plan_id
   WHERE NOT EXISTS (SELECT 1 FROM public.clinic_deals d WHERE d.clinic_id = p_clinic_id)
$$;

-- Every existing clinic: from its live subscription, else its latest one, else an empty deal.
SELECT app.copy_plan_to_first_deal(c.id, s.plan_id, s.status, s.starts_at, s.ends_at)
  FROM clinics c
  LEFT JOIN LATERAL (
    SELECT cs.* FROM clinic_subscriptions cs WHERE cs.clinic_id = c.id
     ORDER BY cs.status IN ('trialing', 'active') DESC, cs.created_at DESC LIMIT 1
  ) s ON true;

-- New clinics: whoever adds the first subscription (sign-up, admin, seed) gets the copy with it.
CREATE FUNCTION app.trg_first_deal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.copy_plan_to_first_deal(
    NEW.clinic_id, NEW.plan_id, NEW.status, NEW.starts_at, NEW.ends_at);
  RETURN NULL;
END
$$;
CREATE TRIGGER clinic_subscriptions_first_deal AFTER INSERT ON clinic_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.trg_first_deal();

-- A clinic can have a deal that came from no template. The column is no longer read.
ALTER TABLE clinic_subscriptions ALTER COLUMN plan_id DROP NOT NULL;

-- ───────────── What a clinic has now ─────────────

-- The version that takes over next: newer than the one in force and not started yet.
CREATE FUNCTION app.next_deal(p_clinic_id uuid)
RETURNS TABLE (effective_from timestamptz, features jsonb)
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT d.effective_from, d.features FROM public.clinic_deals d
   WHERE d.clinic_id = p_clinic_id
     AND d.effective_from > now()
     AND d.version > coalesce((SELECT max(c.version) FROM public.clinic_deals c
                                WHERE c.clinic_id = p_clinic_id AND c.effective_from <= now()), 0)
   ORDER BY d.effective_from, d.version DESC LIMIT 1
$$;

-- The features of the deal in force, while the subscription is live. `ends_at` is when a feature
-- stops by the clock: the subscription ends, or the next version starts without it.
CREATE FUNCTION app.live_deal_features(p_clinic_id uuid)
RETURNS TABLE (dock_id text, limits jsonb, ends_at timestamptz)
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT f.key, f.value -> 'limits',
         least(s.ends_at, CASE WHEN NOT n.features ? f.key THEN n.effective_from END)
    FROM public.clinic_subscriptions s
    JOIN LATERAL (
      SELECT d.version, d.features FROM public.clinic_deals d
       WHERE d.clinic_id = p_clinic_id AND d.effective_from <= now()
       ORDER BY d.version DESC LIMIT 1
    ) d ON true
    LEFT JOIN LATERAL app.next_deal(p_clinic_id) n ON true
    CROSS JOIN LATERAL jsonb_each(d.features) f
   WHERE s.clinic_id = p_clinic_id
     AND s.status IN ('trialing', 'active')
     AND s.starts_at <= now()
     AND (s.ends_at IS NULL OR s.ends_at > now())
$$;

-- For the API: features and limits without prices, for any member of the clinic and for admins.
CREATE FUNCTION app.clinic_deal_features(p_clinic_id uuid)
RETURNS TABLE (dock_id text, limits jsonb)
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT f.dock_id, f.limits FROM app.live_deal_features(p_clinic_id) f
   WHERE p_clinic_id = app.current_clinic_id()
      OR app.admin_level() IN ('super_admin', 'support')
$$;

-- Same rule as before (control 0003), with the deal in place of the plan.
CREATE OR REPLACE FUNCTION app.dock_enabled(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    ELSE coalesce(
      (SELECT o.enabled
         FROM public.clinic_dock_overrides o
        WHERE o.clinic_id = p_clinic_id
          AND o.dock_id = p_dock_id
          AND (o.expires_at IS NULL OR o.expires_at > now())),
      EXISTS (SELECT 1 FROM app.live_deal_features(p_clinic_id) f WHERE f.dock_id = p_dock_id)
    )
  END
$$;

-- Same snapshot as before (control 0004), with the deal in place of the plan. A version that is
-- waiting to start counts as a moment when a feature can switch on.
CREATE OR REPLACE FUNCTION app.mirror_snapshot(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH ovr AS (
    SELECT o.dock_id, o.enabled, o.expires_at
      FROM public.clinic_dock_overrides o
     WHERE o.clinic_id = p_clinic_id
       AND (o.expires_at IS NULL OR o.expires_at > now())
  ), enabled AS (
    SELECT o.dock_id, o.expires_at FROM ovr o WHERE o.enabled
    UNION ALL
    SELECT f.dock_id, f.ends_at
      FROM app.live_deal_features(p_clinic_id) f
     WHERE NOT EXISTS (SELECT 1 FROM ovr o WHERE o.dock_id = f.dock_id)
  )
  SELECT jsonb_build_object(
    'v', 1,
    'clinic_id', c.id,
    'version', st.version,
    'snapshot_at', now(),
    'refresh_after', (
      SELECT min(t) FROM (
        SELECT o.expires_at AS t FROM ovr o WHERE o.expires_at IS NOT NULL AND NOT o.enabled
        UNION ALL
        SELECT s.starts_at FROM public.clinic_subscriptions s
         WHERE s.clinic_id = p_clinic_id AND s.status IN ('trialing', 'active') AND s.starts_at > now()
        UNION ALL
        SELECT n.effective_from FROM app.next_deal(p_clinic_id) n
      ) AS x),
    'docks', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('dock_id', e.dock_id, 'expires_at', e.expires_at)
                        ORDER BY e.dock_id)
         FROM enabled e), '[]'::jsonb),
    'members', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role) ORDER BY m.user_id)
         FROM public.clinic_memberships m
        WHERE m.clinic_id = p_clinic_id AND m.active), '[]'::jsonb)
  )
  FROM public.clinics c JOIN public.clinic_sync_state st ON st.clinic_id = c.id
  WHERE c.id = p_clinic_id
$$;

-- A template no longer reaches the clinics that started from it; a new deal version does.
DROP TRIGGER plan_docks_sync ON plan_docks;
DROP FUNCTION app.trg_clinic_sync_plan();
CREATE TRIGGER clinic_deals_sync AFTER INSERT OR UPDATE OR DELETE ON clinic_deals
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_bump();

-- ───────────── Owners and access ─────────────

ALTER FUNCTION app.trg_check_deal_features() OWNER TO clinic_security;
ALTER FUNCTION app.is_count_or_null(jsonb) OWNER TO clinic_security;
ALTER FUNCTION app.copy_plan_to_first_deal(uuid, uuid, text, timestamptz, timestamptz) OWNER TO clinic_security;
ALTER FUNCTION app.trg_first_deal() OWNER TO clinic_security;
ALTER FUNCTION app.live_deal_features(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.next_deal(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.clinic_deal_features(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.trg_check_deal_features(), app.is_count_or_null(jsonb),
  app.copy_plan_to_first_deal(uuid, uuid, text, timestamptz, timestamptz), app.trg_first_deal(),
  app.live_deal_features(uuid), app.next_deal(uuid), app.clinic_deal_features(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clinic_deal_features(uuid) TO clinic_app;

GRANT SELECT, INSERT ON clinic_deals TO clinic_security;
GRANT SELECT ON plans, docks TO clinic_security;
CREATE POLICY security_read ON clinic_deals FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_first_deal ON clinic_deals FOR INSERT TO clinic_security WITH CHECK (version = 1);
CREATE POLICY security_read ON plans FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON docks FOR SELECT TO clinic_security USING (true);

-- No UPDATE or DELETE for anyone: old versions stay as they were.
-- The price is for the clinic's owner, not for its other staff.
GRANT SELECT, INSERT ON clinic_deals, clinic_deal_notes TO clinic_app;
CREATE POLICY app_read ON clinic_deals FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner')
  OR (SELECT app.admin_level()) IN ('super_admin', 'support')
);
CREATE POLICY app_add_version ON clinic_deals FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND created_by = app.current_user_id());
CREATE POLICY app_super_read ON clinic_deal_notes FOR SELECT TO clinic_app USING (app.is_super_admin());
CREATE POLICY app_super_add ON clinic_deal_notes FOR INSERT TO clinic_app WITH CHECK (app.is_super_admin());
