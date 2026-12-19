#!/usr/bin/env bash
# Prints "schema.table<TAB>rowcount" for every table in public and app, sorted (T-015).
#   count-rows.sh <ENV_VAR_NAME>   # name of the env var holding a superuser/owner URL
# Counts only, no data. Used to compare a backup's restore with its source.
set -euo pipefail
var="${1:?usage: count-rows.sh <ENV_VAR_NAME>}"
: "${!var:?$var is not set}"
PG_CLIENT_IMAGE="${PG_CLIENT_IMAGE:-postgres:16.11-alpine}"
export DB_URL="${!var}"
# shellcheck disable=SC2016 # expanded inside the container
docker run --rm -i --network host -e DB_URL "$PG_CLIENT_IMAGE" sh -c '
  psql -v ON_ERROR_STOP=1 -qtA --dbname="$DB_URL" -c "
    SELECT format(\$f\$SELECT %L || chr(9) || count(*) FROM %I.%I;\$f\$, n.nspname || chr(46) || c.relname, n.nspname, c.relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (\$q\$public\$q\$, \$q\$app\$q\$) AND c.relkind IN (\$q\$r\$q\$, \$q\$p\$q\$)
    ORDER BY 1" | psql -v ON_ERROR_STOP=1 -qtA --dbname="$DB_URL"' | sort
