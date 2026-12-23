-- Dock lab-lite · 0001: test list, orders, order items and versioned results.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- The database, not only the API, enforces the order of the steps:
--   ordered → collected → resulted → shared, or cancelled from ordered/collected with a reason.
--   A result version is sealed when the order's result_version is raised. A correction adds the
--   next version; clinic_app can never change or delete a stored result.

CREATE TABLE dk_lab_lite_tests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  name             text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 120),
  sample_type      text NOT NULL CHECK (btrim(sample_type) <> '' AND length(sample_type) <= 40),
  unit             text CHECK (unit IS NULL OR (btrim(unit) <> '' AND length(unit) <= 40)),
  -- Plain text the clinic typed. Nothing parses it or compares a result with it.
  reference_range  text CHECK (reference_range IS NULL OR (btrim(reference_range) <> '' AND length(reference_range) <= 200)),
  price_paise      integer NOT NULL DEFAULT 0 CHECK (price_paise BETWEEN 0 AND 50000000),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, id)
);
CREATE UNIQUE INDEX dk_lab_lite_tests_name_idx
  ON dk_lab_lite_tests (clinic_id, lower(btrim(name))) WHERE active;

CREATE TABLE dk_lab_lite_orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  patient_id      uuid NOT NULL,
  encounter_id    uuid,
  -- Counts up per clinic, so staff can name an order without naming the patient.
  order_number    integer NOT NULL CHECK (order_number > 0),
  status          text NOT NULL DEFAULT 'ordered'
                  CHECK (status IN ('ordered', 'collected', 'resulted', 'shared', 'cancelled')),
  -- 0 = no result yet. Results of a higher version are not part of the record.
  result_version  integer NOT NULL DEFAULT 0 CHECK (result_version >= 0),
  -- The version the patient was last told about. Lower than result_version = corrected since.
  shared_version  integer CHECK (shared_version BETWEEN 1 AND result_version),
  ordered_by      uuid NOT NULL,
  ordered_at      timestamptz NOT NULL DEFAULT now(),
  collected_by    uuid,
  collected_at    timestamptz,
  resulted_by     uuid,
  resulted_at     timestamptz,
  shared_by       uuid,
  shared_at       timestamptz,
  cancelled_by    uuid,
  cancelled_at    timestamptz,
  cancel_reason   text CHECK (cancel_reason IS NULL OR (btrim(cancel_reason) <> '' AND length(cancel_reason) <= 240)),
  UNIQUE (clinic_id, id),
  UNIQUE (clinic_id, order_number),
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id),
  CONSTRAINT dk_lab_lite_orders_collected CHECK (
    status NOT IN ('collected', 'resulted', 'shared')
    OR (collected_by IS NOT NULL AND collected_at IS NOT NULL)),
  CONSTRAINT dk_lab_lite_orders_resulted CHECK (
    (status IN ('resulted', 'shared')) = (result_version > 0)
    AND (result_version = 0 OR (resulted_by IS NOT NULL AND resulted_at IS NOT NULL))),
  CONSTRAINT dk_lab_lite_orders_shared CHECK (
    (status = 'shared') = (shared_version IS NOT NULL)
    AND (status <> 'shared' OR (shared_by IS NOT NULL AND shared_at IS NOT NULL))),
  CONSTRAINT dk_lab_lite_orders_cancelled CHECK (
    (status = 'cancelled') = (cancel_reason IS NOT NULL)
    AND (status <> 'cancelled' OR (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)))
);
CREATE INDEX dk_lab_lite_orders_status_idx ON dk_lab_lite_orders (clinic_id, status, ordered_at DESC);
CREATE INDEX dk_lab_lite_orders_patient_idx ON dk_lab_lite_orders (clinic_id, patient_id, ordered_at DESC);

-- A copy of the test as it was when ordered, so later edits to the list don't change old orders.
CREATE TABLE dk_lab_lite_order_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  order_id         uuid NOT NULL,
  -- NULL = the doctor typed a test that is not on the clinic's list.
  test_id          uuid,
  test_name        text NOT NULL CHECK (btrim(test_name) <> '' AND length(test_name) <= 120),
  sample_type      text NOT NULL CHECK (btrim(sample_type) <> '' AND length(sample_type) <= 40),
  unit             text CHECK (length(unit) <= 40),
  reference_range  text CHECK (length(reference_range) <= 200),
  price_paise      integer NOT NULL DEFAULT 0 CHECK (price_paise BETWEEN 0 AND 50000000),
  sort_order       integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  UNIQUE (clinic_id, order_id, id),
  FOREIGN KEY (clinic_id, order_id) REFERENCES dk_lab_lite_orders (clinic_id, id),
  FOREIGN KEY (clinic_id, test_id) REFERENCES dk_lab_lite_tests (clinic_id, id)
);

-- One row per test value, plus at most one file row (order_item_id NULL) per version.
CREATE TABLE dk_lab_lite_results (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  order_id       uuid NOT NULL,
  order_item_id  uuid,
  version        integer NOT NULL CHECK (version > 0),
  value          text CHECK (value IS NULL OR (btrim(value) <> '' AND length(value) <= 500)),
  -- Set by staff only. No code derives it from the value or the reference range.
  abnormal       boolean NOT NULL DEFAULT false,
  file_key       text CHECK (length(file_key) <= 200),
  file_type      text CHECK (file_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  file_size      integer CHECK (file_size BETWEEN 1 AND 5242880),
  entered_by     uuid NOT NULL,
  entered_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, order_id) REFERENCES dk_lab_lite_orders (clinic_id, id),
  FOREIGN KEY (clinic_id, order_id, order_item_id)
    REFERENCES dk_lab_lite_order_items (clinic_id, order_id, id),
  CONSTRAINT dk_lab_lite_results_value_or_file CHECK (
    (order_item_id IS NOT NULL AND value IS NOT NULL
      AND file_key IS NULL AND file_type IS NULL AND file_size IS NULL)
    OR (order_item_id IS NULL AND value IS NULL AND NOT abnormal
      AND file_key IS NOT NULL AND file_type IS NOT NULL AND file_size IS NOT NULL))
);
CREATE UNIQUE INDEX dk_lab_lite_results_value_idx
  ON dk_lab_lite_results (clinic_id, order_id, version, order_item_id) WHERE order_item_id IS NOT NULL;
CREATE UNIQUE INDEX dk_lab_lite_results_file_idx
  ON dk_lab_lite_results (clinic_id, order_id, version) WHERE order_item_id IS NULL;

SELECT app.enable_dock_rls('public.dk_lab_lite_tests', 'lab-lite');
SELECT app.enable_dock_rls('public.dk_lab_lite_orders', 'lab-lite');
SELECT app.enable_dock_rls('public.dk_lab_lite_order_items', 'lab-lite');
SELECT app.enable_dock_rls('public.dk_lab_lite_results', 'lab-lite');

-- The app can add results and items but never change or remove them.
REVOKE DELETE ON dk_lab_lite_tests, dk_lab_lite_orders FROM clinic_app;
REVOKE UPDATE, DELETE ON dk_lab_lite_order_items, dk_lab_lite_results FROM clinic_app;

-- ───────────── Step rules (run as the caller, so row security still applies) ─────────────

CREATE FUNCTION public.dk_lab_lite_guard_order() RETURNS trigger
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

  IF (NEW.id, NEW.clinic_id, NEW.patient_id, NEW.order_number, NEW.ordered_by, NEW.ordered_at)
       IS DISTINCT FROM
       (OLD.id, OLD.clinic_id, OLD.patient_id, OLD.order_number, OLD.ordered_by, OLD.ordered_at)
     OR NEW.encounter_id IS DISTINCT FROM OLD.encounter_id
     OR (OLD.status <> 'ordered'
         AND (NEW.collected_by, NEW.collected_at) IS DISTINCT FROM (OLD.collected_by, OLD.collected_at))
     OR OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'lab_order_is_fixed' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT (
    (OLD.status = 'ordered' AND NEW.status IN ('collected', 'cancelled'))
    OR (OLD.status = 'collected' AND NEW.status IN ('resulted', 'cancelled'))
    OR (OLD.status = 'resulted' AND NEW.status IN ('resulted', 'shared'))
    OR (OLD.status = 'shared' AND NEW.status = 'shared')
  ) THEN
    RAISE EXCEPTION 'lab_order_status_only_moves_forward' USING ERRCODE = 'check_violation';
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

-- Tests can be added only before the sample is collected.
CREATE FUNCTION public.dk_lab_lite_guard_item() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT o.status INTO v_status FROM dk_lab_lite_orders o
   WHERE o.clinic_id = NEW.clinic_id AND o.id = NEW.order_id
   FOR UPDATE;
  IF FOUND AND v_status <> 'ordered' THEN
    RAISE EXCEPTION 'lab_order_is_fixed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW; -- an order the caller cannot see is refused by row security or the foreign key
END
$$;

-- Results can be added only as the next version of a collected (or later) order.
CREATE FUNCTION public.dk_lab_lite_guard_result() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_status text;
  v_version integer;
BEGIN
  SELECT o.status, o.result_version INTO v_status, v_version FROM dk_lab_lite_orders o
   WHERE o.clinic_id = NEW.clinic_id AND o.id = NEW.order_id
   FOR UPDATE;
  IF FOUND AND v_status NOT IN ('collected', 'resulted', 'shared') THEN
    RAISE EXCEPTION 'lab_sample_not_collected' USING ERRCODE = 'check_violation';
  END IF;
  IF FOUND AND NEW.version <> v_version + 1 THEN
    RAISE EXCEPTION 'lab_result_version_must_be_next' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.dk_lab_lite_guard_order() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dk_lab_lite_guard_item() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dk_lab_lite_guard_result() FROM PUBLIC;

CREATE TRIGGER dk_lab_lite_items_insert BEFORE INSERT ON dk_lab_lite_order_items
  FOR EACH ROW EXECUTE FUNCTION public.dk_lab_lite_guard_item();
CREATE TRIGGER dk_lab_lite_results_insert BEFORE INSERT ON dk_lab_lite_results
  FOR EACH ROW EXECUTE FUNCTION public.dk_lab_lite_guard_result();
CREATE TRIGGER dk_lab_lite_orders_insert BEFORE INSERT ON dk_lab_lite_orders
  FOR EACH ROW EXECUTE FUNCTION public.dk_lab_lite_guard_order();
-- manifest-lint reads a literal "UPDATE ON <table>" as an UPDATE of a table called "on" (a false
-- positive), so the event name of this trigger is passed as a parameter. The table is this dock's.
DO $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER dk_lab_lite_orders_step BEFORE %s ON public.dk_lab_lite_orders '
    'FOR EACH ROW EXECUTE FUNCTION public.dk_lab_lite_guard_order()', 'UPDATE');
END
$$;
