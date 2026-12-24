#!/usr/bin/env bash
# Creates Cloudflare's side of the database connection (T-063, docs/HOSTING.md): the certificate
# authority, one Workers VPC service and four Hyperdrive configurations, all with caching off.
# Runs on the server as root, started by setup.sh. Safe to run again.
#
#   cloudflare.sh [--rotate-passwords]
#
# It asks for a Cloudflare API token at a hidden prompt, uses it once and does not store it.
# For each Hyperdrive configuration it makes a random password, sets it on the Postgres role and
# sends it to Cloudflare. No password is printed or saved here: a lost one is simply replaced.
# The migration owner role never gets a configuration.
# The API calls are the ones wrangler 4.176 makes for `cert upload certificate-authority`,
# `vpc service create` and `hyperdrive create`.
set -euo pipefail
{ set +x; } 2>/dev/null
umask 077
# shellcheck source=common.sh
. "$(dirname "$(readlink -f "$0")")/common.sh"
rotate="${1:-}"
[ "$(id -u)" = 0 ] || die 'run this with sudo'

token_json=$(base64 -d < "$SOMA_ETC/tunnel-token" 2>/dev/null) || die 'the tunnel token is missing. Run setup.sh first'
account=$(jq -er .a <<< "$token_json")
tunnel=$(jq -er .t <<< "$token_json")
unset token_json

say 'Paste a Cloudflare API token, then press Enter. Nothing will appear while you paste.'
say '(README.md, "Cloudflare API token", says how to make it. Press Enter alone to skip this step.)'
IFS= read -rs api_token < /dev/tty || api_token=''
say ''
api_token=${api_token//[[:space:]]/}
if [ -z "$api_token" ]; then
  say 'Skipped. Run the same command again when you have the token.'
  exit 0
fi
[[ "$api_token" =~ ^[A-Za-z0-9_-]{20,}$ ]] || die 'that does not look like a Cloudflare API token'

# api <method> <path> [body on stdin when method is not GET]. Prints .result.
api() {
  local method="$1" path="$2" reply
  local args=(-sS --max-time 60 -X "$method" -H 'Content-Type: application/json')
  [ "$method" = GET ] || args+=(--data-binary @-)
  # The token goes through a pipe, not the command line, where other processes could read it.
  reply=$(curl "${args[@]}" -H @<(printf 'Authorization: Bearer %s\n' "$api_token") "$CF_API/accounts/$account/$path") || die "Cloudflare did not answer ($method ${path%%\?*})"
  if [ "$(jq -r '.success // false' <<< "$reply" 2>/dev/null)" != true ]; then
    # Cloudflare's own error text and code only, never the request.
    die "Cloudflare refused $method ${path%%\?*}: $(jq -r '[.errors[]? | "\(.message) (\(.code))"] | join("; ")' <<< "$reply" 2>/dev/null || echo 'unreadable answer')"
  fi
  jq -c .result <<< "$reply"
}

# 1. The certificate authority's public certificate, so that Cloudflare can check our server.
ca_file="$SOMA_ETC/ca/ca.crt"
ca_name="soma-db-ca-$(openssl x509 -in "$ca_file" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | cut -c1-12 | tr '[:upper:]' '[:lower:]')"
found=$(api GET 'mtls_certificates?per_page=100')
ca_id=$(jq -r --arg n "$ca_name" 'first(.[] | select(.name == $n) | .id) // empty' <<< "$found")
if [ -z "$ca_id" ]; then
  ca_id=$(jq -n --arg n "$ca_name" --rawfile c "$ca_file" '{name: $n, certificates: $c, ca: true}' | api POST mtls_certificates | jq -er .id)
fi
say "ok: certificate $ca_name is at Cloudflare"

# 2. The private route: this tunnel, this name, this port, certificate fully checked.
service_body=$(jq -n --arg h "$DB_HOSTNAME" --arg t "$tunnel" --arg c "$ca_id" '{
  name: "soma-db", type: "tcp", tcp_port: 5432, app_protocol: "postgresql",
  host: {hostname: $h, resolver_network: {tunnel_id: $t}},
  tls_settings: {cert_verification_mode: "verify_full", certificate_authority: $c}}')
found=$(api GET 'connectivity/directory/services?per_page=100')
service_id=$(jq -r 'first(.[] | select(.name == "soma-db") | .service_id) // empty' <<< "$found")
if [ -z "$service_id" ]; then
  service_id=$(api POST connectivity/directory/services <<< "$service_body" | jq -er .service_id)
else
  api PUT "connectivity/directory/services/$service_id" <<< "$service_body" >/dev/null
fi
say 'ok: private route "soma-db" (certificate fully checked)'

# 3. Hyperdrive. Name, role, database, most connections (Cloudflare allows no fewer than 5).
table="HYPERDRIVE_CONTROL_ID soma-control clinic_app $CONTROL_DB 8
HYPERDRIVE_PATIENT_ID soma-patient clinic_app $PATIENT_DB 8
HYPERDRIVE_AUTH_ID soma-auth clinic_auth $CONTROL_DB 5
HYPERDRIVE_SWEEPER_ID soma-sweeper clinic_storage_sweeper $PATIENT_DB 5"
configs=$(api GET 'hyperdrive/configs?per_page=100')
config_named() { jq -c --arg n "$1" 'first(.[] | select(.name == $n)) // {}' <<< "$configs"; }

# A role needs a new password when any of its configurations is missing or points elsewhere.
# clinic_app has two configurations and one password, so both are always updated together.
declare -A password
while read -r _ name role db _; do
  ok=$(config_named "$name" | jq -r --arg u "$role" --arg d "$db" --arg s "$service_id" \
    '.origin.user == $u and .origin.database == $d and .origin.service_id == $s')
  can_login=$(sql <<< "SELECT rolcanlogin AND rolpassword IS NOT NULL FROM pg_authid WHERE rolname = '$role'")
  if [ "$ok" != true ] || [ "$can_login" != t ] || [ -n "$rotate" ] ||
    [ -e "$SOMA_ETC/unfinished-$role" ]; then
    password[$role]=new
  fi
done <<< "$table"
for role in "${!password[@]}"; do
  # Stays until Cloudflare has the new password, so that a run that stops halfway is repaired.
  touch "$SOMA_ETC/unfinished-$role"
  password[$role]=$(openssl rand -hex 32)
  sql <<< "SET log_min_error_statement = panic; ALTER ROLE $role LOGIN PASSWORD '${password[$role]}';" ||
    die "could not set the password of $role"
done

ids=''
while read -r var name role db limit; do
  id=$(config_named "$name" | jq -r '.id // empty')
  if [ -n "${password[$role]:-}" ]; then
    body=$(SOMA_PW="${password[$role]}" jq -n --arg n "$name" --arg u "$role" --arg d "$db" --arg s "$service_id" --argjson l "$limit" '{
      name: $n, origin: {scheme: "postgresql", database: $d, user: $u, password: env.SOMA_PW, service_id: $s},
      caching: {disabled: true}, origin_connection_limit: $l}')
    if [ -z "$id" ]; then
      id=$(api POST hyperdrive/configs <<< "$body" | jq -er .id)
    else
      api PATCH "hyperdrive/configs/$id" <<< "$body" >/dev/null
    fi
    unset body
  fi
  # Read it back: patient rows must never be cached.
  if [ "$(api GET "hyperdrive/configs/$id" | jq -r '.caching.disabled')" != true ]; then
    jq -n '{caching: {disabled: true}}' | api PATCH "hyperdrive/configs/$id" >/dev/null
    [ "$(api GET "hyperdrive/configs/$id" | jq -r '.caching.disabled')" = true ] || die "caching is still on for $name"
  fi
  say "ok: $name ($role on $db), caching off"
  ids+="$var=$id"$'\n'
done <<< "$table"
rm -f "$SOMA_ETC"/unfinished-*
unset password api_token
(umask 022 && printf '%s' "$ids" > "$SOMA_ETC/hyperdrive-ids")
say ''
say 'These four ids are not secret. Add each one in GitHub as a repository VARIABLE:'
printf '%s' "$ids" | sed 's/^/  /'
