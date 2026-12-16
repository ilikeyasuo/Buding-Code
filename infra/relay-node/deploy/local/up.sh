#!/bin/sh
# Starts the relay stack on this machine for testing, named after its LAN address via sslip.io.
set -eu
cd "$(dirname "$0")/.."

ip="${LAN_IP:-$(ipconfig getifaddr en0 2>/dev/null || hostname -I | awk '{print $1}')}"
base="$(echo "$ip" | tr . -).sslip.io"
cat > local/local.env <<ENV
RELAY_DOMAIN=relay.$base
AUTH_DOMAIN=auth.$base
ADMIN_DOMAIN=admin.$base
CA_DOMAIN=ca.$base
TUNNEL_DOMAIN=t.$base
ACME_EMAIL=
POSTGRES_PASSWORD=local-test-only
ENV

docker compose -p t3relay-local --env-file local/local.env \
  -f docker-compose.yml -f local/docker-compose.local.yml up -d --build

echo "Waiting for Caddy's local CA..."
until docker compose -p t3relay-local --env-file local/local.env -f docker-compose.yml \
  cp caddy:/data/caddy/pki/authorities/local/root.crt local/caddy-root.crt 2>/dev/null; do
  sleep 2
done
docker compose -p t3relay-local --env-file local/local.env \
  -f docker-compose.yml -f local/docker-compose.local.yml restart relay

cat <<INFO

Relay:   https://relay.$base
Login:   https://auth.$base
Tunnels: https://<name>.t.$base
Logto admin console: https://admin.$base
Root CA to trust:    $(pwd)/local/caddy-root.crt
                     (phones: open http://ca.$base in Safari)
INFO
