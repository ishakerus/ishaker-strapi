#!/bin/sh
set -eu

APP_DIR=${APP_DIR:-/opt/ishaker-app}
GIT_DIR=${GIT_DIR:-/opt/ishaker.git}
BRANCH=${BRANCH:-main}
IMAGE=${IMAGE:-darkshrine/ishaker-strapi:latest}
NETWORK=${NETWORK:-ishaker-network}
STRAPI_CONTAINER=${STRAPI_CONTAINER:-ishaker-strapi}
CLOUDFLARED_CONTAINER=${CLOUDFLARED_CONTAINER:-cloudflared}

LOCK_DIR="$APP_DIR/.deploy.lock"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  exit 0
fi
trap 'rmdir "$LOCK_DIR" >/dev/null 2>&1 || true' EXIT INT TERM

cd "$APP_DIR"

if [ ! -d "$GIT_DIR" ]; then
  exit 0
fi

REMOTE_HEAD=$(git --git-dir="$GIT_DIR" rev-parse "refs/heads/$BRANCH")
CURRENT_HEAD=$(cat "$APP_DIR/.deployed-sha" 2>/dev/null || echo "")

if [ "$CURRENT_HEAD" = "$REMOTE_HEAD" ]; then
  exit 0
fi

git --work-tree="$APP_DIR" --git-dir="$GIT_DIR" checkout -f "$BRANCH"
printf '%s\n' "$REMOTE_HEAD" > "$APP_DIR/.deployed-sha"

docker build -t "$IMAGE" "$APP_DIR"

docker network create "$NETWORK" >/dev/null 2>&1 || true
docker rm -f "$CLOUDFLARED_CONTAINER" "$STRAPI_CONTAINER" >/dev/null 2>&1 || true

docker run -d \
  --name "$STRAPI_CONTAINER" \
  --network "$NETWORK" \
  --network-alias strapi \
  --restart always \
  --env-file "$APP_DIR/.env" \
  -e DATABASE_CLIENT=sqlite \
  -e DATABASE_FILENAME=./data/data.db \
  -e NODE_ENV=production \
  -v ishaker_data:/opt/app/data \
  -v ishaker_public:/opt/app/public \
  -p 1338:1337 \
  "$IMAGE"

docker run -d \
  --name "$CLOUDFLARED_CONTAINER" \
  --network "container:$STRAPI_CONTAINER" \
  --restart unless-stopped \
  --env-file "$APP_DIR/.env" \
  -v "$APP_DIR/config.yml:/etc/cloudflared/config.yml:ro" \
  -v ishaker_cloudflared_creds:/etc/cloudflared \
  cloudflare/cloudflared:latest \
  tunnel --config /etc/cloudflared/config.yml run
