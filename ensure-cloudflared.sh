#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/home/ishaker/ishaker-app}"
LOCK_DIR="${LOCK_DIR:-/tmp/ensure-cloudflared.lock}"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  exit 0
fi
trap 'rmdir "$LOCK_DIR"' EXIT

cd "$APP_DIR"

strapi_started="$(docker inspect -f '{{.State.StartedAt}}' ishaker-strapi 2>/dev/null || true)"
tunnel_started="$(docker inspect -f '{{.State.StartedAt}}' cloudflared 2>/dev/null || true)"
tunnel_running="$(docker inspect -f '{{.State.Running}}' cloudflared 2>/dev/null || true)"

needs_recreate=false
if [ -z "$strapi_started" ] || [ "$strapi_started" = "0001-01-01T00:00:00Z" ]; then
  exit 0
elif [ "$tunnel_running" != "true" ] || [ -z "$tunnel_started" ]; then
  needs_recreate=true
elif [[ "$strapi_started" > "$tunnel_started" ]]; then
  needs_recreate=true
elif ! docker exec ishaker-strapi curl -fsS --max-time 3 \
  http://127.0.0.1:20241/metrics >/dev/null 2>&1; then
  needs_recreate=true
fi

if [ "$needs_recreate" = true ]; then
  printf '%s Recreating cloudflared after Strapi/network namespace change\n' \
    "$(date -Is)"
  docker rm -f cloudflared >/dev/null 2>&1 || true
  docker compose up -d --no-deps cloudflared
fi
