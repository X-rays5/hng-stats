# Deployment, Cutover, and Rollback Runbook

This runbook covers deploying the Rust/PostgreSQL/Valkey stack, verifying a soak
window, rotating secrets, restoring backups, and rolling back a deployment. The live
deployment steps below require the target host, DNS access, and the production `.env`.

## 1. Release artifact verification

The workflow `.github/workflows/build-and-release.yml` builds `linux/amd64` and
`linux/arm64` images on Alpine bases for:

- `ghcr.io/x-rays5/hng-stats-backend`
- `ghcr.io/x-rays5/hng-stats-frontend`

A push of a release tag like `vX.Y.Z` publishes `vX.Y.Z`, `vX.Y`, `vX`, and
`latest` (stable releases only); nightly builds publish `nightly` and
`{version}-nightly-YYYYMMDD`.

Before deploying, confirm the workflow run is green and both architectures are
present (substitute your chosen release tag for `vX.Y.Z`):

```bash
docker buildx imagetools inspect ghcr.io/x-rays5/hng-stats-backend:vX.Y.Z
docker buildx imagetools inspect ghcr.io/x-rays5/hng-stats-frontend:vX.Y.Z
# Nightly equivalent:
docker buildx imagetools inspect ghcr.io/x-rays5/hng-stats-backend:nightly
docker buildx imagetools inspect ghcr.io/x-rays5/hng-stats-frontend:nightly
```

Each manifest list must report `linux/amd64` and `linux/arm64`. Also verify the
GHCR packages are publicly pullable without credentials (or configure registry
credentials on the host):

```bash
docker pull ghcr.io/x-rays5/hng-stats-backend:vX.Y.Z
docker pull ghcr.io/x-rays5/hng-stats-frontend:vX.Y.Z
```

CI on `main` / `feat/rust-backend` runs Rust fmt/clippy/tests, frontend
typecheck/build, Docker image builds, and `scripts/e2e-compose.sh`.

## 2. Fresh host deployment

Prerequisites:

- Docker Engine with Compose v2 and multi-arch support
- DNS control for the public hostname
- A TLS reverse proxy or load balancer (optional but recommended)
- Outbound HTTPS access to the H&G settings/game services and `ipwho.is`, plus
  `api.cloudflare.com` when Cloudflare Radar is configured, with outbound HTTP
  access to `ip-api.com` as a final fallback
- A burner H&G account (`HNG_USER` / `HNG_PASS`)

Steps:

1. Clone or copy this repository to the host and check out the release tag/commit.
2. Create the production environment file and fill in strong values:

   ```bash
   cp .env.example .env
   chmod 600 .env
   ```

   Required values: `POSTGRES_PASSWORD`, `HNG_APP_PASSWORD`, `HNG_USER`,
   `HNG_PASS`, `REFRESH_TOKEN`. Set `ALLOWED_ORIGIN` to the public HTTPS origin.
   Optional: set `CLOUDFLARE_API_TOKEN` (custom token with `Radar Read`) to use
   Cloudflare Radar as the primary geo/ISP lookup source.

3. Start the stack with the published images (no local rebuild):

   ```bash
   docker compose pull
   docker compose up -d
   docker compose ps
   ```

   `hng_migrate` is the Postgres superuser/schema owner from `POSTGRES_USER`.
   The backend applies embedded Diesel migrations using `MIGRATE_DATABASE_URL`,
   then ensures the `hng_app` runtime role/password from `DATABASE_URL` exists
   with DML privileges. Runtime queries and backups use `DATABASE_URL` (`hng_app`).

4. Verify through the single public nginx entrypoint (`8080:80`):

   ```bash
   curl -fsS http://127.0.0.1:8080/api/health
   curl -fsS http://127.0.0.1:8080/api/ready
   curl -fsS http://127.0.0.1:8080/api/latest
   curl -fsS http://127.0.0.1:8080/api/status/latest
   curl -fsS 'http://127.0.0.1:8080/api/history?hours=24'
   curl -fsS -N --max-time 20 http://127.0.0.1:8080/api/events
   ```

   Expected: `/api/ready` reports `database: ok` (and `valkey: ok` on a healthy
   stack); `/api/latest` has non-null `capturedAt`, and after startup collection
   completes `ok: true`. The SSE endpoint stays open and emits `stats-updated`
   events on live updates/polls plus keep-alive comments.

5. Put TLS in front of the frontend. Example Caddy:

   ```caddy
   game.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   With nginx, disable buffering for SSE:

   ```nginx
   location /api/events {
       proxy_pass http://127.0.0.1:8080;
       proxy_http_version 1.1;
       proxy_set_header Connection "";
       proxy_buffering off;
       proxy_cache off;
       proxy_read_timeout 1h;
   }
   location / {
       proxy_pass http://127.0.0.1:8080;
   }
   ```

   Do not publish backend, Postgres, or Valkey ports publicly.

## 3. Soak verification

Run the soak script against the deployed endpoint for at least 24 hours before
promoting the deployment to production:

```bash
BASE_URL=https://game.example.com REQUIRE_LIVE=true \
  DURATION_SECONDS=86400 INTERVAL_SECONDS=60 \
  bash scripts/soak-compose.sh
```

The script checks `/api/health`, `/api/ready` (database + Valkey), `/api/latest`
(timestamp present, `ok: true`, timestamp advancing), `/api/status/latest`, and
`/api/history`. A 24-hour soak should show:

- `capturedAt` advances as live push/detail updates arrive; database samples advance at the configured `DB_WRITE_INTERVAL_SECONDS` cadence (default 5 minutes)
- no error snapshots (`ok: false`) or missing poll intervals
- `/api/ready` stays `200` with `database: ok` and `valkey: ok`
- SSE reconnects automatically in a browser and updates the dashboard
- dashboard tabs (`/overview`, `/war`, `/advisor`, `/activity`, `/currency`, `/servers`) load
- backup job completes and retention/list checks pass
- host CPU/memory/disk and container logs remain healthy

For a short local smoke of the script against the compose e2e stack:

```bash
BASE_URL=http://127.0.0.1:8080 DURATION_SECONDS=30 INTERVAL_SECONDS=5 \
  REQUIRE_LIVE=false bash scripts/soak-compose.sh
```

Optional Prometheus metrics: set `PROMETHEUS_ENABLED=true` and scrape
`/api/metrics` from an internal monitoring network (the endpoint is public if the
frontend proxies it, so keep it disabled or restrict it at the proxy unless needed).

## 4. Backups, restore drill, and free-space checks

Backups are written to the `backup_data` volume at `/backups`:

```bash
docker compose exec backend hng-stats backup-once
docker compose exec backend sh -lc 'ls -lh /backups'
docker compose exec backend sh -lc 'latest=$(ls -1t /backups/hng-stats-*.dump | head -n1); pg_restore --list "$latest" >/dev/null && echo "backup valid: $latest"'
```

The backend refuses to create a backup when the volume has less than 10 MB free;
verify the host volume has headroom and copy dumps offsite with host-level tooling
(for example `restic`, `borg`, or volume snapshots). Retention pruning only removes
old `hng-stats-*.dump` files and keeps the newest dump.

Restore drill (also covered by `scripts/e2e-compose.sh`):

```bash
# Copy the chosen dump into the postgres container, then restore into a scratch DB.
DUMP=/backups/hng-stats-YYYYMMDD-HHMMSS.dump
docker compose cp "backend:${DUMP}" /tmp/hng-restore.dump
POSTGRES_CID=$(docker compose ps -q postgres)
docker cp /tmp/hng-restore.dump "${POSTGRES_CID}:/tmp/hng-restore.dump"
docker compose exec -T postgres createdb -U hng_migrate hng_stats_restore
docker compose exec -T postgres pg_restore -U hng_migrate -d hng_stats_restore \
  --no-owner --no-privileges --exit-on-error /tmp/hng-restore.dump
docker compose exec -T postgres psql -U hng_migrate -d hng_stats_restore -v ON_ERROR_STOP=1 <<'SQL'
GRANT CONNECT ON DATABASE hng_stats_restore TO hng_app;
GRANT USAGE ON SCHEMA public TO hng_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hng_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hng_app;
SQL
docker compose exec -T -e PGPASSWORD="${HNG_APP_PASSWORD}" postgres \
  psql -U hng_app -d hng_stats_restore -tAc 'select count(*) from samples'
```

To replace production data, stop `backend` and `frontend`, restore into a fresh
database owned by `hng_migrate`, apply the grants above, verify counts, then point
the backend at the restored database (or rename databases while stopped) and run
migrations as needed. Take a fresh backup before any destructive restore.

## 5. Database roles and secret rotation

The backend automatically creates/updates `hng_app` from `DATABASE_URL` and
grants it DML privileges on every startup, so no external SQL init script is
required. If restoring a database or diagnosing permissions manually, ensure:

```sql
GRANT CONNECT ON DATABASE hng_stats TO hng_app;
GRANT USAGE ON SCHEMA public TO hng_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hng_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hng_app;
ALTER DEFAULT PRIVILEGES FOR ROLE hng_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hng_app;
ALTER DEFAULT PRIVILEGES FOR ROLE hng_migrate IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO hng_app;
```

Rotation procedure:

1. **`HNG_APP_PASSWORD`**: `ALTER ROLE hng_app PASSWORD '<new>';`, update
   `HNG_APP_PASSWORD` in `.env` (compose derives `DATABASE_URL` from it), then
   `docker compose up -d backend`.
2. **`POSTGRES_PASSWORD`**: `ALTER ROLE hng_migrate PASSWORD '<new>';`, update
   `POSTGRES_PASSWORD` in `.env` (compose derives `MIGRATE_DATABASE_URL`), then
   recreate `backend` and `postgres` as needed. The init env only runs on first
   volume creation.
3. **`HNG_PASS`**: update the burner account password in `.env`, then
   `docker compose up -d backend`; verify the live refresh has `ok: true`.
4. **`REFRESH_TOKEN`**: generate a new random token, update `.env`, recreate
   `backend`; callers must use `Authorization: Bearer <new token>`.
5. **`ALERT_WEBHOOK_URL`**: update `.env`, recreate `backend`; trigger a test
   alert/failed refresh if desired.
6. Never commit `.env` or `.dev.vars`; they are gitignored. Rotate credentials
   immediately if a secret is ever exposed.

## 6. Rollback

If the Rust stack fails during or after rollout:

1. Point DNS / the reverse proxy back to the previous service or last known-good deployment.
2. Keep the Postgres/Valkey volumes intact for diagnosis; do not delete backups.
3. Notify the owner, record the time/reason, and inspect `docker compose logs`
   and `/api/ready` / `/api/latest` before attempting another rollout.
4. If data must be rolled back, restore the most recent validated backup into a
   fresh database (see section 4); samples taken after the backup remain available
   on the old volume for later inspection.
