#!/usr/bin/env bash
# Runs all of Soma on this computer with made-up people, to try things out (T-180). Nothing here
# touches the live site. The first use: Razorpay with test keys, because the live site refuses them.
#
#   infra/local/try-soma.sh          starts it; Ctrl+C stops it. What you entered is kept.
#   infra/local/try-soma.sh --wipe   deletes everything that was entered, keys included
#
# Needs Docker (running), Node (.nvmrc) and `pnpm install`. Only this computer can open the pages.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
cd "$(dirname "$0")/../.."
# Its own databases: those of development work on this computer may be on another version.
stack='docker compose -p soma-try -f docker-compose.dev.yml'
die() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  exit 1
}
docker info > /dev/null 2>&1 || die 'Docker is not running. Open Docker Desktop and run this again'
if [ "${1:-}" = --wipe ]; then
  $stack down -v
  echo 'Everything on this computer is deleted.'
  exit 0
fi
[ $# = 0 ] || die 'the only option is --wipe'
[ -d node_modules ] || die 'run this first: pnpm install --frozen-lockfile'
for port in 5173 5174 8787; do
  ! (exec 3<> "/dev/tcp/127.0.0.1/$port") 2> /dev/null || die "port $port is in use. Stop the other program first"
done

# Development's databases use the same ports. Stopping them keeps their data.
docker compose -p clinic-os-dev -f docker-compose.dev.yml stop > /dev/null 2>&1 || true
echo 'Starting the databases. The first time takes a few minutes.'
$stack up -d --wait > /dev/null 2>&1 || die 'the databases did not start'
pnpm --silent --filter @clinic-os/db run migrate
pnpm --silent --filter @clinic-os/db run seed
pnpm --silent --filter @clinic-os/db run dev-roles
# The made-up clinic pays nothing, so there would be no bill to try: give it one, due in five days.
$stack exec -T postgres psql -q -U clinic_dev -d clinic_os_dev << 'END'
UPDATE clinic_deals SET amount_paise = 500000, starts_on = current_date + 5
 WHERE amount_paise = 0
   AND clinic_id = (SELECT id FROM clinics WHERE name = 'Test Clinic Alpha' ORDER BY created_at LIMIT 1);
END

work=$(mktemp -d)
# Published placeholders of the throwaway databases, not secrets.
control=127.0.0.1:5432/clinic_os_dev patient=127.0.0.1:5434/clinic_os_patients pw=dev_only_not_secret
cat > "$work/env" << END
APP_ENV=development
AUTH_OTP_PROVIDER=test
CONTROL_DATABASE_URL=postgres://clinic_app:$pw@$control
AUTH_DATABASE_URL=postgres://clinic_auth:$pw@$control
DEFAULT_PATIENT_DATABASE_URL=postgres://clinic_app:$pw@$patient
STORAGE_SWEEPER_DATABASE_URL=postgres://clinic_storage_sweeper:$pw@$patient
CLINIC_DB_ENCRYPTION_KEY=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=
BETTER_AUTH_SECRET=local_only_local_only_local_only_local_only
BETTER_AUTH_URL=http://localhost:5173
WEB_ORIGIN=http://localhost:5173,http://127.0.0.1:5174
AI_MODE=mock
END
pids=()
stop() {
  trap - EXIT INT TERM
  for pid in ${pids[@]+"${pids[@]}"}; do
    pkill -P "$pid" 2> /dev/null || true
    kill "$pid" 2> /dev/null || true
  done
  rm -rf "$work"
  $stack stop > /dev/null 2>&1 || true
  echo
  echo 'Stopped. What you entered is kept for the next time.'
}
trap stop EXIT
trap 'exit 0' INT TERM

export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
(cd apps/api && exec node_modules/.bin/wrangler dev --ip 127.0.0.1 --port 8787 --env-file "$work/env") > "$work/api.log" 2>&1 &
pids+=($!)
(cd apps/web && exec node_modules/.bin/vite --host localhost) > "$work/web.log" 2>&1 &
pids+=($!)
# Another name for the same computer, so that the admin and the clinic are signed in side by side.
(cd apps/admin && exec node_modules/.bin/vite --host 127.0.0.1) > "$work/admin.log" 2>&1 &
pids+=($!)
for url in http://127.0.0.1:8787/health http://localhost:5173/ http://127.0.0.1:5174/; do
  tries=0
  until curl -fsS -o /dev/null --max-time 3 "$url" 2> /dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || { tail -20 "$work"/*.log >&2; die "$url did not start"; }
    sleep 1
  done
done

cat << 'END'

Soma runs on this computer, with made-up clinics.

  Clinic   http://localhost:5173     sign in as owner.a@example.test
  Admin    http://127.0.0.1:5174     sign in as superadmin@example.test

Ask for a sign-in code on the page. The code is shown on the page itself or here.
The admin also asks for an authenticator app: add the key it shows to the app on your phone.
Leave this window open. Press Ctrl+C to stop.

END
# Sign-in codes, and what the server does by itself every minute.
shown='' last=''
while :; do
  for who in owner.a superadmin; do
    code=$(curl -s --max-time 3 "http://127.0.0.1:8787/api/auth/test-otp?recipient=$who@example.test" | sed -n 's/.*"\([0-9]\{6\}\)".*/\1/p')
    case "$shown" in *"$who$code"*) code='' ;; esac
    if [ -n "$code" ]; then
      echo "Code for $who@example.test: $code"
      shown="$shown $who$code"
    fi
  done
  now=$(date +%H%M)
  if [ "$now" != "$last" ]; then
    last=$now
    curl -s -o /dev/null --max-time 20 'http://127.0.0.1:8787/cdn-cgi/local/scheduled' || true
  fi
  sleep 2
done
