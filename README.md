# 🚀 Getting started with Strapi

This project is containerised and includes a Cloudflare Tunnel sidecar so the Strapi admin/API can be securely exposed through `admin.ishaker.xyz`. All mutable state (SQLite data, uploads, tunnel credentials) is persisted via named Docker volumes to keep the instance stateless between redeploys.

## 🧱 Compose layout & persistence

```
services:
  strapi
    volumes: data:/opt/app/data, public:/opt/app/public
  cloudflared
    volumes: cloudflared-creds:/etc/cloudflared
volumes:
  data (ishaker_data)
  public (ishaker_public)
  cloudflared-creds (ishaker_cloudflared_creds)
```

Populate `.env` locally and on the server with:

```
JWT_SECRET=...
ADMIN_JWT_SECRET=...
API_TOKEN_SALT=...
TRANSFER_TOKEN_SALT=...
NODE_ENV=production
STRAPI_UPLOAD_MAX_FILE_SIZE_MB=256
TUNNEL_ID=<provided tunnel UUID>
TUNNEL_TOKEN=<`cloudflared tunnel token` output>
```

`STRAPI_UPLOAD_MAX_FILE_SIZE_MB` controls both Strapi's upload plugin limit and
the multipart body parser limit. If uploads go through Cloudflare Tunnel, the
request can still be rejected by Cloudflare before it reaches Strapi when the
archive is larger than the account/proxy limit; use a direct origin route or a
higher proxy limit for larger zip files.

## ☁️ Deploying on the remote host (77.105.169.4)

1. SSH in: `ssh root@77.105.169.4`.
2. Install prerequisites if missing: `apt update && apt install -y git docker.io docker-compose-plugin`.
3. Clone/pull this repo into `/opt/ishaker` (or similar) and copy your `.env` + `config.yml`.
4. Create/update named volumes once (optional but explicit):
   ```bash
   docker volume create ishaker_data
   docker volume create ishaker_public
   docker volume create ishaker_cloudflared_creds
   ```
5. Launch/update the stack from `/opt/ishaker/strapi`: `docker build -t darkshrine/ishaker-strapi:latest .` then `docker run` the Strapi and Cloudflared containers with the named volumes attached.
6. Cloudflare uses `config.yml` + `TUNNEL_TOKEN` to bind `admin.ishaker.xyz` to the Strapi container.

## 🔁 Polling deploy flow

The server can poll the bare `production` repo on a fixed interval and rebuild only when the branch head changes.
After you commit locally, push to `production`; the cron job will pick it up on the next run.

1. Keep the bare repo at `/opt/ishaker.git` on the server.
2. Keep the deploy working tree at `/opt/ishaker-app`.
3. On the server, install a cron entry like this:

```cron
*/5 * * * * APP_DIR=/opt/ishaker-app GIT_DIR=/opt/ishaker.git BRANCH=main /bin/sh /opt/ishaker-app/scripts/poll-deploy.sh >> /var/log/ishaker-deploy.log 2>&1
```

4. If you want the poller to be the only deploy path, disable the bare repo `post-receive` hook so pushes do not rebuild immediately.

```bash
mv /opt/ishaker.git/hooks/post-receive /opt/ishaker.git/hooks/post-receive.disabled
```

This keeps the persistent state on the server untouched. The named Docker volumes still hold the database, uploads, and Cloudflared credentials, while only the application code is refreshed.

---

Strapi comes with a full featured [Command Line Interface](https://docs.strapi.io/developer-docs/latest/developer-resources/cli/CLI.html) (CLI) which lets you scaffold and manage your project in seconds.

### `develop`

Start your Strapi application with autoReload enabled. [Learn more](https://docs.strapi.io/developer-docs/latest/developer-resources/cli/CLI.html#strapi-develop)

```
npm run develop
# or
yarn develop
```

### `start`

Start your Strapi application with autoReload disabled. [Learn more](https://docs.strapi.io/developer-docs/latest/developer-resources/cli/CLI.html#strapi-start)

```
npm run start
# or
yarn start
```

### `build`

Build your admin panel. [Learn more](https://docs.strapi.io/developer-docs/latest/developer-resources/cli/CLI.html#strapi-build)

```
npm run build
# or
yarn build
```

## ⚙️ Deployment

Strapi gives you many possible deployment options for your project. Find the one that suits you on the [deployment section of the documentation](https://docs.strapi.io/developer-docs/latest/setup-deployment-guides/deployment.html).

## 📚 Learn more

- [Resource center](https://strapi.io/resource-center) - Strapi resource center.
- [Strapi documentation](https://docs.strapi.io) - Official Strapi documentation.
- [Strapi tutorials](https://strapi.io/tutorials) - List of tutorials made by the core team and the community.
- [Strapi blog](https://docs.strapi.io) - Official Strapi blog containing articles made by the Strapi team and the community.
- [Changelog](https://strapi.io/changelog) - Find out about the Strapi product updates, new features and general improvements.

Feel free to check out the [Strapi GitHub repository](https://github.com/strapi/strapi). Your feedback and contributions are welcome!

## ✨ Community

- [Discord](https://discord.strapi.io) - Come chat with the Strapi community including the core team.
- [Forum](https://forum.strapi.io/) - Place to discuss, ask questions and find answers, show your Strapi project and get feedback or just talk with other Community members.
- [Awesome Strapi](https://github.com/strapi/awesome-strapi) - A curated list of awesome things related to Strapi.

---

<sub>🤫 Psst! [Strapi is hiring](https://strapi.io/careers).</sub>
