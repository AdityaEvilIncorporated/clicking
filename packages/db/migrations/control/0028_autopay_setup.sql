-- T-132 · control 0028: autopay is set up from a list, and terms can wait for real money. Zero PHI.
--
-- Terms made for real money are kept from the clinic until a Super Admin has turned real money on
-- for the keys saved now. Terms of any kind are kept back once their first charge date no longer
-- leaves two days for the notice: the admin then chooses a new date. No existing row changes.

-- What a Super Admin did at the payment company, which Soma cannot check itself. Test and real
-- accounts are set up separately, so each line remembers which of the two it was done for.
ALTER TABLE autopay_live
  ADD COLUMN webhook_set_for  text CHECK (webhook_set_for IN ('test', 'live')),
  ADD COLUMN upi_on_for       text CHECK (upi_on_for IN ('test', 'live')),
  ADD COLUMN upi_high_on_for  text CHECK (upi_high_on_for IN ('test', 'live')),
  ADD COLUMN tried_at         timestamptz,
  -- What the payment company last said about the keys, and which saved version that was.
  ADD COLUMN keys_state       text CHECK (keys_state IN ('ok', 'refused', 'unreachable')),
  ADD COLUMN keys_version     integer,
  ADD COLUMN keys_checked_at  timestamptz;
GRANT UPDATE (webhook_set_for, upi_on_for, upi_high_on_for, tried_at) ON autopay_live TO clinic_app;

-- Written by the hourly job and the Payments page. An answer about older keys is dropped.
CREATE FUNCTION app.autopay_save_keys_state(p_version integer, p_state text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.autopay_live
     SET keys_state = p_state, keys_version = p_version, keys_checked_at = now()
   WHERE id = 1
     AND EXISTS (SELECT 1 FROM public.provider_configs p
                  WHERE p.kind = 'payments' AND p.enabled AND p.version = p_version)
$$;

-- Real money is on: a Super Admin said yes to exactly the live keys that are saved now.
CREATE FUNCTION app.autopay_real_money_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.autopay_live l JOIN public.provider_configs p ON p.version = l.config_version
     WHERE l.id = 1 AND p.kind = 'payments' AND p.enabled AND p.settings ->> 'environment' = 'live')
$$;

-- May the clinic see and approve these terms now?
CREATE FUNCTION app.autopay_is_offered(p_status text, p_live boolean, p_first_charge_on date) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT p_status NOT IN ('awaiting_approval', 'approving')
      OR ((NOT p_live OR app.autopay_real_money_on())
          AND (p_status = 'approving'
               OR p_first_charge_on >= (now() AT TIME ZONE 'Asia/Kolkata')::date + 2))
$$;

REVOKE ALL ON FUNCTION app.autopay_save_keys_state(integer, text), app.autopay_real_money_on(),
  app.autopay_is_offered(text, boolean, date) FROM PUBLIC;
ALTER FUNCTION app.autopay_save_keys_state(integer, text) OWNER TO clinic_security;
ALTER FUNCTION app.autopay_real_money_on() OWNER TO clinic_security;
ALTER FUNCTION app.autopay_is_offered(text, boolean, date) OWNER TO clinic_security;
GRANT EXECUTE ON FUNCTION app.autopay_save_keys_state(integer, text), app.autopay_real_money_on(),
  app.autopay_is_offered(text, boolean, date) TO clinic_app;

DROP POLICY app_read ON clinic_autopays;
CREATE POLICY app_read ON clinic_autopays FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner'
     AND app.autopay_is_offered(status, live, first_charge_on))
  OR (SELECT app.is_super_admin()));

-- Same function as control 0018, with one more reason to say no.
CREATE OR REPLACE FUNCTION app.autopay_start_approval(p_autopay_id uuid, p_ref text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a public.clinic_autopays;
BEGIN
  IF app.current_clinic_role() IS DISTINCT FROM 'owner' THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.clinic_autopays x
   WHERE x.id = p_autopay_id AND x.clinic_id = app.current_clinic_id() FOR UPDATE;
  IF NOT FOUND OR a.status NOT IN ('awaiting_approval', 'approving')
     OR NOT app.autopay_is_offered(a.status, a.live, a.first_charge_on) THEN RETURN NULL; END IF;
  IF a.status = 'approving' THEN RETURN a.mandate_ref; END IF;
  UPDATE public.clinic_autopays
     SET status = 'approving', mandate_ref = p_ref, approved_by = app.current_user_id() WHERE id = a.id;
  RETURN p_ref;
END
$$;
