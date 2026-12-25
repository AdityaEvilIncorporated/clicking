-- T-059 · control 0032: counts of what strangers and sign-ins ask for, so that a limit holds on one
-- server or on several, and after a restart.
--
-- Not clinic data: the key is the SHA-256 of a rule's name and an address, link or email hash, made
-- in the API. Neither the address nor the link reaches this table. Rows end with their time window.
-- In schema app, because only the function below may touch it. Unlogged: a crash forgets the counts,
-- which costs nothing, and counting stays cheap.

CREATE UNLOGGED TABLE app.rate_limits (
  key_hash   bytea PRIMARY KEY CHECK (octet_length(key_hash) = 32),
  tries      integer NOT NULL,
  resets_at  timestamptz NOT NULL
);
CREATE INDEX rate_limits_resets_at ON app.rate_limits (resets_at);

ALTER TABLE app.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.rate_limits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.rate_limits FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.rate_limits TO clinic_security;
CREATE POLICY security_all ON app.rate_limits FOR ALL TO clinic_security
  USING (true) WITH CHECK (true);

-- Counts one try. Returns 0 when it is allowed, else the seconds until the window ends.
CREATE FUNCTION app.take_rate_limit(p_key_hash bytea, p_window_seconds integer, p_max integer)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_tries integer;
  v_resets_at timestamptz;
BEGIN
  IF p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 1 AND 604800
     OR p_max IS NULL OR p_max < 1 THEN
    RAISE EXCEPTION 'rate limit: bad window or maximum' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Someone who is already over the limit costs one read, not a write.
  SELECT l.tries, l.resets_at INTO v_tries, v_resets_at
    FROM app.rate_limits l WHERE l.key_hash = p_key_hash;
  IF NOT FOUND OR v_tries < p_max OR v_resets_at <= v_now THEN
    -- One statement, so that simultaneous tries are counted one after the other.
    INSERT INTO app.rate_limits AS l (key_hash, tries, resets_at)
    VALUES (p_key_hash, 1, v_now + make_interval(secs => p_window_seconds))
    ON CONFLICT (key_hash) DO UPDATE
      SET tries = CASE WHEN l.resets_at <= v_now THEN 1 ELSE l.tries + 1 END,
          resets_at = CASE WHEN l.resets_at <= v_now THEN EXCLUDED.resets_at ELSE l.resets_at END
    RETURNING l.tries, l.resets_at INTO v_tries, v_resets_at;

    -- Each new window clears a few old ones, so the table can't grow for ever.
    IF v_tries = 1 THEN
      DELETE FROM app.rate_limits d WHERE d.key_hash IN (
        SELECT o.key_hash FROM app.rate_limits o
         WHERE o.resets_at < v_now
         ORDER BY o.resets_at LIMIT 20
         FOR UPDATE SKIP LOCKED);
    END IF;
    IF v_tries <= p_max THEN
      RETURN 0;
    END IF;
  END IF;
  RETURN greatest(1, ceil(extract(epoch FROM v_resets_at - v_now))::integer);
END
$$;

ALTER FUNCTION app.take_rate_limit(bytea, integer, integer) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.take_rate_limit(bytea, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.take_rate_limit(bytea, integer, integer) TO clinic_app;
