-- Dock lab-lite · 0003: in-clinic vs outside lab fulfillment and doctor paper-review state.
-- In-clinic orders keep the exact step order:
--   ordered → collected → resulted → shared (or cancelled before resulted).
-- Outside orders skip sample collection:
--   ordered → reviewed (paper seen by doctor) → resulted (optional report attached)
--   ordered → resulted (report attached directly) → shared
--   ordered → cancelled

ALTER TABLE dk_lab_lite_orders
  ADD COLUMN fulfillment text NOT NULL DEFAULT 'in_clinic'
    CHECK (fulfillment IN ('in_clinic', 'outside')),
  ADD COLUMN reviewed_by uuid,
  ADD COLUMN reviewed_at timestamptz;

ALTER TABLE dk_lab_lite_orders
  DROP CONSTRAINT dk_lab_lite_orders_status_check,
  ADD CONSTRAINT dk_lab_lite_orders_status_check
    CHECK (status IN ('ordered', 'collected', 'resulted', 'shared', 'reviewed', 'cancelled'));

ALTER TABLE dk_lab_lite_orders
  DROP CONSTRAINT dk_lab_lite_orders_collected,
  ADD CONSTRAINT dk_lab_lite_orders_collected CHECK (
    status NOT IN ('collected', 'resulted', 'shared')
    OR fulfillment = 'outside'
    OR (collected_by IS NOT NULL AND collected_at IS NOT NULL));

ALTER TABLE dk_lab_lite_orders
  ADD CONSTRAINT dk_lab_lite_orders_reviewed CHECK (
    (status <> 'reviewed' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
    AND (reviewed_by IS NULL) = (reviewed_at IS NULL)
    AND (reviewed_by IS NULL OR fulfillment = 'outside'));

CREATE OR REPLACE FUNCTION public.dk_lab_lite_guard_order() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ordered' THEN
      RAISE EXCEPTION 'lab_order_must_start_ordered' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.clinic_id, NEW.patient_id, NEW.order_number, NEW.ordered_by, NEW.ordered_at, NEW.fulfillment)
       IS DISTINCT FROM
       (OLD.id, OLD.clinic_id, OLD.patient_id, OLD.order_number, OLD.ordered_by, OLD.ordered_at, OLD.fulfillment)
     OR NEW.encounter_id IS DISTINCT FROM OLD.encounter_id
     OR (OLD.status <> 'ordered'
         AND (NEW.collected_by, NEW.collected_at) IS DISTINCT FROM (OLD.collected_by, OLD.collected_at))
     OR (OLD.reviewed_by IS NOT NULL
         AND (NEW.reviewed_by, NEW.reviewed_at) IS DISTINCT FROM (OLD.reviewed_by, OLD.reviewed_at))
     OR OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'lab_order_is_fixed' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.fulfillment = 'in_clinic' THEN
    IF NOT (
      (OLD.status = 'ordered' AND NEW.status IN ('collected', 'cancelled'))
      OR (OLD.status = 'collected' AND NEW.status IN ('resulted', 'cancelled'))
      OR (OLD.status = 'resulted' AND NEW.status IN ('resulted', 'shared'))
      OR (OLD.status = 'shared' AND NEW.status = 'shared')
    ) THEN
      RAISE EXCEPTION 'lab_order_status_only_moves_forward' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF NOT (
      (OLD.status = 'ordered' AND NEW.status IN ('resulted', 'reviewed', 'cancelled'))
      OR (OLD.status = 'reviewed' AND NEW.status = 'resulted')
      OR (OLD.status = 'resulted' AND NEW.status IN ('resulted', 'shared'))
      OR (OLD.status = 'shared' AND NEW.status = 'shared')
    ) THEN
      RAISE EXCEPTION 'lab_order_status_only_moves_forward' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.result_version <> OLD.result_version THEN
    IF NEW.result_version <> OLD.result_version + 1 OR NEW.shared_version IS DISTINCT FROM OLD.shared_version THEN
      RAISE EXCEPTION 'lab_result_version_must_be_next' USING ERRCODE = 'check_violation';
    END IF;
    -- A version is complete when it has a report file, or a value for every test.
    IF NOT EXISTS (
      SELECT 1 FROM dk_lab_lite_results r
       WHERE r.clinic_id = NEW.clinic_id AND r.order_id = NEW.id
         AND r.version = NEW.result_version AND r.order_item_id IS NULL
    ) AND (
      NOT EXISTS (
        SELECT 1 FROM dk_lab_lite_results r
         WHERE r.clinic_id = NEW.clinic_id AND r.order_id = NEW.id AND r.version = NEW.result_version)
      OR EXISTS (
        SELECT 1 FROM dk_lab_lite_order_items i
         WHERE i.clinic_id = NEW.clinic_id AND i.order_id = NEW.id
           AND NOT EXISTS (
             SELECT 1 FROM dk_lab_lite_results r
              WHERE r.clinic_id = i.clinic_id AND r.order_id = i.order_id
                AND r.order_item_id = i.id AND r.version = NEW.result_version))
    ) THEN
      RAISE EXCEPTION 'lab_result_incomplete' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (NEW.resulted_by, NEW.resulted_at) IS DISTINCT FROM (OLD.resulted_by, OLD.resulted_at) THEN
    RAISE EXCEPTION 'lab_order_is_fixed' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.shared_version IS NOT NULL AND NEW.shared_version < coalesce(OLD.shared_version, 0) THEN
    RAISE EXCEPTION 'lab_order_status_only_moves_forward' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.dk_lab_lite_guard_result() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_status text;
  v_version integer;
  v_fulfillment text;
BEGIN
  SELECT o.status, o.result_version, o.fulfillment
    INTO v_status, v_version, v_fulfillment
    FROM dk_lab_lite_orders o
   WHERE o.clinic_id = NEW.clinic_id AND o.id = NEW.order_id
   FOR UPDATE;
  IF FOUND AND NOT (
    v_status IN ('collected', 'resulted', 'shared')
    OR (v_fulfillment = 'outside' AND v_status IN ('ordered', 'reviewed'))
  ) THEN
    RAISE EXCEPTION 'lab_sample_not_collected' USING ERRCODE = 'check_violation';
  END IF;
  IF FOUND AND NEW.version <> v_version + 1 THEN
    RAISE EXCEPTION 'lab_result_version_must_be_next' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
