#!/usr/bin/env bash
# Puts the result of a voice test into the live system (T-141). The OWNER runs it on their own
# computer, from a clone of this repo where `pnpm install` has run:
#
#   infra/server/record-eval.sh <report.json> <clinic id>
#
#   <report.json>   what the voice test wrote with --json. The report itself says whose recordings
#                   were tested: only the owner's (--dataset owner_clips) can open the AI scribe
#   <clinic id>     the long id at the end of the clinic's address in the admin
#
# It only stores the score. The database itself decides whether that opens the AI scribe (no made-up
# dose, at least 92% of the medicines), and nobody can pass it by hand. The newest score counts, so
# one that does not pass switches the scribe off for that clinic.
# It uses the same private tunnel as migrate.sh (tunnel.sh). No password is asked for or shown.
# Works with the old bash 3.2 that macOS ships.
set -euo pipefail
{ set +x; } 2>/dev/null
from=$PWD
cd "$(dirname "$0")/../.."
# shellcheck source=tunnel.sh
. infra/server/tunnel.sh
[ $# = 2 ] || die 'usage: infra/server/record-eval.sh <report.json> <clinic id>'
case "$1" in /*) report=$1 ;; *) report=$from/$1 ;; esac
[ -s "$report" ] || die "there is no report at $1"
[[ "$2" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || die 'that is not a clinic id. It is the last part of the clinic'\''s address in the admin'

open_database
pnpm record-eval --report "$report" --clinic "$2" || die 'the score was not recorded. The reason is above'
echo 'Done. The clinic'\''s page in the admin shows whether it passed. Closing the tunnel and the migration role'
