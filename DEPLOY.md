# Deploying QuizForge

This guide puts QuizForge on one Linux server with Docker, served over HTTPS at your own domain. It fits any VPS (DigitalOcean, Hetzner, Linode, AWS Lightsail and similar). For other kinds of hosting, see [Other hosting](#other-hosting).

```text
Browser ──HTTPS──> Caddy (80/443, certificates) ──> nginx (frontend + /api proxy) ──> API (Fastify) ──> SQLite file
                   quizforge-caddy                  quizforge-frontend                quizforge-backend   volume: quizforge-data
```

Only Caddy is reachable from the internet. nginx and the API are on Docker's private network.

## 1. What you need

- **A Linux server** with at least 2 GB of RAM. The images are built on the server, and the frontend build needs the memory.
- **Docker Engine with Compose 2.24 or newer.** Check with `docker compose version`. Install it with [Docker's official guide](https://docs.docker.com/engine/install/).
- **A domain or subdomain**, for example `quiz.example.com`, with a DNS `A` record (and `AAAA` for IPv6) pointing at the server.
- **Ports 80 and 443 open** to the internet. Caddy needs both to get its certificate.
- **An API key** for at least one AI provider (Gemini, Groq or NVIDIA).
- **A [Brevo](https://www.brevo.com/) account with a verified sender**, if you want password reset. Without it, password reset is turned off.

## 2. Install

```bash
sudo mkdir -p /opt/quizforge && sudo chown "$USER" /opt/quizforge
git clone https://github.com/srivastavHimanshu4503/QuizForge.git /opt/quizforge
cd /opt/quizforge

cp .env.production.example .env
chmod 600 .env
openssl rand -base64 48   # paste the output as JWT_SECRET in .env
nano .env                 # fill in DOMAIN, the URLs, JWT_SECRET and your keys
```

In `.env`, these must all use your exact public address:

| Setting | Example |
| :--- | :--- |
| `DOMAIN` | `quiz.example.com` |
| `CORS_ORIGIN`, `APP_BASE_URL`, `WEBAUTHN_ORIGIN` | `https://quiz.example.com` |
| `WEBAUTHN_RP_ID` | `quiz.example.com` |

Then build and start:

```bash
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
```

The first build takes a few minutes. The API runs its database migrations on startup.

## 3. Check it

```bash
docker compose -f docker-compose.yml -f docker-compose.https.yml ps   # all three "running", backend "healthy"
curl -s https://quiz.example.com/api/health                           # {"success":true,"data":{"status":"ok",...}}
docker compose logs backend | grep '\[config\]'                       # should print nothing
```

The last command prints a `[config] Warning:` line for each setting that will break a feature, such as missing HTTPS for passkeys, a missing Brevo key, or `TRUST_PROXY` not being set. A wrong or missing `JWT_SECRET` stops the API from starting at all.

If Caddy can't get a certificate, `docker compose logs caddy` says why. The usual causes are DNS not pointing at the server yet, or port 80 or 443 being blocked.

**To save typing,** run `export COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml` in your shell (or put it in `.env`). Then plain `docker compose ...` uses both files. The commands below assume you did this.

## 4. First accounts

Sign-up on the site always creates **student** accounts. To make someone a teacher or admin:

1. They register on the site as usual.
2. You run:

```bash
docker compose exec backend node dist/ops/set-role.js teacher@example.com teacher
docker compose exec backend node dist/ops/set-role.js you@example.com admin
```

The change applies to their next request; they don't need to sign in again. Roles are `student`, `teacher` and `admin`. Demo accounts are never created in production.

## 5. Backups

The whole database is one SQLite file in the `quizforge-data` volume. Back it up with the built-in command, which uses SQLite's online backup. It's safe while the app is running. Copying the file with `cp` or `tar` while the app runs can produce a corrupt copy.

```bash
docker compose exec backend node dist/ops/backup.js
# Backup written: /app/data/backups/quizforge-20261211-030000.db (504.0 kB)
```

- It keeps the newest 14 backups (`BACKUP_KEEP` changes that) and checks each one with SQLite's integrity check.
- Backups are stored in the same volume, so **also copy them off the server.** A failed disk or deleted server takes the volume with it.

A daily backup at 03:00, with a copy outside Docker, as a cron job (`crontab -e`):

```cron
0 3 * * * cd /opt/quizforge && docker compose exec -T backend node dist/ops/backup.js >> /var/log/quizforge-backup.log 2>&1 && mkdir -p /opt/quizforge-backups && docker compose cp backend:/app/data/backups/. /opt/quizforge-backups/
```

Then copy `/opt/quizforge-backups` somewhere else with your usual tool, for example `rclone`, `rsync` or your provider's snapshots.

### Restore

```bash
docker compose stop backend
docker compose run --rm --no-deps --entrypoint sh backend -c \
  'cp /app/data/backups/quizforge-20261211-030000.db /app/data/quizforge.db && rm -f /app/data/quizforge.db-wal /app/data/quizforge.db-shm'
docker compose start backend
```

Do a test restore once, before you need it.

## 6. Updating

```bash
cd /opt/quizforge
docker compose exec backend node dist/ops/backup.js   # backup first
git pull
docker compose up -d --build
```

- **Migrations:** they run automatically on startup and only move forward. To go back to an older version, also restore the backup you took before updating.
- **Sign-outs:** updating doesn't sign anyone out. Changing `JWT_SECRET` does.

## 7. Limits to know

- **Run exactly one backend container.** Live arena and study rooms, background quiz generation, used-CAPTCHA tracking and rate-limit counters are kept in memory. Don't use `--scale backend=2` or run a second copy against the same database.
- **A restart** (an update, a crash or a server reboot) ends live arena and study-room sessions and drops quiz generations in progress. Saved quizzes, attempts and accounts are unaffected.
- **Logs:** Docker keeps up to 5 log files of 10 MB per container, so they can't fill the disk.
- **SQLite** suits one server with a modest number of users. There's no built-in replication; backups are your recovery plan.

## Trying it without a domain

On your own computer, the plain setup serves the app at `http://localhost` with no HTTPS:

```bash
cp .env.production.example .env   # set JWT_SECRET; leave the URLs as http://localhost
docker compose up -d --build
```

This only works at `localhost`. On a server reached by IP address or plain `http://`, browsers drop the `Secure` login cookie, so nobody can stay signed in, and passkeys are refused. A public server needs the HTTPS setup above.

## Other hosting

Platforms such as Render, Railway or Fly.io can run the two Dockerfiles, but:

- **Persistent disk:** the backend needs a persistent disk mounted at `/app/data`, or the database disappears on every deploy.
- **One instance:** keep the backend to exactly one instance (see the limits above).
- **Proxy setting:** set `TRUST_PROXY` to match the platform's proxy. Use the number of proxy hops, or the platform's documented private address range. A wrong value either lets clients fake their IP or makes everyone share one rate limit.
- **Same origin:** the frontend's nginx expects the API at `http://backend:4000`. On a platform without that internal hostname, serve the API and frontend from the same origin, or change the `proxy_pass` lines in `apps/frontend/nginx.conf`.
