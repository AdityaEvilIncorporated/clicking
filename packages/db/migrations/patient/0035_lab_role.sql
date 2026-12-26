-- T-155 · patient 0035: allow 'lab' role in clinic_members_cache mirror.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE contype = 'c'
      AND conrelid = 'public.clinic_members_cache'::regclass
      AND pg_get_constraintdef(oid) LIKE '%receptionist%'
  LOOP
    EXECUTE format('ALTER TABLE public.clinic_members_cache DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.clinic_members_cache
  ADD CONSTRAINT clinic_members_cache_role_check
  CHECK (role IN ('owner', 'doctor', 'receptionist', 'nurse', 'lab'));
