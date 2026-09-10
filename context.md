# Strapi Deploy Context

This file records the current Strapi deployment shape for `admin.ishaker.xyz` so future updates do not repeat the same tunnel and admin-panel mistakes.

## Server

- Host: `ishaker@ishaker` / Tailscale `ishaker@100.101.29.104`
- App dir: `/home/ishaker/ishaker-app`
- Public URL: `https://admin.ishaker.xyz`
- Compose CLI on host: `docker compose`
- Runtime containers:
  - `ishaker-strapi`
  - `cloudflared`
  - `ishaker-telegram-bot`
  - `ishaker-whatsapp-bot`

## Access notes

- 2026-06-24: Local `.env` at the workspace root can contain `TAILSCALE_KEY` and `GITHUB_TOKEN`.
- `TAILSCALE_KEY` successfully logs the local machine into the tailnet with `tailscale up --auth-key="$TAILSCALE_KEY"`.
- After Tailscale login, node `ishaker` is visible at `100.101.29.104`.
- Direct Strapi access over Tailscale works at `http://100.101.29.104:1338/admin/init`.
- SSH works with `ssh ishaker@100.101.29.104` after accepting the host key into `~/.ssh/known_hosts`.
- A previous `connection refused` diagnosis was misleading; the practical fix on the client was adding/accepting the server host key.
- Docker remote API is not exposed on `100.101.29.104:2375` or `100.101.29.104:2376`, and should stay closed.
- `GITHUB_TOKEN` was verified for read access to `https://github.com/strapiserver/ishaker-strapi.git`, but it did not have push permission for `strapiserver/ishaker-strapi` during the 2026-06-24 check.
- A deploy webhook runs on the server at port `9090`, but it only pulls/recreates the existing `strapi` image. It does not publish local source changes by itself.
- 2026-06-24 deploy used `rsync` from the local `strapi/` tree to `/home/ishaker/ishaker-app`, excluding `.env`, `data/`, `public/`, `.git/`, `.cache/`, `node_modules/`, bot `dist/`, `deploy-webhook.py`, and `deploy.log`.

## Persistent state

These paths and files must survive updates unchanged unless there is an intentional migration:

- DB volume: `ishaker_data` mounted at `/opt/app/data`
- Uploads/public assets volume: `ishaker_public` mounted at `/opt/app/public`
- Cloudflare credential volume: `ishaker_cloudflared_creds`
- Server config files kept on disk in `/home/ishaker/ishaker-app`:
  - `.env`
  - `config.yml`
  - `docker-compose.yml`

Rules:

- Never use `docker-compose down -v`.
- Never remove `ishaker_data`, `ishaker_public`, or `ishaker_cloudflared_creds` during a normal deploy.
- Rebuild and recreate containers only; do not recreate named volumes.
- Treat `.env` and `config.yml` as persistent server state. Update them in place if needed, but do not replace them with defaults.

## Current topology

- Strapi listens on container port `1337`.
- Host maps `1338:1337` on the `ishaker-strapi` container.
- Cloudflare Tunnel publishes `admin.ishaker.xyz`.
- The tunnel token currently pulls a remote-managed ingress that points to `http://localhost:1337`.
- Because of that, `cloudflared` must share Strapi's network namespace.

## Required compose shape

`docker-compose.yml` must keep this `cloudflared` shape:

```yml
  cloudflared:
    container_name: cloudflared
    image: cloudflare/cloudflared:latest
    restart: always
    command: tunnel --protocol http2 --config /etc/cloudflared/config.yml run
    network_mode: "service:strapi"
    env_file:
      - .env
    environment:
      TUNNEL_ID: ${TUNNEL_ID}
      TUNNEL_TOKEN: ${TUNNEL_TOKEN}
    depends_on:
      - strapi
    volumes:
      - ./config.yml:/etc/cloudflared/config.yml:ro
      - cloudflared-creds:/etc/cloudflared
```

Important:

- Do not switch `cloudflared` to a normal bridge network unless Cloudflare ingress is also changed away from `localhost:1337`.
- Keep `restart: always` on both `strapi` and `cloudflared`.
- Keep `--protocol http2`; QUIC/UDP caused Cloudflare `1033` on this host because `cloudflared` could not keep edge connections open.

## Admin panel pitfall

The Strapi admin bundle was previously built with:

```js
window.strapi = { backendURL: "http://localhost:1337" }
```

That breaks `/admin` in real browsers because requests go to the visitor's own localhost and the UI shows:

```text
Warning:
An error occurred while requesting the API
```

To avoid that on rebuilds:

- `Dockerfile` must set `NODE_ENV=production` before `yarn build`.
- `Dockerfile` now sets `PUBLIC_URL=https://admin.ishaker.xyz` and `STRAPI_ADMIN_BACKEND_URL=https://admin.ishaker.xyz`.
- Server `.env` should also keep `PUBLIC_URL=https://admin.ishaker.xyz` and `STRAPI_ADMIN_BACKEND_URL=https://admin.ishaker.xyz` so Strapi's admin build does not fall back to localhost.
- `config/server.js` already uses `PUBLIC_URL` with fallback `https://admin.ishaker.xyz`
- Do not set `url` in `config/admin.js` for this purpose. In this Strapi version that changes the admin path and made `/admin` return `404`.

After a rebuild, verify the served admin bundle does not contain `http://localhost:1337`.

## How the API warning was fixed

Root cause:

- The live `/admin/main.ed856941.js` bundle on the server was hardcoded with `backendURL:"http://localhost:1337"`.
- In browsers, that made Strapi admin API requests go to the visitor's local machine instead of `admin.ishaker.xyz`.
- The visible symptom in `/admin` was:

```text
Warning:
An error occurred while requesting the API
```

What was checked:

```bash
curl -sS https://admin.ishaker.xyz/admin/main.ed856941.js | rg 'window\.strapi=\{backendURL'
```

The bad value was visible in the served JS.

Live fix that worked:

1. Patch the admin bundle inside the running `ishaker-strapi` container:

```bash
docker exec ishaker-strapi /bin/sh -lc "python3 - <<'PY'
from pathlib import Path
p=Path('/opt/app/node_modules/@strapi/admin/build/main.ed856941.js')
s=p.read_text()
s=s.replace('http://localhost:1337','https://admin.ishaker.xyz')
p.write_text(s)
PY"
```

2. Cloudflare was still serving the old immutable JS at the original URL, so patch the admin HTML to load the same file with a cache-busting query string:

```bash
docker exec ishaker-strapi /bin/sh -lc "python3 - <<'PY'
from pathlib import Path
p=Path('/opt/app/node_modules/@strapi/admin/build/index.html')
s=p.read_text()
s=s.replace('/admin/main.ed856941.js','/admin/main.ed856941.js?v=20260615-1')
p.write_text(s)
PY"
```

3. Verify the browser-facing files:

```bash
curl -sS https://admin.ishaker.xyz/admin | grep 'main.ed856941.js?v=20260615-1'
curl -sS 'https://admin.ishaker.xyz/admin/main.ed856941.js?v=20260615-1' | rg 'window\.strapi=\{backendURL'
curl -I https://admin.ishaker.xyz/admin/init
```

Expected results:

- `/admin` references the cache-busted JS URL.
- That JS contains `backendURL:"https://admin.ishaker.xyz"`.
- `/admin/init` returns `200`.

Important follow-up:

- The live patch fixed the running container immediately, but the durable fix is rebuilding from source with `PUBLIC_URL=https://admin.ishaker.xyz` present during the admin build.
- If the admin warning comes back after a rebuild, check the served JS first before debugging auth or the tunnel.
- 2026-06-24: A rebuild still produced `backendURL:"http://localhost:1337"` until the server `.env` was updated with `PUBLIC_URL` and `STRAPI_ADMIN_BACKEND_URL`. The live bundle was patched again and `index.html` was updated to load `/admin/main.ed856941.js?v=20260624-1`. The patched container filesystem was committed back to `darkshrine/ishaker-strapi:latest` on the server.

## Safe deploy checklist

Preferred local entrypoint from this workspace:

```bash
cd /Users/admin/DEV/ishaker
./deploy-strapi.sh
```

The script follows the verified rsync deploy path, preserves server state files and persistent volumes, rebuilds/recreates the containers, patches/cache-busts the admin bundle if needed, verifies `/admin/init`, and copies this context file back to the server.

1. SSH to the server: `ssh ishaker@100.101.29.104`
2. Go to the app dir: `cd /home/ishaker/ishaker-app`
3. Check running state:
   - `docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'`
   - `docker volume ls | grep ishaker_`
4. Confirm config files:
   - `.env`
   - `config.yml`
   - `docker-compose.yml`
5. Confirm persistent volumes are mounted for Strapi:
   - `docker inspect ishaker-strapi --format '{{json .Mounts}}'`
6. Rebuild Strapi image if code changed:
   - `docker build -t darkshrine/ishaker-strapi:latest .`
7. Recreate `ishaker-strapi` carefully. Do not touch named volumes.
8. Recreate `cloudflared` so it still uses Strapi's network namespace.
9. Verify:
   - `curl -I https://admin.ishaker.xyz`
   - `curl -I https://admin.ishaker.xyz/admin/init`
   - `curl -sS https://admin.ishaker.xyz/admin | grep 'main.'`

Preferred container-only update flow:

```bash
cd /home/ishaker/ishaker-app
docker build -t darkshrine/ishaker-strapi:latest .
docker rm -f ishaker-strapi
docker-compose up -d --no-deps strapi
docker rm -f cloudflared
docker run -d \
  --name cloudflared \
  --restart always \
  --network container:ishaker-strapi \
  --env-file /home/ishaker/ishaker-app/.env \
  -v /home/ishaker/ishaker-app/config.yml:/etc/cloudflared/config.yml:ro \
  -v ishaker_cloudflared_creds:/etc/cloudflared \
  cloudflare/cloudflared:latest \
  tunnel --config /etc/cloudflared/config.yml run
```

That flow replaces containers only. The named volumes and server-side config files stay intact.

## If compose cannot recreate cleanly

This host has previously had containers not fully managed by the current compose project. If `docker-compose up -d` hits name conflicts or fails to attach `network_mode: "service:strapi"`:

1. Leave the healthy `ishaker-strapi` container running.
2. Recreate only `cloudflared` manually:

```bash
docker rm -f cloudflared
docker run -d \
  --name cloudflared \
  --restart always \
  --network container:ishaker-strapi \
  --env-file /home/ishaker/ishaker-app/.env \
  -v /home/ishaker/ishaker-app/config.yml:/etc/cloudflared/config.yml:ro \
  -v ishaker_cloudflared_creds:/etc/cloudflared \
  cloudflare/cloudflared:latest \
  tunnel --config /etc/cloudflared/config.yml run
```

Then verify:

```bash
curl -I https://admin.ishaker.xyz
docker logs --tail 50 cloudflared
```

## Known deploy edge cases

- If `docker build` is slow or stalls during `yarn install`, do not remove the healthy named volumes. The delay is usually native dependency work such as `sharp` or `better-sqlite3`.
- If `cloudflared` returns `502` immediately after a Strapi recreate, wait for the new tunnel connections to register or recreate `cloudflared` manually against `container:ishaker-strapi`.
- If `docker-compose up -d --no-deps strapi` succeeds but `cloudflared` still points at the old namespace, remove and run `cloudflared` again manually. Restarting the old container is not enough in that case.

## Quick diagnostics

- Tunnel healthy but site returns `502`:
  - Check whether `cloudflared` can actually reach `localhost:1337` inside the shared namespace.
- Root works but `/admin` shows API warning:
  - Check the served admin JS for `backendURL:"http://localhost:1337"`.
- `Error 1033` from Cloudflare:
  - Check tunnel process/container state and Cloudflare routing, then confirm `cloudflared` is connected and serving the expected ingress.


## Support dashboard access (2026-09-07)

- Added the Users & Permissions role `support`, reconciled by `src/utils/support-role.js` at bootstrap, and the append-only content API for `support-audit`.
- Deployed only the new support files and the two bootstrap changes to the host source and running Strapi container. Restarted Strapi, verified public login/permissions, and saved the updated runtime as `darkshrine/ishaker-strapi:latest`.
- Before installation, saved the running image as `darkshrine/ishaker-strapi:before-support-20260907-172716`, copied the original bootstrap file, and made a SQLite backup in the data volume. Persistent volumes and bot containers were preserved.
- Created test support user `artur.support` (user ID 46). Existing client user `artur` (ID 14, client 5) was preserved. No test password belongs in this file or Git.
- The custom dashboard frontend supports `ADMIN_SESSION_SECRET` (at least 32 random characters, consistent across instances). During migration, the existing `ADMIN_PASSWORD` is used only as an encryption-key fallback and is no longer accepted as a login credential. See `front/SUPPORT_ACCESS.md`.
