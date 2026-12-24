-- T-088 · patient 0020: prescription records that stay correct.
-- 1. An approved prescription keeps who approved it (name, qualifications, council, registration
--    number) and the typed reason for every safety warning the doctor overrode. The existing
--    prescriptions_freeze_approved trigger makes both unchangeable once approved. Prescriptions
--    approved before this migration keep NULL in both columns.
-- 2. A PIN try is counted BEFORE the PIN is checked, so tries that arrive together can't all be
--    checked against the same old count.

CREATE FUNCTION app.rx_approver_is_valid(a jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_typeof(a) = 'object', false)
     AND coalesce(jsonb_typeof(a -> 'name') = 'string' AND btrim(a ->> 'name') <> '', false)
     AND coalesce(jsonb_typeof(a -> 'council') = 'string' AND btrim(a ->> 'council') <> '', false)
     AND coalesce(jsonb_typeof(a -> 'registration_number') = 'string'
                  AND btrim(a ->> 'registration_number') <> '', false)
     AND coalesce(jsonb_typeof(a -> 'qualifications') = 'array'
                  AND a -> 'qualifications' <> '[]'::jsonb, false)
$$;
REVOKE ALL ON FUNCTION app.rx_approver_is_valid(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rx_approver_is_valid(jsonb) TO clinic_app;

ALTER TABLE public.prescriptions
  ADD COLUMN approver jsonb,
  ADD COLUMN safety_overrides jsonb,
  ADD CONSTRAINT prescriptions_approver_valid
    CHECK (approver IS NULL OR (status = 'approved' AND app.rx_approver_is_valid(approver))),
  ADD CONSTRAINT prescriptions_safety_overrides_valid
    CHECK (safety_overrides IS NULL
           OR (status = 'approved' AND jsonb_typeof(safety_overrides) = 'array'));

-- Takes one PIN try for a token. The row lock makes simultaneous tries queue up, and each one is
-- counted as wrong straight away; a correct PIN then resets the count through
-- app.record_rx_share_attempt(hash, true). allowed = false means locked: don't check the PIN.
CREATE FUNCTION app.begin_rx_share_attempt(
  p_token_hash    text,
  p_max_attempts  integer DEFAULT 5,
  p_lock_minutes  integer DEFAULT 15
)
RETURNS TABLE (
  allowed          boolean,
  failed_attempts  integer,
  locked_until     timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_failed integer;
  v_until timestamptz;
  v_next integer;
BEGIN
  SELECT t.failed_attempts, t.locked_until INTO v_failed, v_until
    FROM public.rx_share_tokens t
   WHERE t.token_hash = p_token_hash
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- clock_timestamp(): now() is when the transaction began, which may be before a wait for the lock.
  IF v_until > clock_timestamp() THEN
    RETURN QUERY SELECT false, v_failed, v_until;
    RETURN;
  END IF;

  v_next := CASE WHEN v_until IS NULL THEN v_failed + 1 ELSE 1 END;
  v_until := CASE WHEN v_next >= GREATEST(1, COALESCE(p_max_attempts, 5))
                  THEN clock_timestamp()
                       + make_interval(mins => GREATEST(1, COALESCE(p_lock_minutes, 15)))
             END;
  UPDATE public.rx_share_tokens t
     SET failed_attempts = v_next, locked_until = v_until
   WHERE t.token_hash = p_token_hash;
  RETURN QUERY SELECT true, v_next, v_until;
END
$$;
ALTER FUNCTION app.begin_rx_share_attempt(text, integer, integer) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.begin_rx_share_attempt(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.begin_rx_share_attempt(text, integer, integer) TO clinic_app;
