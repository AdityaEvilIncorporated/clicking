#!/usr/bin/env bash
# Shared helpers for infra/backup (T-015). Sourced, not run.
# shellcheck disable=SC2034 # variables are used by the sourcing scripts

PG_CLIENT_IMAGE="${PG_CLIENT_IMAGE:-postgres:16.11-alpine}"

# Tables whose schema is dumped but whose ROWS never are (T-029): raw consultation audio is
# deleted within 5 minutes (AGENTS A), so it must never sit in a backup. Space-separated
# schema.table names; count-rows.sh reports them as "excluded" and pg-restore-check.sh checks
# they come back empty.
BACKUP_EXCLUDE_TABLE_DATA="public.storage_transient"

# Runs a Postgres client tool. Default: a throwaway container on the host network (Linux, CI).
# With PG_EXEC_CONTAINER set (owner-restore.sh on a Mac, where host networking isn't there), runs
# inside that already-running Postgres container instead. Env vars named in PG_ENV are passed in.
pg() {
  local envs=() v
  for v in ${PG_ENV:-}; do envs+=(-e "$v"); done
  if [ -n "${PG_EXEC_CONTAINER:-}" ]; then
    docker exec -i "${envs[@]}" "$PG_EXEC_CONTAINER" "$@"
  else
    docker run --rm -i --network host "${envs[@]}" ${PG_MOUNT:+-v "$PG_MOUNT"} "$PG_CLIENT_IMAGE" "$@"
  fi
}

# sha256 of a file (GNU coreutils on Linux, shasum on macOS).
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

# Imports an armored public key into a fresh GNUPGHOME and prints "<fingerprint> <keyid>...":
# the primary fingerprint, then the long key ids of the primary key and every subkey.
# Fails unless the input holds exactly one public key and no secret key.
import_public_key() {
  local home="$1" key="$2" n
  mkdir -p "$home" && chmod 700 "$home"
  printf '%s\n' "$key" | GNUPGHOME="$home" gpg --batch --quiet --import 2>/dev/null
  if GNUPGHOME="$home" gpg --batch --with-colons --list-secret-keys 2>/dev/null | grep -q '^sec'; then
    echo "BACKUP_GPG_PUBLIC_KEY contains a secret key: refusing (D-025)" >&2; return 1
  fi
  n=$(GNUPGHOME="$home" gpg --batch --with-colons --list-keys | grep -c '^pub' || true)
  [ "$n" = 1 ] || { echo "BACKUP_GPG_PUBLIC_KEY must hold exactly one public key (found $n)" >&2; return 1; }
  GNUPGHOME="$home" gpg --batch --with-colons --list-keys \
    | awk -F: '$1=="fpr" && !f {fpr=$10; f=1} $1=="pub"||$1=="sub" {ids=ids" "$5} END {print fpr ids}'
}
