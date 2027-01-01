#!/usr/bin/env bash
# Makes the first real Super Admin of the admin site. The OWNER runs it on their own computer:
#
#   infra/server/first-admin.sh
#
# It asks for an email address and gives that address the Super Admin level. Nobody is signed in by
# it: the person still needs the code sent to that address, then sets up an authenticator app.
# It stops once a real Super Admin has signed in. From then on, invite people in the admin (Team).
# Nobody can remove this Super Admin later, not even another Super Admin (control 0047).
# If the address had a typing mistake, run it again: the wrong one loses its access.
# The made-up Super Admin of the test data loses its access too. Recorded in the admin's History.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
export LC_ALL=C # so that a-z means only those letters
project="${SOMA_PROJECT:-soma-518619}" zone="${SOMA_ZONE:-asia-south1-a}" vm="${SOMA_VM:-soma-db}"
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
[ $# = 0 ] || die 'this takes no options'

echo 'Email address of the first Super Admin:'
IFS= read -r email < /dev/tty
email=$(printf '%s' "$email" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
# Strict on purpose: nothing that passes here has a meaning in SQL or in a shell.
[ "${#email}" -le 200 ] && [[ "$email" =~ ^[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$ ]] ||
  die 'that is not an email address'
[[ ! "$email" =~ (\.|@)(test|example|invalid|example\.(com|net|org))$ ]] || die 'that address is only for tests'
printf 'Make %s a Super Admin, who can change everything in the admin? Type yes: ' "$email"
IFS= read -r answer < /dev/tty
[ "$answer" = yes ] || die 'nothing was changed'

# One transaction. The lock is the one every change of admin people takes (control 0014).
gcloud --project "$project" --quiet compute ssh "$vm" --zone "$zone" --tunnel-through-iap \
  --command='cd / && sudo runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -v VERBOSITY=terse -qtA -d soma_control' << SQL ||
BEGIN;
SELECT set_config('first_admin.email', '$email', true) \g /dev/null
DO \$\$
DECLARE
  v_email text := current_setting('first_admin.email');
  v_test text := '(\.|@)(test|example|invalid|example\.(com|net|org))\$';
  v_user uuid;
  v_old uuid[];
BEGIN
  PERFORM app.lock_admin_people();
  IF EXISTS (SELECT 1 FROM users WHERE is_super_admin AND email_verified AND email !~ v_test) THEN
    RAISE EXCEPTION 'there is a Super Admin already. Invite people in the admin, under Team';
  END IF;
  SELECT array_agg(id) INTO v_old FROM users WHERE is_super_admin AND email <> v_email;

  INSERT INTO users (email, full_name, is_super_admin)
  VALUES (v_email, split_part(v_email, '@', 1), true)
  ON CONFLICT (email) DO UPDATE SET is_super_admin = true, updated_at = now()
  RETURNING id INTO v_user;
  DELETE FROM admin_staff WHERE user_id = v_user;
  -- From now on nobody can remove this person (control 0047). Before v_old loses the level below.
  INSERT INTO first_super_admin (user_id) VALUES (v_user)
  ON CONFLICT (only_one) DO UPDATE SET user_id = EXCLUDED.user_id;
  -- Whatever was open under this address before starts again with a new code.
  DELETE FROM sessions WHERE user_id = v_user;

  UPDATE users SET is_super_admin = false, updated_at = now() WHERE id = ANY (v_old);
  DELETE FROM sessions WHERE user_id = ANY (v_old);
  UPDATE admin_invites SET status = 'revoked'
   WHERE status = 'pending' AND (invited_by = ANY (v_old) OR email = v_email);

  INSERT INTO platform_audit_events (actor_user_id, action, target, metadata)
  VALUES (v_user, 'admin.first_super_admin', 'admin:' || v_user, jsonb_build_object(
    'before', NULL, 'after', jsonb_build_object('level', 'super_admin'),
    'removed', coalesce(cardinality(v_old), 0)));
END
\$\$;
COMMIT;
SQL
  die 'nothing was changed. The reason is above'

cat << EOF
Done. $email is the Super Admin.
Next: open the admin site, enter this address, type the code from the email, then set up an
authenticator app. Then invite a second Super Admin under Team, in case a phone is lost.
EOF
