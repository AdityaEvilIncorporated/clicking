#!/usr/bin/env bash
# Restarts the API when it runs but no longer answers, or no longer cleans up recordings (T-118).
# Every 30 seconds by soma-api-watch.timer. A crash does not need this: systemd restarts it at once.
set -uo pipefail
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
failed=/run/soma-api-failed
health=$(curl -sS --max-time 15 "http://127.0.0.1:$API_PORT/health" 2>/dev/null)
case "$health" in
  '{"ok":true}') rm -f "$failed" ;;
  *'"problem":"database"'*) say 'the API runs, but a database does not answer. A restart would not help' ;;
  *)
    if [ -e "$failed" ]; then
      say 'the API failed two checks in a row: restarting it'
      rm -f "$failed"
      systemctl kill -s KILL soma-api
      systemctl start soma-api
    else
      touch "$failed"
    fi
    ;;
esac
