#!/usr/bin/env bash
# Installs a version of the API on this server, or goes back to the one before (T-118).
#   soma-api-release install <file.tgz>   made by build-api.mjs, sent by deploy-api.sh
#   soma-api-release rollback
#   soma-api-release list
# A new version first runs next to the old one, on another port, and must reach both databases.
# Only then does it take over. If it fails after that, the old version comes back by itself.
set -euo pipefail
{ set +x; } 2>/dev/null
umask 022
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "$(id -u)" = 0 ] || die 'run this with sudo'
exec 8> /run/soma-api-release.lock
flock -n 8 || die 'another update is running'

# Good for 10 seconds without a break, as one process: some faults only show after a moment.
healthy() { # healthy <service> <port> <seconds>
  local end=$((SECONDS + $3)) since='' pid='' now
  while [ "$SECONDS" -lt "$end" ]; do
    health=$(curl -sS --max-time 12 "http://127.0.0.1:$2/health" 2>/dev/null || true)
    now=$(systemctl show -P MainPID "$1")
    if [ "$health" != '{"ok":true}' ] || [ "$now" = 0 ]; then
      since=''
    elif [ -z "$since" ] || [ "$now" != "$pid" ]; then
      since=$SECONDS pid=$now
    elif [ $((SECONDS - since)) -ge 10 ]; then
      return 0
    fi
    sleep 1
  done
  health=${health:-none}
  return 1
}
point() { ln -sfn "releases/$2" "$API_DIR/$1.new" && mv -T "$API_DIR/$1.new" "$API_DIR/$1"; }
running() { basename "$(readlink "$API_DIR/$1" 2>/dev/null || true)"; }
switch_to() {
  point current "$1"
  systemctl enable -q --now soma-api.socket soma-api-watch.timer
  systemctl enable -q soma-api
  systemctl restart soma-api
}

take_over() { # take_over <name>: switch, check, and undo when the check fails
  local new="$1" old
  old=$(running current)
  if switch_to "$new" && healthy soma-api "$API_PORT" 45; then
    if [ -n "$old" ] && [ "$old" != "$new" ]; then point previous "$old"; fi
    say "ok: $new is running"
    return
  fi
  if [ -z "$old" ] || [ "$old" = "$new" ]; then die "$new does not work (last answer: $health), and there is no other version"; fi
  say "$new does not work (last answer: $health). Going back to $old"
  if switch_to "$old" && healthy soma-api "$API_PORT" 45; then die "$old is running again. The new version was not installed"; fi
  die "$old does not answer either (last answer: $health). See: sudo journalctl -u soma-api -n 50 --no-pager"
}

install_node() { # install_node <version> <sha256>
  [ ! -x "$API_DIR/node/$1/bin/node" ] || return 0
  say "Installing Node $1"
  curl -fsS --max-time 300 -o "$work/node.tar.xz" "$NODE_DIST/v$1/node-v$1-linux-x64.tar.xz" || die 'could not download Node'
  echo "$2  $work/node.tar.xz" | sha256sum -c --quiet - >/dev/null 2>&1 || die 'the downloaded Node has the wrong checksum'
  mkdir "$work/node"
  tar -C "$work/node" -xJf "$work/node.tar.xz" --no-same-owner --strip-components=1 "node-v$1-linux-x64/bin/node" "node-v$1-linux-x64/LICENSE"
  rm -rf "$API_DIR/node/$1"
  chmod 755 "$work/node"
  mv "$work/node" "$API_DIR/node/$1"
}

case "${1:-}" in
  install)
    work=$(mktemp -d -p "$API_DIR" .new.XXXXXX)
    trap 'systemctl stop soma-api-trial 2>/dev/null; rm -rf "$work" "$API_DIR/trial"' EXIT
    # Only the two known files, and as plain files.
    mkdir "$work/release"
    tar -C "$work/release" -xzf "${2:?which file?}" --no-same-owner --no-same-permissions server.mjs release.json || die 'that is not a version of the API'
    for f in server.mjs release.json; do
      if [ -L "$work/release/$f" ] || [ ! -f "$work/release/$f" ]; then die 'that is not a version of the API'; fi
      chmod 644 "$work/release/$f"
    done
    note() { jq -er "$1" "$work/release/release.json"; }
    name=$(note .name) node=$(note .node.version)
    [[ "$name" =~ ^[0-9A-Za-z-]+$ && "$node" =~ ^[0-9.]+$ ]] || die 'the version has a strange name'
    if [ "$(running current)" = "$name" ]; then say "$name is already installed"; exit 0; fi
    # Said here by name: without one the new version only "does not work". Never a value.
    for setting in $API_NEEDED; do
      jq -e --arg n "$setting" 'has($n)' "$SOMA_ETC/api-settings.json" >/dev/null 2>&1 ||
        die "the server's setting $setting is missing. Nothing changed. Set it on the server with: sudo soma-api-settings $setting"
    done
    if holds_real_data && [ -z "$(jq -r '.tag // empty' "$work/release/release.json")" ]; then
      die 'this server holds real data and takes released versions only. Check out a release first: git checkout v…'
    fi
    # Its table changes must be in first: migrate.sh.
    for plane in control patient; do
      missing=$(missing_tables "$work/release/release.json" "$plane")
      [ -z "$missing" ] || die "the $plane database lacks table changes ($(head -1 <<< "$missing")). Run migrate.sh first"
    done
    install_node "$node" "$(note .node.sha256)"
    ln -s "../../node/$node/bin/node" "$work/release/node"
    chmod 755 "$work/release"
    rm -rf "$API_DIR/releases/$name"
    mv "$work/release" "$API_DIR/releases/$name"
    point trial "$name"
    systemctl restart soma-api-trial
    if ! healthy soma-api-trial "$API_TRIAL_PORT" 45; then
      systemctl stop soma-api-trial
      rm -rf "$API_DIR/releases/$name"
      die "$name does not work (last answer: $health). Nothing changed. See: sudo journalctl -u soma-api-trial -n 30 --no-pager"
    fi
    systemctl stop soma-api-trial
    take_over "$name"
    # Keep the running one, the one before it and the three newest.
    for old in $(cd "$API_DIR/releases" && printf '%s\n' * | sort -r | tail -n +4); do
      if [ "$old" != "$(running current)" ] && [ "$old" != "$(running previous)" ]; then rm -rf "$API_DIR/releases/$old"; fi
    done
    ;;
  rollback)
    old=$(running previous)
    [ -n "$old" ] || die 'there is no earlier version'
    take_over "$old"
    ;;
  list)
    for r in "$API_DIR/releases"/*; do
      r=$(basename "$r")
      case "$r" in "$(running current)") say "$r  running" ;; "$(running previous)") say "$r  before it" ;; *) say "$r" ;; esac
    done
    ;;
  *) die 'usage: soma-api-release install <file>|rollback|list' ;;
esac
