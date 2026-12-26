-- T-155 · control 0035: add dedicated 'lab' (lab technician) staff role.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname, conrelid::regclass AS tbl
    FROM pg_constraint
    WHERE contype = 'c'
      AND conrelid IN ('public.clinic_memberships'::regclass, 'public.clinic_invites'::regclass)
      AND pg_get_constraintdef(oid) LIKE '%receptionist%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', c.tbl, c.conname);
  END LOOP;
END $$;

ALTER TABLE public.clinic_memberships
  ADD CONSTRAINT clinic_memberships_role_check
  CHECK (role IN ('owner', 'doctor', 'receptionist', 'nurse', 'lab'));

ALTER TABLE public.clinic_invites
  ADD CONSTRAINT clinic_invites_role_check
  CHECK (role IN ('owner', 'doctor', 'receptionist', 'nurse', 'lab'));
