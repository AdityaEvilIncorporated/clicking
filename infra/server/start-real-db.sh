#!/usr/bin/env bash
# The server's part of the change from made-up to real data (T-139). start-real.sh on the owner's
# computer runs these in order, with migrate.sh in between:
#   soma-start-real prepare --web <address> --admin <address> --public <address> [--made-up <clinic>]...
#       shows what is here, backs it up, asks for a typed sentence, then replaces both databases with
#       empty ones and all keys and test settings with new ones. The API stays off.
#   soma-start-real finish
#       checks that nothing made-up is there, marks the data as real and starts the API.
#   soma-start-real close-passwords     takes away what other servers could sign in to the database with
# Stopped halfway, both can be run again. Databases are deleted only between the typed sentence and
# "finish", only while they say themselves that they hold made-up data, and never on a guess: when
# Postgres gives no clear answer, this stops. "finish" leaves a mark of its own on the server. With
# it nothing is deleted here again, whatever the database says about its data (T-141).
set -euo pipefail
{ set +x; } 2>/dev/null
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "$(id -u)" = 0 ] || die 'run this with sudo'
exec 8> /run/soma-start-real.lock
flock -n 8 || die 'this is running already'
exec 7> /run/soma-api-release.lock
flock -n 7 || die 'an update of the API is running'
umask 077
begun="$SOMA_ETC/real-start"      # after the typed sentence: the made-up databases may be deleted
finishing="$SOMA_ETC/real-finish" # it takes the place of the first one before the data becomes real.
#                                   From then on nothing may be deleted, only the end is missing
file="$SOMA_ETC/api-settings.json"
SENTENCE='The clinic agreement and patient consent are in use. Start with real data.'
tab=$'\t'

number() { # number <database> <table>: rows, 0 without the table
  if has_table "$1" "public.$2"; then sql "$1" <<< "SELECT count(*) FROM public.$2"; else echo 0; fi
}
stop_api() { systemctl disable -q --now soma-api-watch.timer soma-api.socket soma-api.service && systemctl stop soma-api-trial soma-pool; }
close_passwords() { sql <<< 'ALTER ROLE clinic_app PASSWORD NULL; ALTER ROLE clinic_auth PASSWORD NULL; ALTER ROLE clinic_storage_sweeper PASSWORD NULL;'; }
# Every clinic: "slug, tab, is it known as made-up (t/f), tab, name".
clinics() { ! has_table "$CONTROL_DB" public.clinics || sql "$CONTROL_DB" <<< "SELECT slug || chr(9) || CASE WHEN $MADE_UP_CLINIC THEN 't' ELSE 'f' END || chr(9) || regexp_replace(name, '[[:cntrl:]]', ' ', 'g') FROM clinics ORDER BY slug"; }
not_real_yet() {
  if holds_real_data; then die 'this server already holds real data. This is done once and never again. Nothing was changed'; fi
  [ -e "$SOMA_ETC/with-api" ] || die 'the API is not set up here. Run start.sh --with-api first'
  [ -e "$API_DIR/current" ] || die 'there is no version of the API here. Run deploy-api.sh first'
}
may_delete() {
  if [ ! -e "$begun" ] || [ -e "$finishing" ]; then die 'nothing may be deleted here any more'; fi
  if holds_real_data; then die 'this server holds real data. Nothing was deleted'; fi
}
new_databases() {
  local db
  for db in "$CONTROL_DB" "$PATIENT_DB"; do
    may_delete # asked again each time, just before it
    sql <<< "SET client_min_messages = warning; DROP DATABASE IF EXISTS $db WITH (FORCE);"
    make_database "$db"
    grant_connect "$db" "$db" | sql
  done
  close_passwords
  rm -f "$SOMA_ETC/hyperdrive-ids"
}
# New keys are made here and shown nowhere. Kept: the accounts for email and for Google.
new_settings() {
  jq --rawfile a <(openssl rand -base64 32) --rawfile b <(openssl rand -hex 32) --rawfile c <(openssl rand -hex 32) \
    --arg web "$web" --arg admin "$admin" --arg public "$public" '
      with_entries(select(.key | test("^(BREVO_[A-Z_]+|GCP_[A-Z_]+|GOOGLE_SCRIBE_[A-Z_]+|GCS_BUCKET|VERTEX_MODEL_ID)$"))) + {
        CLINIC_DB_ENCRYPTION_KEY: ($a | rtrimstr("\n")), BETTER_AUTH_SECRET: ($b | rtrimstr("\n")), API_PROXY_KEY: ($c | rtrimstr("\n")),
        APP_ENV: "production", AI_MODE: "vertex_mumbai",
        BETTER_AUTH_URL: $web, WEB_ORIGIN: "\($web),\($admin)", PUBLIC_ORIGIN: $public }' "$file" > "$file.new"
  chmod 600 "$file.new"
  mv "$file.new" "$file"
}

prepare() {
  local web='' admin='' public='' made_up=' ' unknown=0 slug known name backup_start list again
  while [ $# -gt 0 ]; do
    case "$1" in
      --web) web="${2:-}" ;;
      --admin) admin="${2:-}" ;;
      --public) public="${2:-}" ;;
      --made-up) made_up="$made_up${2:-} " ;;
      *) die "unknown option: $1" ;;
    esac
    shift 2 || die "$1 needs a value"
  done
  if [ -e "$finishing" ]; then
    say 'Only the end was missing. Nothing is deleted any more. Going on.'
    return
  fi
  not_real_yet
  for site in "$web" "$admin" "$public"; do live_origin "$site" || die "not a live site's address: ${site:-(none)}"; done
  if [ "$web" = "$admin" ] || [ "$web" = "$public" ] || [ "$admin" = "$public" ]; then die 'the three sites need three addresses'; fi
  if [ -z "$(setting BREVO_API_KEY)" ] || [ -z "$(setting BREVO_FROM_EMAIL)" ]; then
    die 'sign-in codes could not be emailed. Set BREVO_API_KEY and BREVO_FROM_EMAIL first: sudo soma-api-settings NAME'
  fi
  if [ -e "$begun" ]; then
    # Once the databases were emptied, whatever is in them came in afterwards and nobody agreed to lose it.
    if grep -q emptied "$begun"; then
      for short in "$CONTROL_DB clinics" "$PATIENT_DB patients"; do
        again=$(number "${short% *}" "${short#* }") || die 'the databases could not be read. Nothing was changed'
        [ "$again" = 0 ] || die "$again ${short#* } came in after the made-up data was deleted. Nothing was changed. Ask for help before you go on"
      done
    fi
    say 'This was started before and stopped halfway. The made-up data was backed up then. Going on.'
  else
    [ -t 0 ] || die 'this asks a question, so it needs a screen. Use infra/server/start-real.sh'
    say 'What is on this server now:'
for short in "$CONTROL_DB clinics" "$CONTROL_DB users" "$PATIENT_DB patients" "$PATIENT_DB prescriptions" "$PATIENT_DB drugs_master"; do
      again=$(number "${short% *}" "${short#* }") || die 'the databases could not be read. Nothing was changed'
      say "  ${short#* }: $again"
    done
    list=$(clinics) || die 'the clinics could not be read. Nothing was changed'
    while IFS="$tab" read -r slug known name; do
      [ -n "$slug" ] || continue
      if [ "$known" = t ]; then
        say "  made-up clinic: $name ($slug)"
      elif [[ "$made_up" == *" $slug "* ]]; then
        say "  made-up, as you say: $name ($slug)"
      else
        say "  NOT known as made-up: $name ($slug)"
        unknown=$((unknown + 1))
      fi
    done <<< "$list"
    [ "$unknown" = 0 ] || die "$unknown of these could be a real clinic, and this deletes everything here. Nothing was changed.
Do not go on before somebody has looked at each clinic that is not known as made-up. How to name a test clinic is written at the top of infra/server/start-real.sh"
    # A clinic that only the patient database knows: its data could be anyone's.
    if has_table "$PATIENT_DB" public.clinic_mirror; then
      known=$(sql "$CONTROL_DB" <<< 'SELECT id FROM clinics' | sort) || die 'the clinics could not be read. Nothing was changed'
      again=$(sql "$PATIENT_DB" <<< 'SELECT clinic_id FROM clinic_mirror UNION SELECT clinic_id FROM patients' | sort) || die 'the patients could not be read. Nothing was changed'
      again=$(comm -23 <(printf '%s\n' "$again") <(printf '%s\n' "$known") | grep -c . || true)
      [ "$again" = 0 ] || die "$again clinics have patient data here but are not in the list of clinics. Nothing was changed. Ask for help before you go on"
    fi

    [ -s "$SOMA_ETC/backup-public-key.asc" ] || die 'there is no backup key. Run start.sh again with --backup-key'
    say 'Making a backup of it, encrypted, and checking it. This takes a minute.'
    backup_start=$(date +%s)
    systemctl start soma-backup || die 'the backup did not work. Nothing was changed. See: sudo journalctl -u soma-backup -n 30 --no-pager'
    for short in control patient; do
      [ "$(stat -c %Y "/var/lib/soma-backup/last-$short" 2>/dev/null || echo 0)" -ge "$backup_start" ] || die "the $short database was not backed up. Nothing was changed"
    done
    say 'ok: the backup is stored and can be read'

    printf '\nNow everything listed above is deleted from this server, and it gets new keys.\nReal patients may come in after this. To go on, type this sentence exactly:\n\n  %s\n\n> ' "$SENTENCE"
    IFS= read -r again || again=''
    [ "$again" = "$SENTENCE" ] || die 'that is not the sentence. Nothing was changed'
    stop_api
    again=$(clinics) || again='?'
    [ "$again" = "$list" ] || { start_api; die 'the clinics changed in the meantime. The API is on again and nothing was deleted. Look again'; }
    date -u '+%F %T UTC' > "$begun"
  fi
  stop_api
  say 'Making empty databases'
  new_databases
  echo emptied >> "$begun"
  list=$(jq -r 'keys[] | select(test("^(BREVO_|GCP_|GOOGLE_SCRIBE_)|^(GCS_BUCKET|VERTEX_MODEL_ID|CLINIC_DB_ENCRYPTION_KEY|BETTER_AUTH_SECRET|BETTER_AUTH_URL|API_PROXY_KEY|APP_ENV|AI_MODE|WEB_ORIGIN|PUBLIC_ORIGIN)$") | not)' "$file" | tr '\n' ' ')
  new_settings
  [ -z "$list" ] || say "Test settings removed: $list"
  say 'ok: empty databases, new keys, live settings. The API is off until the end.'
}

start_api() {
  systemctl start soma-pool
  systemctl enable -q --now soma-api.socket soma-api.service soma-api-watch.timer
}

finish() {
  local left plane old
  [ -e "$finishing" ] || not_real_yet
  [ -e "$finishing" ] || [ -e "$begun" ] || die 'run "prepare" first (infra/server/start-real.sh does)'
  for plane in control patient; do
    if ! has_table "soma_$plane" public.schema_migrations || [ -n "$(missing_tables "$API_DIR/current/release.json" "$plane")" ]; then
      die "the $plane database lacks tables. Run infra/server/start-real.sh again"
    fi
  done
  setting CLINIC_DB_ENCRYPTION_KEY | key_fits "$PATIENT_DB" || die 'the tables were made with another key. Run infra/server/start-real.sh again'
  if ! holds_real_data; then
    left=$(sql "$CONTROL_DB" <<< "SELECT concat_ws(' ', (SELECT count(*) FROM clinics), (SELECT count(*) FROM users))")
    left="$left $(sql "$PATIENT_DB" <<< "SELECT concat_ws(' ', (SELECT count(*) FROM clinic_mirror), (SELECT count(*) FROM patients), (SELECT count(*) FROM drugs_master))")"
    [ "$left" = '0 0 0 0 0' ] || die "the databases are not empty ($left). Nothing was marked as real"
    if [ ! -e "$finishing" ]; then mv "$begun" "$finishing"; fi
    # The same change and the same line in the admin's History as apps/api/src/admin/data-mode.ts.
    sql "$CONTROL_DB" << 'EOF'
BEGIN;
UPDATE system_settings SET data_mode = 'real', real_mode_confirmed_at = now(), version = version + 1, updated_at = now() WHERE id = 1;
INSERT INTO platform_audit_events (action, target, metadata)
VALUES ('system.data_mode_changed', 'system:data_mode', '{"before": {"data_mode": "synthetic"}, "after": {"data_mode": "real"}, "by": "start-real.sh"}');
COMMIT;
EOF
  fi
  holds_real_data || die 'the data could not be marked as real'
  date -u '+%F %T UTC' > "$REAL_MARK"
  # Only this released version is left to go back to: older ones were for made-up data.
  rm -f "$API_DIR/previous"
  for old in "$API_DIR/releases"/*; do
    if [ "$(basename "$old")" != "$(basename "$(readlink "$API_DIR/current")")" ]; then rm -rf "$old"; fi
  done
  start_api
  for _ in $(seq 60); do
    if [ "$(curl -sS --max-time 12 "http://127.0.0.1:$API_PORT/health" 2>/dev/null)" = '{"ok":true}' ]; then
      rm -f "$finishing"
      say 'ok: the API runs with real data'
      say 'Making the first backup'
      systemctl start soma-backup || say 'WARNING: the first backup did not work. See: sudo journalctl -u soma-backup -n 30 --no-pager'
      return
    fi
    sleep 1
  done
  die 'the API does not answer. See: sudo journalctl -u soma-api -n 30 --no-pager. Then run infra/server/start-real.sh again'
}

case "${1:-}" in
  prepare) shift; prepare "$@" ;;
  finish) finish ;;
  close-passwords) close_passwords ;;
  *) die 'usage: soma-start-real prepare|finish|close-passwords' ;;
esac
