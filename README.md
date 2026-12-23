# HNG // STATS

Heroes & Generals telemetry dashboard for the community revival server.

![HNG // STATS dashboard overview](docs/screenshots/overview.png)

- **Backend:** Rust + axum + tokio + Diesel async + PostgreSQL 19 + Valkey
- **Frontend:** React + Vite + Tailwind v4 + shadcn-style Radix components + Recharts
- **Live updates:** Server-Sent Events (SSE) at `/api/events`
- **Serving:** one public nginx webserver container serves the SPA and proxies `/api/*` to the internal backend
- **Deployment:** Docker Compose, one public port (`8080:80`)
- **CI/CD:** GitHub Actions with multi-arch images, semantic-version releases, and nightly builds

## Services

```text
frontend  -> nginx :80 (published as 8080:80) -> SPA + /api reverse proxy
backend   -> axum :3000 (internal only)      -> collector + API + SSE + scheduler + backups
postgres  -> postgres:alpine (internal only)
valkey    -> valkey/valkey:latest (internal only)
```

Users can point their browser at `http://host:8080` directly, or place any TLS reverse proxy/tunnel in front. When using an external proxy, disable response buffering for `/api/events` and allow long-lived connections.

## What it collects

Every 5 minutes (configurable with `POLL_CRON`):

- **Settings discovery:** `SETTINGS_URL` (default `http://game.hng-group.com/settings.js`; change it for other deployments) discovers game gateways, chat server, file mirrors (`fs1`–`fs6`), tileserver, account service, and extra service hostnames. `GAME_SERVERS` and `IRC_SERVER` env vars override discovery.
- **Game gateways:** `QueryServerInfo` (online players, version, server time) and war catalogue (factions, victory points, battlefields, signups/roster, losses, command points, owned capitals).
- **Chat service:** total chat connections, channel count, and per-faction online counts from the active war's faction channels. `playersInWar` is derived from those faction war-channel counts because `QueryServerInfo.playersInWar` is no longer populated.
- **Action servers:** hosting centers via `SubscribeHostingCenterInfoView` + `MonitorLoadRequest` (free/busy/reserved slots, missions, players, queue/waiting aggregates deduplicated across hosting centers, sessions, auto-generated missions, currency averages/medians, army resources).
- **File mirrors and web services:** HTTP status, latency, and history.
- **Geo/ISP enrichment:** DNS-over-HTTPS + `ip-api.com/batch` (fallback `ipwho.is`) cached in Valkey.
- **Waiting queue fix:** `MonitorLoadResponse.waitingTimes` repeats queue entries per hosting center; the backend deduplicates queue dimensions and sums the max count per group instead of double-counting across centers.
- **Persistent game session:** the backend keeps the authenticated game TCP session open between polls, answers server keepalives, unsubscribes view subscriptions after each poll, and only re-authenticates if the session is lost or the war catalogue request fails.
- **War map:** static battlefield positions, capitals, and supplyline connections are embedded from the client `WarDatabase` layout; the collector joins the burner account to the active war when needed, subscribes to `subscribewarmapview`, and includes live `battlefieldstatus` control, `supplylinestatus` ownership, and active battle markers in the latest snapshot (`warMap`).

Contract notes:

- **Total online** = `QueryServerInfo.onlineplayers` (logged-in game clients).
- **Players in war** = total faction online across active war factions (derived from chat channel counts).
- **War signups** = war catalogue `playerCount` (signed-up/roster participants, not necessarily online).
- **Chat connections** = total chat service connections; stored in the API but no longer shown as a dashboard stat.

No individual/identifying player data is stored - only aggregate counts and server/game stats. If chat/war-channel counts cannot be retrieved for a poll, IRC-derived values (`playersInWar`, faction online counts, and the derived no-faction bucket) are stored/returned as null rather than zero.

## Features

- **Overview** tab: live KPIs including in-match/in-launcher counts and peak players for the selected period, active players, faction online, faction war signups, battlefields.
- **War** tab: live interactive war map with scroll-wheel zoom, drag pan, zoom controls, fullscreen mode for the entire map + sidebar widget, hover tooltips for all cities, pulsing/rotating battle markers, faction-controlled Voronoi territory with empty-gap coverage, every battlefield city and supplyline connection drawn, and capitals rendered from the client WarDatabase layout + live `subscribewarmapview` status; faction snapshot with win rate, signup/victory/battlefield trends, casualties, command points, per-war evolution charts plus an hourly-resolution war map playback history (permanent first/latest frame storage), army resources grouped by category (General excluded as non-deployable), and war army totals.
- **Activity** tab: sessions, deduplicated waiting queue, wait times, action capacity/utilisation, missions, server-created missions, monitor wars.
- **Currency** tab: gold, credits, and warfunds average/median current balances and balance history charts.
- **Servers** tab: single filterable status table (`All`, `Game`, `Chat`, `File`, `Action`, `Web`), uptime/latency charts, country distribution, ISP, HTTP status history, gateway versions/clock offsets.
- **UX:** URL tab routes (`/overview`, `/war`, `/activity`, `/currency`, `/servers`), system theme detection + manual override, SSE live invalidation with polling fallback, lazy-loaded tabs/Recharts, error boundary.

## API

| Endpoint | Method | Description |
|---|---|---|
| `/api/health` | GET | Liveness check |
| `/api/ready` | GET | Readiness: Postgres hard requirement, Valkey reported as degraded if unavailable |
| `/api/latest` | GET | Latest snapshot JSON or `null` (Valkey cached, falls back to Postgres) |
| `/api/history?hours=24` | GET | Downsampled numeric history; supports `from`/`to` epoch ms, max 720 hours |
| `/api/status/latest` | GET | Latest per-server status, overall status, summary counts |
| `/api/status/history?hours=24&address=...` | GET | Per-server status/latency history |
| `/api/status/trends?hours=24` | GET | Aggregated uptime/latency buckets by category + per-server summaries/HTTP status counts |
| `/api/wars` | GET | Recorded war list with names, wartime, first/last seen, sample counts |
| `/api/wars/history?warId=...` | GET | Full observed evolution series for a recorded war |
| `/api/events` | GET | SSE stream (`stats-updated` events; heartbeat) |
| `/api/refresh` | POST | Manual poll; **bearer token only** (`Authorization: Bearer <REFRESH_TOKEN>`); shared Valkey rate limit |
| `/api/metrics` | GET | Optional Prometheus text metrics when `PROMETHEUS_ENABLED=true` |
| `/api/config` | GET | Public runtime config (`pollCron`) used for the dynamic dashboard poll cadence |

`?token=` query auth was removed intentionally. Manual refresh while another poll is running returns `409`; exceeding the shared rate limit returns `429` (`REFRESH_RATE_LIMIT_PER_MINUTE`, default 10); if the Valkey rate limiter is unavailable refresh fails closed with `503`.

## Local development

Prerequisites: Rust toolchain (edition 2024), Node LTS + npm, Docker Compose (recommended for Postgres/Valkey).

```powershell
# frontend
cd frontend
npm ci
npm run dev        # proxies /api to http://localhost:3000

# backend
cd backend
cp ../.env.example ../.env   # fill in values
cargo run
```

Backend tests:

```powershell
cd backend
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
# live protocol smoke test (requires HNG_USER/HNG_PASS in env):
cargo test live_collect_smoke -- --ignored --nocapture
```

Frontend checks:

```powershell
cd frontend
npm run typecheck
npm run build
```

### Updating the static war map layout

`frontend/src/data/warMap.json` is generated offline from the H&G client's `WarDatabase` binary tables (`battlefield`, `capital`, `accesspoint`, and `supplyline`). It needs access to the game install's `WarDatabase` files, not a live game account.

After a game update, regenerate it from the updated client data:

```powershell
node scripts/update-warmap.mjs "D:\Games\HnG\WarDatabase"
# verify the committed file matches the supplied WarDatabase:
node scripts/update-warmap.mjs "D:\Games\HnG\WarDatabase" --check
```

The map background images (`frontend/public/warmap-background.webp` and `warmap-water.webp`) are separate client-derived assets and are not regenerated by this script.

## Docker Compose deployment

1. Copy `.env.example` to `.env` and fill in required values (`POSTGRES_PASSWORD`, `HNG_APP_PASSWORD`, `HNG_USER`, `HNG_PASS`, `REFRESH_TOKEN`).
2. Optional: set `SETTINGS_URL` for a non-default server, `BACKUP_ENABLED`, `BACKUP_CRON`, `ALERT_WEBHOOK_URL`, etc.
3. Start:

```bash
docker compose up -d --build
```

4. Open `http://localhost:8080` (or put a TLS reverse proxy in front).

The frontend container is the single public webserver. Backend, Postgres, and Valkey are internal to the compose network.

### Database roles

The backend provisions the runtime role automatically on startup, so a Compose + `.env` deployment needs no external init script:

- `hng_migrate` (schema owner, runs embedded migrations from `MIGRATE_DATABASE_URL`)
- `hng_app` (runtime DML/read only via `DATABASE_URL`; created/updated by the backend with DML grants; also used by backups)

See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for the full deployment, soak, backup/restore, secret rotation, cutover, and rollback runbook.

### Backups

Backups are **local disk only**, written into the `backup_data` volume mounted at `/backups`:

```env
BACKUP_ENABLED=true
BACKUP_CRON=0 0 3 * * *
BACKUP_RETENTION_DAYS=7
```

- Uses `pg_dump --format=custom --no-owner --no-privileges`
- Atomic temp file + rename, mode `0600`, validated with `pg_restore --list`
- Advisory lock prevents overlapping/fleet-wide duplicate backups
- Retention pruning only touches `hng-stats-*.dump` and keeps the newest dump
- Manual run: `docker compose exec backend hng-stats backup-once`
- External host-level tooling is responsible for copying/snapshotting the `backup_data` volume offsite; no S3/offsite upload is built into the backend.
- Valkey is cache only and is not backed up.

## End-to-end tests

`bash scripts/e2e-compose.sh` builds and starts the compose stack with a deliberately
unreachable `SETTINGS_URL` (so no live game credentials are required) and verifies:

- frontend SPA routes and `/api` proxy through nginx
- migrations + startup error-snapshot polling
- refresh auth (`403` without bearer)
- SSE event through nginx on manual refresh
- Valkey outage fallback (reads still served from Postgres)
- local disk backup creation, `pg_restore --list` validation, and restore into a scratch database
- Postgres outage readiness failure (`/api/ready` returns `503`)

`bash scripts/soak-compose.sh` is a read-only health/polling soak checker for a
running stack (`REQUIRE_LIVE=true` for production cutover verification; see
`docs/DEPLOYMENT.md`).

## Configuration

See `.env.example` for all variables. Important ones:

- `SETTINGS_URL` — configurable settings.js URL; custom URLs do not silently fall back to hardcoded hng-group endpoints.
- `DATABASE_URL` / `MIGRATE_DATABASE_URL` — runtime app role / migration owner role.
- `VALKEY_URL` — Valkey connection string.
- `HNG_USER`, `HNG_PASS`, `REFRESH_TOKEN` — burner game account + refresh bearer token.
- `POLL_CRON`, `FETCH_ON_STARTUP`, `POLLER_ENABLED` - polling schedule/behavior.
- `SAMPLE_RETENTION_DAYS` - retention for compact 5-minute telemetry tables (`0` = unlimited, default).
- `RAW_SNAPSHOT_RETENTION_DAYS` - retention for raw full JSON snapshots (`0` = unlimited, default `30`; latest snapshot is always kept).
- `BACKUP_*` - local disk backup job.
- `ALERT_WEBHOOK_URL` — optional alert webhook for failed polls/backups.
- `PROMETHEUS_ENABLED` — expose `/api/metrics` when true.
- `REFRESH_RATE_LIMIT_PER_MINUTE` — shared Valkey refresh limit (default 10).
- `ALLOWED_ORIGIN`, `RUST_LOG`, `PORT` (default `3000`), `TZ=UTC`.

## CI/CD

- `.github/workflows/ci.yml` - Rust fmt/clippy/tests, frontend typecheck/build, Docker build validation, compose config validation, and compose e2e/failure-injection tests.
- `.github/workflows/diesel-test.yml` — Postgres service migration run → revert → re-run.
- `.github/workflows/build-and-release.yml` - on `v*` tags builds/pushes multi-arch (`linux/amd64`, `linux/arm64`) images for `ghcr.io/x-rays5/hng-stats-backend` and `ghcr.io/x-rays5/hng-stats-frontend` with the pushed semver tag plus derived `vMAJOR.MINOR`, `vMAJOR`, and `latest` tags, and creates a GitHub Release. Each component is built sequentially for `linux/amd64` then `linux/arm64` (and components are built one at a time, not in parallel) and pushed by digest first; semver/`latest` tags and the GitHub Release are applied only after all builds succeed. Prerelease tags do not move `latest`. Nightly schedule builds `nightly` + `{version}-nightly-YYYYMMDD` when commits exist since the last nightly. Third-party Actions are pinned to commit SHAs and jobs use least-privilege permissions.
- GHCR packages are intended to be public. Container images are built on Alpine bases.
- CI caches Rust build artifacts (`Swatinem/rust-cache`), npm downloads, Diesel CLI, and BuildKit/GHA Docker layers across CI and release builds; Dockerfiles keep cargo-chef/npm dependency layers cacheable.

## Project layout

```text
backend/                  Rust axum backend + Diesel migrations + proto + fixtures
frontend/                 React/Vite SPA + nginx config
postgres/                 Reserved for database-related files
docs/rust-migration-plan.md
docs/DEPLOYMENT.md        Deploy, soak, backup/restore, cutover/rollback runbook
scripts/e2e-compose.sh    Compose e2e + failure-injection test
scripts/soak-compose.sh   Read-only soak checker
docker-compose.yml
.github/workflows/
```

Cloudflare Worker/D1/KV config has been removed; Cloudflare deployment remains available in git history.
