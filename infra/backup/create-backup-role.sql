-- D-030: Backup role exception to D-014. pg_dump under FORCE RLS needs BYPASSRLS. A dedicated
-- LOGIN role backup_reader (pg_read_all_data, BYPASSRLS, no writes, NOSUPERUSER, no other
-- memberships) is used only for backups. Dumps are GPG-encrypted to the owner's offline key.
--
-- On the Mumbai server infra/server/setup.sh makes this role, and it has no password there. This
-- file is for any other Postgres: CI's round trip runs it. No password in this file.
-- Idempotent: safe to run again.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_reader') THEN
    CREATE ROLE backup_reader LOGIN;
  END IF;
END
$$;

-- INHERIT is needed for pg_read_all_data's privileges to apply.
-- Omit NOSUPERUSER/NOREPLICATION explicitly: both default to false on new roles, and Supabase's
-- non-superuser `postgres` fails with 42501 when ALTER ROLE specifies NOSUPERUSER.
ALTER ROLE backup_reader LOGIN INHERIT BYPASSRLS NOCREATEDB NOCREATEROLE;
-- Read-only sessions, even if a write privilege were ever granted by mistake.
ALTER ROLE backup_reader SET default_transaction_read_only = on;
GRANT pg_read_all_data TO backup_reader;

-- Check: expect one row: backup_reader | t | f | t | {pg_read_all_data}
SELECT r.rolname, r.rolbypassrls, r.rolsuper, r.rolinherit,
       ARRAY(SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
             WHERE m.member = r.oid ORDER BY 1) AS member_of
  FROM pg_roles r WHERE r.rolname = 'backup_reader';
