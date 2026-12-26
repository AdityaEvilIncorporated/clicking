-- T-156 · control 0036: clinic pause, cancel, and manual-days payment due notice.
-- Adds 'paused' subscription status, notice_sent_at / notice_note columns,
-- stops dock access when paused / cancelled / past_due after ends_at,
-- keeps plan features active during an unexpired past_due grace period,
-- and exposes app.clinic_access_row() for zero-extra-query session reads.

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE contype = 'c'
       AND conrelid = 'public.clinic_subscriptions'::regclass
       AND pg_get_constraintdef(oid) LIKE '%past_due%'
  LOOP
    EXECUTE format('ALTER TABLE public.clinic_subscriptions DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.clinic_subscriptions
  ADD CONSTRAINT clinic_subscriptions_status_check
  CHECK (status IN ('trialing', 'active', 'past_due', 'paused', 'cancelled'));

ALTER TABLE public.clinic_subscriptions
  ADD COLUMN IF NOT EXISTS notice_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS notice_note text
    CHECK (notice_note IS NULL OR (btrim(notice_note) <> '' AND length(notice_note) <= 240));

-- True when the clinic's latest subscription row blocks clinical use:
-- paused, cancelled (immediately or once ends_at passes), or past_due once ends_at passes.
-- Note: past_due with NULL ends_at stays allowed for backwards compatibility with existing deals.
CREATE FUNCTION app.clinic_is_stopped(p_clinic_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce((
    SELECT (
      s.status = 'paused'
      OR (s.status = 'cancelled' AND (s.ends_at IS NULL OR s.ends_at <= now()))
      OR (s.status = 'past_due' AND s.ends_at IS NOT NULL AND s.ends_at <= now())
    )
    FROM public.clinic_subscriptions s
    WHERE s.clinic_id = p_clinic_id
    ORDER BY s.created_at DESC, s.id DESC
    LIMIT 1
  ), false)
$$;

ALTER FUNCTION app.clinic_is_stopped(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.clinic_is_stopped(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clinic_is_stopped(uuid) TO clinic_security;

-- Keep deal features live during an unexpired past_due grace period so the clinic works
-- normally until the due-notice cutoff passes.
CREATE OR REPLACE FUNCTION app.live_deal_features(p_clinic_id uuid)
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
     AND (
       s.status IN ('trialing', 'active')
       OR (s.status = 'past_due' AND s.ends_at IS NOT NULL AND s.ends_at > now())
     )
     AND s.starts_at <= now()
     AND (s.ends_at IS NULL OR s.ends_at > now())
$$;

-- Return false for every dock (including manual overrides) when the clinic is stopped.
CREATE OR REPLACE FUNCTION app.dock_enabled(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    WHEN app.clinic_is_stopped(p_clinic_id) THEN false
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

-- Keep the patient DB mirror consistent with app.clinic_is_stopped() and grace-period cutoffs.
CREATE OR REPLACE FUNCTION app.mirror_snapshot(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH stopped AS (
    SELECT app.clinic_is_stopped(p_clinic_id) AS yes
  ), ovr AS (
    SELECT o.dock_id, o.enabled, o.expires_at
      FROM public.clinic_dock_overrides o
     WHERE o.clinic_id = p_clinic_id
       AND (o.expires_at IS NULL OR o.expires_at > now())
  ), enabled AS (
    SELECT o.dock_id, o.expires_at FROM ovr o, stopped WHERE o.enabled AND NOT stopped.yes
    UNION ALL
    SELECT f.dock_id, f.ends_at
      FROM app.live_deal_features(p_clinic_id) f, stopped
     WHERE NOT stopped.yes
       AND NOT EXISTS (SELECT 1 FROM ovr o WHERE o.dock_id = f.dock_id)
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
        SELECT s.ends_at FROM public.clinic_subscriptions s
         WHERE s.clinic_id = p_clinic_id AND s.status IN ('past_due', 'cancelled')
           AND s.ends_at IS NOT NULL AND s.ends_at > now()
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

-- Latest subscription access fields for the caller's active membership (or admin).
-- Joined inside session.ts rightsQuery so session reads stay at the exact same query count.
CREATE FUNCTION app.clinic_access_row(p_clinic_id uuid)
RETURNS TABLE (
  status text,
  ends_at timestamptz,
  notice_sent_at timestamptz,
  notice_note text
)
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT s.status, s.ends_at, s.notice_sent_at, s.notice_note
    FROM public.clinic_subscriptions s
   WHERE s.clinic_id = p_clinic_id
     AND (
       EXISTS (
         SELECT 1 FROM public.clinic_memberships m
          WHERE m.clinic_id = p_clinic_id
            AND m.user_id = app.current_user_id()
            AND m.active
       )
       OR app.admin_level() IN ('super_admin', 'support')
     )
   ORDER BY s.created_at DESC, s.id DESC
   LIMIT 1
$$;

ALTER FUNCTION app.clinic_access_row(uuid) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.clinic_access_row(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clinic_access_row(uuid) TO clinic_app;
