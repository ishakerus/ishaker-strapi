#!/bin/sh
set -eu

APP_DIR=${APP_DIR:-/opt/ishaker-app}
GIT_DIR=${GIT_DIR:-/opt/ishaker.git}
BRANCH=${BRANCH:-main}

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

if docker-compose version >/dev/null 2>&1; then
  COMPOSE_CMD=docker-compose
else
  COMPOSE_CMD='docker compose'
fi

$COMPOSE_CMD up -d --build --remove-orphans
