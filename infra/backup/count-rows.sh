#!/usr/bin/env bash
# Prints "schema.table<TAB>rowcount" for every table in public and app, sorted (T-015).
#   count-rows.sh <ENV_VAR_NAME>   # name of the env var holding a URL that can read every row
# Counts only, no data. Used to compare a backup's restore with its source.
# Tables in BACKUP_EXCLUDE_TABLE_DATA (lib.sh) print "excluded" instead of a count: their rows are
# never backed up, so source and restore can't be compared on them (pg-restore-check.sh checks
# they restore empty).
set -euo pipefail
var="${1:?usage: count-rows.sh <ENV_VAR_NAME>}"
: "${!var:?$var is not set}"
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"
export DB_URL="${!var}"
# shellcheck disable=SC2016 # expanded inside the container
PG_ENV=DB_URL pg sh -c '
  psql -v ON_ERROR_STOP=1 -qtA --dbname="$DB_URL" -c "
    SELECT format(\$f\$SELECT %L || chr(9) || count(*) FROM %I.%I;\$f\$, n.nspname || chr(46) || c.relname, n.nspname, c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (\$q\$public\$q\$, \$q\$app\$q\$) AND c.relkind IN (\$q\$r\$q\$, \$q\$p\$q\$)
    ORDER BY 1" | psql -v ON_ERROR_STOP=1 -qtA --dbname="$DB_URL"' < /dev/null | sort \
  | awk -F '\t' -v ex="$BACKUP_EXCLUDE_TABLE_DATA" '
      BEGIN { n = split(ex, a, " "); for (i = 1; i <= n; i++) skip[a[i]] = 1 }
      ($1 in skip) { print $1 "\texcluded"; next }
      { print }' 
