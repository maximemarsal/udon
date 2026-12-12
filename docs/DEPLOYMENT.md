# Deploying Udon

*(Version française : [DEPLOIEMENT.md](DEPLOIEMENT.md).)*

Udon is a single program on a single port (3000) that serves the interface, the API and the WebSockets. It keeps its data in one folder (`/data` in the Docker image): the embedded database when there is no Postgres, uploaded files (unless you use an S3 bucket), the session secret, and the copies made before each upgrade.

**Which database?**

- **Postgres** (`DATABASE_URL`): the choice for a team. Docker Compose, Coolify and Railway below all use it.
- **Embedded** (no `DATABASE_URL`): nothing else to install. Enough for a trial or a very small team. Only one server at a time can open it.

**On this page:** [VPS](#on-a-vps-with-docker-compose) · [Single container](#a-single-container) · [Railway](#railway) · [Coolify](#coolify) · [Without Docker](#without-docker) · [Settings](#settings) · [Email](#email) · [Google sign-in](#google-sign-in) · [Back up](#back-up) · [Restore](#restore) · [Upgrade](#upgrade) · [Lost access](#lost-access)

## On a VPS with Docker Compose

Any Linux server with 1 GB of memory is enough to start. [Install Docker](https://docs.docker.com/engine/install/), then:

```bash
git clone https://github.com/maximemarsal/udon.git && cd udon
```

Create a `.env` file next to `docker-compose.yml`:

```bash
APP_URL=https://docs.example.com
TRUST_PROXY=true
# Listen on this machine only: the HTTPS proxy is the only way in.
PORT=127.0.0.1:3000
```

```bash
docker compose up -d
```

Then serve it over HTTPS. [Caddy](https://caddyserver.com/docs/install) obtains and renews the certificate by itself, and lets WebSockets through. The whole `/etc/caddy/Caddyfile`:

```
docs.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl reload caddy
```

Open the address: the first person to sign up creates the workspace and becomes its owner. Do it right after deploying.

<details>
<summary><b>With Nginx</b></summary>

- Let WebSockets through on `/api/sync` and `/api/collab`: `proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`
- Set `client_max_body_size` to `51m` (uploads can be up to 50 MB).
- To import a Notion export, which can be up to 1 GB, add a block for that address only:

```nginx
location ~ ^/api/workspaces/[^/]+/import/notion$ {
	client_max_body_size 1025m;
	proxy_request_buffering off;
	proxy_read_timeout 600s;
	proxy_pass http://127.0.0.1:3000;
}
```

</details>

Behind Cloudflare's free plan, a request cannot exceed 100 MB: split a larger Notion export, for example one export per top-level page.

## A single container

With the embedded database, for a trial or a very small team:

```bash
docker build -t udon . && docker run -d --name udon -p 3000:3000 -v udon-data:/data udon
```

## Railway

The repository includes a `railway.json`: Railway builds the image from the `Dockerfile` and waits for `/api/health` before switching over.

1. [New project](https://railway.com/new) → **Deploy from GitHub repo** → your fork of this repository.
2. **+ New** → **Database** → **PostgreSQL**.
3. On the Udon service, under **Variables**:
   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   APP_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
   TRUST_PROXY=true
   RAILWAY_RUN_UID=0
   ```
   `RAILWAY_RUN_UID=0` is required: Railway mounts volumes as root, and the image runs as an unprivileged user.
4. Right-click the service → **Attach Volume**, mounted on `/data`.
5. **Settings** → **Networking** → **Generate Domain** (or your own domain, with `APP_URL` to match).

Railway can back up volumes and databases (**Backups** tab of each service). For a copy outside Railway, store files in an S3 bucket and run `udon backup` from your machine with the public address of the database (`DATABASE_PUBLIC_URL` on the Postgres service):

```bash
pnpm install && pnpm build
```

```bash
DATABASE_URL='postgres://…' S3_BUCKET=… S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… pnpm udon backup "$PWD/udon.udon"
```

## Coolify

1. **New resource** → Git repository → build pack **Docker Compose**, file `docker-compose.yml`. Coolify starts Udon and its Postgres together.
2. On the `app` service, set the domain, for example `https://docs.example.com`. Coolify handles the certificate and the proxy.
3. In the environment variables: `APP_URL` with the same address, and `TRUST_PROXY=true`.
4. Deploy.

For backups, add a **Scheduled Task** on the `app` container with the command `udon backup`, for example `0 3 * * *`. Files arrive in `/data/backups`: copy them elsewhere regularly.

## Without Docker

With Node 22 and pnpm 9:

```bash
pnpm install && pnpm build && pnpm start
```

Run `pnpm start` with systemd or an equivalent, and put Caddy in front as above.

## Settings

All of them are optional.

| Variable | What it does | Default |
| --- | --- | --- |
| `DATABASE_URL` | Postgres to use. Without it, an embedded database is created. | embedded |
| `PORT` | HTTP port. | `3000` |
| `APP_URL` | Public address, behind a domain name. | taken from the request |
| `DATA_DIR` | Data folder (embedded database, files, session secret). | `./data` |
| `APP_SECRET` | Session secret. Without it, one is generated in `DATA_DIR/secret`. | generated |
| `TRUST_PROXY` | `true` behind a proxy that sets `X-Forwarded-For`. Leave it off otherwise: the header could be forged. | off |
| `S3_BUCKET` | S3 bucket for uploads (AWS, Scaleway, OVH, MinIO, R2…). | disk |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Required with `S3_BUCKET`. | – |
| `S3_REGION` | | `us-east-1` |
| `S3_ENDPOINT` | Outside AWS, for example `https://s3.fr-par.scw.cloud`. | AWS |
| `S3_FORCE_PATH_STYLE`, `S3_PREFIX` | Path-style addresses; folder in the bucket. | –, `files` |
| `SMTP_URL`, `SMTP_FROM` | Mail server and sender, see [Email](#email). | no email |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | See [Google sign-in](#google-sign-in). | off |
| `WEBHOOK_PRIVATE_NETWORKS` | `true` to allow webhooks to the local network (n8n on the same machine…). | refused |

The S3 bucket stays private: files go through the server, which checks permissions. The key needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket`. Files already on disk are not moved: copy `DATA_DIR/files` into the bucket, under the prefix, before switching.

## Email

Without `SMTP_URL`, Udon sends no email and everything still works: people are invited with a link. With it, Udon sends password resets, invitations and unread notifications.

```bash
APP_URL=https://docs.example.com
SMTP_URL=smtps://user:password@smtp.example.com:465
SMTP_FROM=Udon <udon@example.com>
```

Use `smtps://` for port 465 and `smtp://` for port 587 (STARTTLS). Encode special characters in the user name and password as in a URL: `@` becomes `%40`. `APP_URL` is required. After a restart, an administrator can send a test email from the workspace menu.

## Google sign-in

In the [Google Cloud console](https://console.cloud.google.com/apis/credentials), create an OAuth client of type **Web application**, with the redirect URI `https://docs.example.com/api/auth/callback/google` (your `APP_URL`, then that path). Then:

```bash
APP_URL=https://docs.example.com
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
```

Creating an account still requires an invitation.

## Back up

```bash
docker compose exec -T app udon backup - > udon-$(date +%F).udon
```

writes **everything** to one file: accounts, workspaces, pages, databases, history, comments and uploaded files. It works while the server is running.

| Installed with | Command |
| --- | --- |
| Docker Compose | `docker compose exec app udon backup` |
| A single container | `docker exec udon udon backup` |
| Without Docker | `pnpm udon backup` |

By default the file goes to `DATA_DIR/backups`. Copy it off the server, and protect it: it holds all your content, unencrypted.

## Restore

A backup is restored **into an empty database**, with the **server stopped**. It can come from an older version of Udon.

With Docker Compose (this erases the current database):

```bash
docker compose stop app
```

```bash
docker compose exec db dropdb -U app app && docker compose exec db createdb -U app app
```

```bash
docker compose run --rm -T app udon restore - < udon-2026-12-08.udon
```

```bash
docker compose start app
```

With a single container, the current database is set aside rather than erased:

```bash
docker stop udon
```

```bash
docker run --rm -i -v udon-data:/data udon udon restore - --replace < udon-2026-12-08.udon
```

```bash
docker start udon
```

Two-factor secrets are encrypted with `APP_SECRET` (or `DATA_DIR/secret`): keep it with your backups, or people will have to set up two-factor sign-in again.

## Upgrade

```bash
git pull && docker compose up -d --build
```

On start, a new version upgrades the database, after writing a copy to `DATA_DIR/backups` (the last five are kept; uploaded files are not in it). The upgrade is a single transaction: if it fails, the database stays as it was.

An older version refuses to start on a database that a newer one has upgraded. To go back, restore the copy made before the upgrade into an empty database, with the older version.

## Lost access

A link to choose a new password, valid for one hour:

```bash
docker compose exec app udon reset-password lea@example.com
```

Turn off two-factor sign-in for someone who lost their phone and recovery codes:

```bash
docker compose exec app udon disable-2fa lea@example.com
```
