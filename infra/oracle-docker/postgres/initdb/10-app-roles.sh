#!/bin/bash
# First start only (empty data volume): app role logins, so PgBouncer works before migrations.
exec /usr/local/bin/sync-roles.sh
