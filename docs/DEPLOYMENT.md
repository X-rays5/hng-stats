# Deployment, Cutover, and Rollback Runbook

This runbook covers deploying the Rust/PostgreSQL/Valkey stack, verifying a soak
window, rotating secrets, restoring backups, and rolling back a deployment. The live
deployment steps below require the target host, DNS access, and the production `.env.prod`.

All Compose commands assume a production environment file named `.env.prod` passed
explicitly with `--env-file .env.prod` (Compose only auto-loads `.env`). A shell alias
keeps the examples short:

```bash
alias dc='docker compose --env-file .env.prod'
```

## 1. Release artifact verification

The workflow `.github/workflows/build-and-release.yml` does not re-run CI or
rebuild amd64 images. It builds multi-arch images once by digest, then runs the
compose e2e/failure-injection suite against those exact built amd64 digests
before moving release/nightly tags or publishing the GitHub Release. Images are
built in parallel for `linux/amd64` and `linux/arm64` on pinned Alpine bases
(PostgreSQL 19, Valkey 9, Rust 1.91, Node 24, nginx 1.29):

- `ghcr.io/x-rays5/hng-stats-backend`
- `ghcr.io/x-rays5/hng-stats-frontend`

A push of a release tag like `vX.Y.Z` publishes `vX.Y.Z`, `vX.Y`, `vX`, and
`latest` (stable releases only). Prerelease tags do not move `latest`. Nightly
builds publish `nightly` and
`{version}-nightly-YYYYMMDD.{run_number}.{short_sha}` (for example
`0.1.0-nightly-20261226.123.3805f0c`). The nightly git tag is created before the
image tags are moved, so the tag and published images always match; the unique run
number + short SHA suffix avoids same-day tag collisions.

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

CI on `main` runs Rust fmt/clippy/tests plus migration run/revert/re-run against
PostgreSQL, frontend typecheck/build, Docker image builds, Compose config
validation, and `scripts/e2e-compose.sh`.

## 2. Fresh host deployment

Prerequisites:

- Docker Engine with Compose v2 and multi-arch support
- DNS control for the public hostname
- **TLS reverse proxy or load balancer in front of the frontend for any public
  hostname.** The frontend binds to `127.0.0.1` by default and serves plain HTTP;
  browsers also require HTTPS (outside localhost) for Web Push notifications.
- Outbound HTTPS access to the H&G settings/game services and `ipwho.is`, plus
  `api.cloudflare.com` when Cloudflare Radar is configured, with outbound HTTP
  access to `ip-api.com` as a final fallback
- A burner H&G account (`HNG_USER` / `HNG_PASS`)

Steps:

1. Clone or copy this repository to the host and check out the release tag/commit.
2. Create the production environment file and fill in strong values:

   ```bash
   cp .env.example .env.prod
   chmod 600 .env.prod
   ```

   Required values: `POSTGRES_PASSWORD`, `HNG_APP_PASSWORD`, `HNG_USER`,
   `HNG_PASS`, `REFRESH_TOKEN`. Set `ALLOWED_ORIGIN` to the public HTTPS origin
   (for example `https://game.example.com`). Pin the published images with
   `HNG_BACKEND_IMAGE=ghcr.io/x-rays5/hng-stats-backend:vX.Y.Z` and
   `HNG_FRONTEND_IMAGE=ghcr.io/x-rays5/hng-stats-frontend:vX.Y.Z` (or use the
   defaults / `latest` if you intentionally track the moving tag). Production
   requirement: set `ALERT_WEBHOOK_URL` to a Discord webhook URL or generic
   webhook endpoint and verify delivery during setup, so failed polls and failed
   backups alert someone; without it failures are only visible in container logs
   (Discord webhook URLs receive `{"content": ...}`; other URLs receive
   `{"message": ...}`). Optional: set `CLOUDFLARE_API_TOKEN` (custom token
   with `Radar Read`) to use Cloudflare Radar as the primary geo/ISP lookup
   source. `HOST_BIND_IP` defaults to `127.0.0.1`; `FRONTEND_PORT` defaults to
   `8080`. Leave `HOST_BIND_IP` at `127.0.0.1` when a reverse proxy runs on the
   same host.

3. Start the stack with the published images (no local rebuild):

   ```bash
   dc pull
   dc up -d
   dc ps
   ```

   `docker compose build` / `dc up -d --build` still works for local builds
   because the `build:` contexts remain in `docker-compose.yml`. For production,
   prefer pinned published images with `dc pull && dc up -d`.

   `hng_migrate` is the Postgres superuser/schema owner from `POSTGRES_USER`.
   The one-shot `migrate` service applies embedded Diesel migrations using
   `MIGRATE_DATABASE_URL`, then ensures the `hng_app` runtime role/password from
   `DATABASE_URL` exists with DML privileges; `backend` starts only after it
   completes successfully. The long-running backend therefore holds only the
   least-privilege `hng_app` credentials (`DATABASE_URL`). If
   `MIGRATE_DATABASE_URL` is supplied to a standalone backend it still migrates
   on startup; otherwise run `hng-stats migrate` first. Runtime queries and
   backups use `DATABASE_URL` (`hng_app`). No external SQL init scripts are
   required or used.
   The Postgres image's `POSTGRES_PASSWORD` environment only initializes the role
   when the data volume is first created.

   Compose attaches Postgres and Valkey only to an internal Docker network with no
   egress; only the backend is dual-homed onto the app network, and the frontend
   is attached only to the app network. Postgres and Valkey are never published.
   The backend healthcheck (`hng-stats healthcheck`) probes `/api/ready`, so a
   database outage marks the backend unhealthy.

   ### Upgrading an existing deployment

   `postgres:19-alpine` will not auto-upgrade on-disk data from PostgreSQL 18
   (and `valkey/valkey:9-alpine` should be treated as a disposable cache reset).
   Do not simply recreate the stack against the old `postgres_data` volume or
   PostgreSQL 19 will initialize a new empty database next to the old one.

   1. **Back up before changing anything** with the old stack still running:

      ```bash
      dc exec -T backend /usr/local/bin/hng-stats backup-once
      BACKUP_FILE=$(dc exec -T backend sh -lc 'ls -1t /backups/hng-stats-*.dump | head -n1' | tr -d '\r')
      dc exec -T backend pg_restore --list "$BACKUP_FILE" >/dev/null
      dc cp "backend:${BACKUP_FILE}" ./pre-upgrade.dump
      ```

      Also copy `.env.prod` somewhere safe.

   2. **Replace the Postgres data volume with a fresh one** (keep the old volume
      renamed/copied aside if you want a fast rollback):

      ```bash
      dc down
      # Find the project volume name, e.g. hng-stats_postgres_data
      docker volume ls | grep postgres
      # Optional: preserve the old data under a new volume name before removing
      docker volume create hng_stats_postgres_data_pg18
      docker run --rm -v <project>_postgres_data:/from \
        -v hng_stats_postgres_data_pg18:/to alpine cp -a /from/. /to/
      docker volume rm <project>_postgres_data
      dc up -d postgres
      # Wait for `dc ps` to show postgres healthy, then restore the dump:
      dc exec -T postgres pg_restore -U hng_migrate -d hng_stats \
        --no-owner --no-privileges < ./pre-upgrade.dump
      ```

      For `valkey_data`, either let `valkey/valkey:9-alpine` load the existing
      cache snapshot or remove the volume if you prefer a clean cache; it holds
      no durable application data.

   3. **Apply the new migrations and start the stack**:

      ```bash
      dc pull
      dc up -d --build   # or `dc up -d` with pinned HNG_*_IMAGE tags
      dc logs migrate
      ```

      The one-shot `migrate` service runs the new index, war-map bucket, and
      constraint migrations, then re-provisions `hng_app` with least-privilege
      grants (including read access needed for `pg_dump`). On a large telemetry
      database the index creation/backfill can take some time; plan a maintenance
      window, check free disk space, and watch `dc logs migrate`. The backend
      waits for `migrate` to exit successfully before starting.

   4. **Review environment changes**:
      - `HOST_BIND_IP` now defaults to `127.0.0.1`. Set `HOST_BIND_IP=0.0.0.0`
        only if you intentionally expose plain HTTP directly; otherwise keep the
        localhost binding and terminate TLS in a reverse proxy.
      - `ALLOWED_ORIGIN` must be `*` or a bare origin such as
        `https://game.example.com` (no path, query, or whitespace); invalid
        values now fail startup instead of falling back to `*`.
      - `SETTINGS_URL` must be `https://` for remote hosts; the legacy default
        `http://game.hng-group.com/settings.js` is upgraded automatically, but
        custom plaintext URLs are rejected. Loopback `http://` remains allowed
        for local mocks.
      - `POLL_CRON` is no longer used and can be removed from `.env.prod`.
      - The frontend nginx container now listens on unprivileged port 8080
        internally instead of port 80. If a reverse proxy points directly at
        the frontend container/service on the shared proxy network (the
        provided Compose file publishes no host port), update its upstream from
        `:80` to `:8080` (for example `hng-stats-frontend:8080` or
        `<container-ipv6>:8080`). Host port mappings such as
        `127.0.0.1:8080:8080` and reverse proxies pointed at those published
        ports are unchanged.

4. Verify through the single public nginx entrypoint
   (`127.0.0.1:${FRONTEND_PORT:-8080}`, mapped to unprivileged nginx port 8080 in
   the container):

   ```bash
   curl -fsS http://127.0.0.1:8080/api/health
   curl -fsS http://127.0.0.1:8080/api/ready
   curl -fsS http://127.0.0.1:8080/api/latest
   curl -fsS http://127.0.0.1:8080/api/status/latest
   curl -fsS 'http://127.0.0.1:8080/api/history?hours=24'
   curl -fsS -N --max-time 20 http://127.0.0.1:8080/api/events
   curl -sI http://127.0.0.1:8080/ | tr -d '\r' | grep -Ei 'content-security-policy|x-content-type-options|x-frame-options|referrer-policy|permissions-policy'
   ```

   Expected: `/api/ready` reports `database: ok` (and `valkey: ok` on a healthy
   stack); `/api/latest` has non-null `capturedAt`, and after startup collection
   completes `ok: true`. The SSE endpoint stays open and emits `stats-updated`
   events on live updates/polls plus keep-alive comments. nginx sends a strict CSP,
   `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
   `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy` on
   every route (the shared header snippet is
   `frontend/security-headers.conf`; repeat its include in any new location that
   adds its own `add_header`).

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

   Do not publish backend, Postgres, or Valkey ports publicly. Only set
   `HOST_BIND_IP=0.0.0.0` if the reverse proxy is on another host/container and
   you have firewall rules and TLS termination in place; exposing the container
   directly serves plain HTTP and breaks Web Push on non-localhost origins.
   Prometheus metrics (`/api/metrics`) are proxied by nginx when enabled; keep
   `PROMETHEUS_ENABLED=false` unless you restrict that route at the proxy.

### Single-host risks to keep in mind

- This is a single-host Compose deployment: there is no database HA or automatic
  failover. Keep tested offsite backups (section 4) and document a rebuild path.
- `backup_data` is a local Docker volume. Host disk failure loses both the
  database and its local backups; offsite copies are mandatory for production.
- `.env` / `.env.prod` / `.dev.vars` hold live credentials and are gitignored.
  Restrict file permissions (`chmod 600`), back them up in a secret manager, and
  rotate any credentials that may have been shared, committed, or used in dev.
- The Postgres image's init environment applies only on first volume creation.
  Rotating `POSTGRES_PASSWORD` requires `ALTER ROLE` inside Postgres as described
  in section 5; changing `.env.prod` alone does not update an existing role.

## 3. Soak verification

Run the soak script against the deployed endpoint

```bash
BASE_URL=https://game.example.com REQUIRE_LIVE=true \
  DURATION_SECONDS=120 INTERVAL_SECONDS=10 \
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
- failed poll/backup alerts reach `ALERT_WEBHOOK_URL` if configured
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
dc exec backend hng-stats backup-once
dc exec backend sh -lc 'ls -lh /backups'
dc exec backend sh -lc 'latest=$(ls -1t /backups/hng-stats-*.dump | head -n1); pg_restore --list "$latest" >/dev/null && echo "backup valid: $latest"'
```

The backend refuses to create a backup when the volume has less than 10 MB free;
verify the host volume has headroom. Retention pruning only removes old
`hng-stats-*.dump` files and keeps the newest dump. Scheduled backup failures and
failed polls are sent to `ALERT_WEBHOOK_URL` when configured; configure it in
production and test it by triggering a failed refresh or backup during initial
setup. Backups are **local only** out of the box: there is no S3/offsite uploader
in the backend.

### Offsite copy (encrypted, host-level)

Copy dumps offsite with host-level tooling such as `restic` or `rclone`. Find the
actual volume name first (it is prefixed by the Compose project name, which
defaults to the directory name):

```bash
docker volume ls --filter label=com.docker.compose.volume=backup_data
```

Example with `restic` (encrypted repository; run on the host with Docker access):

```bash
export RESTIC_REPOSITORY="s3:https://s3.example.com/hng-stats-backups"
export RESTIC_PASSWORD_FILE="/etc/hng-stats/restic-password"   # chmod 600, stored separately
VOLUME="$(basename "$(docker volume ls -q --filter label=com.docker.compose.volume=backup_data | head -n1)")"
test -n "$VOLUME"

# Snapshot the backup volume read-only into restic.
docker run --rm \
  -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE \
  -v "$VOLUME:/backups:ro" \
  -v "$RESTIC_PASSWORD_FILE:$RESTIC_PASSWORD_FILE:ro" \
  ghcr.io/restic/restic backup /backups

# Retention (keep daily/weekly/monthly as appropriate) and repository check.
docker run --rm -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE \
  -v "$RESTIC_PASSWORD_FILE:$RESTIC_PASSWORD_FILE:ro" \
  ghcr.io/restic/restic forget --prune --keep-daily 7 --keep-weekly 4 --keep-monthly 6
docker run --rm -e RESTIC_REPOSITORY -e RESTIC_PASSWORD_FILE \
  -v "$RESTIC_PASSWORD_FILE:$RESTIC_PASSWORD_FILE:ro" \
  ghcr.io/restic/restic check
```

A simple unencrypted alternative is `rclone sync` on the same volume path (mount
the volume or run rclone in a container with the volume mounted read-only); prefer
an encrypted remote or client-side encryption, and verify checksums. Schedule the
offsite job on the host (systemd timer/cron) and alert on failure. Keep the restic
password/keys outside this host's backup volume.

### Restore drill

Run a restore drill regularly, including from an offsite copy:

```bash
# Choose a dump inside the backend container, then restore into a scratch DB.
DC="docker compose --env-file .env.prod"
DUMP=/backups/hng-stats-YYYYMMDD-HHMMSS.dump
TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT
$DC cp "backend:${DUMP}" "$TMPDIR/hng-restore.dump"
POSTGRES_CID=$($DC ps -q postgres | tr -d '\r\n')
docker cp "$TMPDIR/hng-restore.dump" "${POSTGRES_CID}:/tmp/hng-restore.dump"
$DC exec -T postgres createdb -U hng_migrate hng_stats_restore
$DC exec -T postgres pg_restore -U hng_migrate -d hng_stats_restore \
  --no-owner --no-privileges --exit-on-error /tmp/hng-restore.dump
$DC exec -T postgres psql -U hng_migrate -d hng_stats_restore -v ON_ERROR_STOP=1 <<'SQL'
GRANT CONNECT ON DATABASE hng_stats_restore TO hng_app;
GRANT USAGE ON SCHEMA public TO hng_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hng_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hng_app;
SQL
$DC exec -T -e PGPASSWORD="${HNG_APP_PASSWORD}" postgres \
  psql -U hng_app -d hng_stats_restore -tAc 'select count(*) from samples'
```

To test the offsite path as well, restore the latest restic snapshot into a temp
directory first (`restic restore latest --target /tmp/hng-restic`), copy the
newest `hng-stats-*.dump` out, and feed that dump to the same `pg_restore` drill.
The offsite copy is only proven usable after this drill succeeds.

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
   `HNG_APP_PASSWORD` in `.env.prod` (compose derives `DATABASE_URL` from it), then
   `dc up -d --force-recreate migrate backend`. The `migrate` service re-syncs the
   role password before the backend starts.
2. **`POSTGRES_PASSWORD`**: `ALTER ROLE hng_migrate PASSWORD '<new>';`, update
   `POSTGRES_PASSWORD` in `.env.prod` (compose derives `MIGRATE_DATABASE_URL` for
   the one-shot `migrate` service), then run `dc run --rm migrate` (or
   `dc up -d migrate`). Recreating the `postgres` container is optional; the
   image's `POSTGRES_PASSWORD` only applies
   when the data volume is first initialized, so the `ALTER ROLE` is what actually
   changes the password for an existing volume.
3. **`HNG_PASS`**: update the burner account password in `.env.prod`, then
   `dc up -d backend`; verify the live refresh has `ok: true`.
4. **`REFRESH_TOKEN`**: generate a new random token, update `.env.prod`, recreate
   `backend`; callers must use `Authorization: Bearer <new token>`.
5. **`ALERT_WEBHOOK_URL`**: update `.env.prod`, recreate `backend`; trigger a test
   alert/failed refresh if desired.
6. Never commit `.env`, `.env.prod`, or `.dev.vars`; they are gitignored. Rotate
   credentials immediately if a secret is ever exposed. Rotate local/dev
   credentials too if a dev machine or `.env`/`.dev.vars` was shared — treat any
   committed or pasted dev token/password as burned and replace it.

## 6. Rollback

If the Rust stack fails during or after rollout:

1. Point DNS / the reverse proxy back to the previous service or last known-good deployment.
2. Keep the Postgres/Valkey volumes intact for diagnosis; do not delete backups.
3. Notify the owner, record the time/reason, and inspect `dc logs` (or
   `docker compose --env-file .env.prod logs`) and `/api/ready` / `/api/latest`
   before attempting another rollout.
4. If data must be rolled back, restore the most recent validated backup into a
   fresh database (see section 4); samples taken after the backup remain available
   on the old volume for later inspection. If the host volume itself is lost,
   restore the dump from the offsite copy.
