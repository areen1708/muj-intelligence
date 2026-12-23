# Deployment

One server with 2 CPU cores and 4 GB of memory is a sensible start.

> Read the PyMuPDF licence note in [LIMITATIONS.md](LIMITATIONS.md), and make sure you may share the material you host.

## With Docker
1. `cp .env.example .env`, then set `AI_SERVICE_TOKEN` (`openssl rand -hex 32`), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `POSTGRES_PASSWORD` (letters and digits only, since it goes into a URL), `PUBLIC_URL=https://your.domain`, `COOKIE_SECURE=true` and `TRUST_PROXY=1`.
2. Start it:

```bash
docker compose up -d --build
```

3. The app listens on `127.0.0.1:4000`. Put an HTTPS proxy in front. With Caddy the whole configuration is:

```
your.domain {
  request_body { max_size 100MB }
  reverse_proxy 127.0.0.1:4000
}
```

Migrations and the catalogue run at each start and are safe to repeat. For local use keep `COOKIE_SECURE=false`, otherwise signing in over plain HTTP fails.

## Checklist
- HTTPS works and `COOKIE_SECURE=true`
- Ports 5432 and 8000 are not reachable from outside
- The admin password has been changed under Settings
- Demo data is removed
- Backups run daily and one restore has been tried
- `CLAMSCAN_PATH` is set if strangers can upload

## Backup and restore
`bash infrastructure/scripts/backup.sh` writes `db.dump` and `storage.tgz`. Keep copies on another machine; they contain private student files. With Docker, dump the database with `docker compose exec -T db pg_dump -U muj -Fc muj > db.dump` and copy the `files` volume.

Restore into an empty database:

```bash
pg_restore --no-owner --dbname "$DATABASE_URL" db.dump
```

```bash
mkdir -p storage && tar xzf storage.tgz -C storage
```

## Files in S3
Set `STORAGE_DRIVER=s3` and the `S3_*` values. Any S3-compatible service should work; keep the bucket private.

## Updating
Back up, pull, then `docker compose up -d --build`. Check `/api/health`.

## Growing
Raise `WORKER_CONCURRENCY` for more parallel processing (about one core each while reading scans). Several API containers can share one database if files are in S3. Rate limits are counted per container.
