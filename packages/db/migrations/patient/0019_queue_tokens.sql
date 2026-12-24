-- T-110 · patient 0019: one rule for queue tokens, for every path that puts someone in the queue.
-- Per clinic, per day in India time, under one lock. The front desk, appointments, QR check-in and
-- the patients directory each had their own copy of this rule, and two of them held no lock, so two
-- people could get the same token.

-- The database numbers every visit the API creates, whatever number the caller sent, so no path can
-- skip the rule. Runs as the caller: RLS already limits it to the caller's own clinic. The lock is
-- held until commit, and the queries after it see what the previous holder committed.
CREATE FUNCTION app.assign_queue_token() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_day date := (NEW.created_at AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('clinic-os/queue-token/' || NEW.clinic_id::text, 0)
  );

  SELECT coalesce(max(e.token_number), 0) + 1
    INTO NEW.token_number
    FROM public.encounters e
   WHERE e.clinic_id = NEW.clinic_id
     AND e.created_at >= v_day::timestamp AT TIME ZONE 'Asia/Kolkata'
     AND e.created_at < (v_day + 1)::timestamp AT TIME ZONE 'Asia/Kolkata';

  -- The place in the queue follows the same order, so it is taken under the same lock.
  IF NEW.status = 'waiting' THEN
    SELECT coalesce(max(e.queue_position), -1) + 1
      INTO NEW.queue_position
      FROM public.encounters e
     WHERE e.clinic_id = NEW.clinic_id
       AND e.status = 'waiting';
  END IF;

  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.assign_queue_token() FROM PUBLIC;

-- Only the API role. The owner role (seeds, restores, imports) keeps the numbers it writes.
CREATE TRIGGER encounters_assign_queue_token
  BEFORE INSERT ON public.encounters
  FOR EACH ROW
  WHEN (current_user = 'clinic_app')
  EXECUTE FUNCTION app.assign_queue_token();

-- Today's QR check-ins that reception has not handled yet, or NULL when the clinic does not have
-- that dock. The front desk dock reads this, so it never touches another dock's table. Runs as the
-- caller, under the table's own RLS. The table comes from a dock migration, which runs after this.
CREATE FUNCTION app.qr_checkins_waiting(p_clinic_id uuid) RETURNS integer
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.has_dock(p_clinic_id, 'qr-checkin')
     OR to_regclass('public.dk_qr_checkin_submissions') IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT count(*)::integer
      FROM public.dk_qr_checkin_submissions s
     WHERE s.clinic_id = p_clinic_id
       AND s.status = 'unverified'
       AND (s.checked_in_at AT TIME ZONE 'Asia/Kolkata')::date
           = (now() AT TIME ZONE 'Asia/Kolkata')::date
  );
END
$$;
REVOKE ALL ON FUNCTION app.qr_checkins_waiting(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.qr_checkins_waiting(uuid) TO clinic_app;
