# Deployment

One server with 2 CPU cores and 4 GB of memory is a sensible start.

> Read the PyMuPDF licence note in [LIMITATIONS.md](LIMITATIONS.md), and make sure you may share the material you host.

## A private site on one server
You need a server with Docker (2 cores, 4 GB of memory, 20 GB of disk), ports 80 and 443 open, and a host name that points to it.

1. `cp .env.example .env`, then fill in:

| Value | |
|---|---|
| `DOMAIN` | the host name, without `https://` |
| `SIGNUP_CODE` | the invite code for your friends: `openssl rand -hex 8` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | your own account; at least 12 characters |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24`; do not change it later |
| `AI_SERVICE_TOKEN` | `openssl rand -hex 32` |

2. Start it. HTTPS certificates, restarts and daily backups are included:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

3. Import the course material from the computer that has the ZIP files in `course-materials`. It goes straight to your server and never through GitHub:

```bash
MATERIALS_URL=https://your.domain MATERIALS_EMAIL=you@example.com MATERIALS_PASSWORD='your password' node infrastructure/scripts/materials.mjs import
```

Migrations and the catalogue run at each start and are safe to repeat. The app does not start on a public address with an example password, without `Secure` cookies or without an invite code.

On your own computer, `docker compose up --build` is enough: http://localhost:4000, with only `AI_SERVICE_TOKEN` set in `.env`.

## Looking after it
- **Stop new sign-ups:** change `SIGNUP_CODE` and start again. Existing accounts keep working.
- **Forgotten password, or lock somebody out:** this sets a new password and signs out every device.

```bash
docker compose exec app npm run account -- reset student@example.com
```

- **Is it working?** `https://your.domain/api/health` answers `"ok":true`. A free uptime monitor can watch it.
- Read [SECURITY_AUDIT.md](../SECURITY_AUDIT.md) for what is and is not protected.

## Backup and restore
The production setup writes the database and all files to `backups/` at each start and then daily, and keeps three (`BACKUP_KEEP`). **Copy them to another machine regularly**; they contain private student files. Without Docker, use `bash infrastructure/scripts/backup.sh`.

Restore into an empty database:

```bash
pg_restore --no-owner --dbname "$DATABASE_URL" db.dump
```

```bash
mkdir -p storage && tar xzf storage.tgz -C storage
```

With Docker, stop `app`, recreate the database (`docker compose exec db dropdb -U muj muj`, then `createdb` the same way), pipe `db.dump` into `docker compose exec -T db pg_restore -U muj --no-owner -d muj`, and unpack `storage.tgz` into the `files` volume.

## Files in S3
Set `STORAGE_DRIVER=s3` and the `S3_*` values. Any S3-compatible service should work; keep the bucket private.

## Updating
Back up, pull, then run the start command again. Check `/api/health`.

## Growing
Raise `WORKER_CONCURRENCY` for more parallel processing (about one core each while reading scans). Several API containers can share one database if files are in S3. Rate limits are counted per container.
