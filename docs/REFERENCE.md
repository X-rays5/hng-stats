# Technical Reference

This document covers how HNG // STATS works under the hood: architecture, data collection, storage and retention, API, configuration, database roles, and backups.

- For local development and tests, see [DEVELOPMENT.md](DEVELOPMENT.md).
- For production deployment and operations, see [DEPLOYMENT.md](DEPLOYMENT.md).
- For screenshots and a product tour, see [SHOWCASE.md](SHOWCASE.md).

## Architecture and services

HNG // STATS runs as a single-host Docker Compose stack:

- **Backend:** Rust + axum + tokio + Diesel async + PostgreSQL 19 + Valkey
- **Frontend:** React + Vite + Tailwind v4 + shadcn-style Radix components + Recharts
- **Live updates:** Server-Sent Events (SSE) at `/api/events`
- **Serving:** one public nginx webserver container serves the SPA and proxies `/api/*` to the internal backend
- **Deployment:** Docker Compose, one public port (`8080:80`)
- **CI/CD:** GitHub Actions with multi-arch images, semantic-version releases, and nightly builds

```text
frontend  -> nginx :80 (published as 8080:80) -> SPA + /api reverse proxy
backend   -> axum :3000 (internal only)      -> collector + API + SSE + scheduler + backups
postgres  -> postgres:alpine (internal only)
valkey    -> valkey/valkey:latest (internal only)
```

Users can point their browser at `http://host:8080` directly, or place any TLS reverse proxy/tunnel in front. When using an external proxy, disable response buffering for `/api/events` and allow long-lived connections.

## What it collects

Every 5 minutes (configurable with `POLL_CRON`):

- **Settings discovery:** `SETTINGS_URL` (default `http://game.hng-group.com/settings.js`; change it for other deployments) discovers game gateways, chat server, file mirrors (`fs1`-`fs6`), tileserver, account service, and extra service hostnames. `GAME_SERVERS` and `IRC_SERVER` env vars override discovery.
- **Game gateways:** `QueryServerInfo` (online players, version, server time) and war catalogue (factions, victory points, battlefields, signups/roster, losses, command points, owned capitals).
- **Chat service:** total chat connections, channel count, and per-faction online counts from the active war's faction channels. `playersInWar` is derived from those faction war-channel counts because `QueryServerInfo.playersInWar` is no longer populated.
- **Action servers:** hosting centers via `SubscribeHostingCenterInfoView` + `MonitorLoadRequest` (free/busy/reserved slots, missions, players, queue/waiting aggregates deduplicated across hosting centers, sessions, auto-generated missions, currency averages/medians, army resources).
- **File mirrors and web services:** HTTP status, latency, and history.
- **Geo/ISP enrichment:** DNS-over-HTTPS + Cloudflare Radar API when `CLOUDFLARE_API_TOKEN` is set (primary), then `ipwho.is` over HTTPS, with `ip-api.com/batch` over HTTP as a last-resort fallback; results cached in Valkey.
- **Waiting queue fix:** `MonitorLoadResponse.waitingTimes` repeats queue entries per hosting center; the backend deduplicates queue dimensions and sums the max count per group instead of double-counting across centers.
- **Persistent game session:** the backend keeps the authenticated game TCP session open between polls, answers server keepalives, unsubscribes view subscriptions after each poll, and only re-authenticates if the session is lost or the war catalogue request fails.
- **War map:** static battlefield positions, capitals, and supplyline connections are embedded from the client `WarDatabase` layout; the collector joins the burner account to the active war when needed, subscribes to `subscribewarmapview`, and includes live `battlefieldstatus` control, `supplylinestatus` ownership, active battle markers (`battle` with map entity type 1), skirmishes on supply lines (`battle` with map entity type 3, including line position and excluded faction), and per-battle assault team counts plus live remaining army resource totals from `GetMissionDetailsResponse` (`assaultteams` / `armyresources`) in the latest snapshot (`warMap`).
- **Fun battle markers:** the War Map evaluates each side's live mission resources against the Battle Director / H&G Tools Fun Battle Calculator ticket criteria (18 tickets for 2-faction assault/skirmish, 12 for 3-way assault or infantry/para-only encounter; 12 infantry/para spawns per ticket, 10 recon/tank/plane spawns per ticket with crew/vehicle/pilot/aircraft matches; at least half the required tickets from infantry/paratroopers). Unfun engagements get dashed red rings on the map plus `UNFUN` badges and ticket summaries in the sidebar, hover tooltip, and battle modal. Airborne/grounded paratrooper splits and transport-plane caps are approximated because the API aggregates paratrooper resources.
- **Deployment advisor (POC):** a client-side-only, **infantry-focused** heuristic (`/advisor`) that ranks live battles and individual supply-line skirmishes from the same `/api/latest` `warMap` data. It uses remaining army resources, tier-level unit-vs-target counter weights, assault-team Warfund pool classes, flat participation/victory bonuses from `armyComposition.json`, resupply costs and an estimated consumption fraction for expected net WF/ROI, optional Veteran membership (x1.75 on p, v, and bounties), expected win probability from faction war win rate + equipment favor + defending/attacking side, morale entry/recovery values, and supply-network reachability from owned major cities. It also builds multi-AT distribution plans with marginal allocation, filters by opponent and engagement type, and stores the last-used settings in browser localStorage; ending and unreachable engagements are excluded. Calibration is focused mainly on Infantry economics; other classes use rougher class-based expected-KD/spawn-rate estimates. It adds no backend endpoint or extra API calls; scores are heuristic and not guaranteed payouts.

### Contract notes

- **Total online** = `QueryServerInfo.onlineplayers` (logged-in game clients).
- **Players in war** = total faction online across active war factions (derived from chat channel counts).
- **War signups** = war catalogue `playerCount` (signed-up/roster participants, not necessarily online).
- **Chat connections** = total chat service connections; stored in the API but no longer shown as a dashboard stat.

No individual/identifying player data is stored - only aggregate counts and server/game stats. If chat/war-channel counts cannot be retrieved for a poll, IRC-derived values (`playersInWar`, faction online counts, and the derived no-faction bucket) are stored/returned as null rather than zero.

## Storage and retention

- **Compact 5-minute telemetry** (`samples`, `monitor_samples`, `server_samples`) is retained according to `SAMPLE_RETENTION_DAYS` (`0` = unlimited, default).
- **Raw full JSON snapshots** (`sample_raw_snapshots`) are retained according to `RAW_SNAPSHOT_RETENTION_DAYS` (default `30`; the latest snapshot is always kept).
- **War-map history** is stored permanently and is not subject to raw snapshot retention: `war_map_latest` is updated on every poll, while `war_map_frames` stores a frame for each hour (60-minute buckets) and always preserves the first and last frame of each war.
- **Valkey** is a disposable cache and pub/sub layer and is not backed up.
- At the default settings, the database is estimated to grow by roughly 2.5-3 GB per year, excluding backups. The largest contributors are `server_samples` and permanent hourly war-map frames; the 30-day raw snapshot window stays around 300 MB.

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
| `/api/wars/map-history?warId=...` | GET | Permanent hourly war-map frames for a recorded war |
| `/api/events` | GET | SSE stream (`stats-updated` events; heartbeat) |
| `/api/refresh` | POST | Manual poll; **bearer token only** (`Authorization: Bearer <REFRESH_TOKEN>`); shared Valkey rate limit |
| `/api/metrics` | GET | Optional Prometheus text metrics when `PROMETHEUS_ENABLED=true` |
| `/api/config` | GET | Public runtime config (`pollCron`) used by the dynamic dashboard poll cadence |

`?token=` query auth was removed intentionally. Manual refresh while another poll is running returns `409`; exceeding the shared rate limit returns `429` (`REFRESH_RATE_LIMIT_PER_MINUTE`, default 10); if the Valkey rate limiter is unavailable refresh fails closed with `503`.

## Configuration

See `.env.example` for all variables. Important ones:

- `SETTINGS_URL` - configurable `settings.js` URL; custom URLs do not silently fall back to hardcoded hng-group endpoints.
- `DATABASE_URL` / `MIGRATE_DATABASE_URL` - runtime app role / migration owner role.
- `VALKEY_URL` - Valkey connection string.
- `HNG_USER`, `HNG_PASS`, `REFRESH_TOKEN` - burner game account + refresh bearer token.
- `CLOUDFLARE_API_TOKEN` - optional Cloudflare API token with `Radar Read` permission; preferred geo/ISP lookup source.
- `POLL_CRON`, `FETCH_ON_STARTUP`, `POLLER_ENABLED` - polling schedule/behavior.
- `SAMPLE_RETENTION_DAYS` - retention for compact 5-minute telemetry tables (`0` = unlimited, default).
- `RAW_SNAPSHOT_RETENTION_DAYS` - retention for raw full JSON snapshots (`0` = unlimited, default `30`; latest snapshot is always kept).
- `BACKUP_*` - local disk backup job.
- `ALERT_WEBHOOK_URL` - optional alert webhook for failed polls/backups.
- `PROMETHEUS_ENABLED` - expose `/api/metrics` when true.
- `REFRESH_RATE_LIMIT_PER_MINUTE` - shared Valkey refresh limit (default 10).
- `ALLOWED_ORIGIN`, `RUST_LOG`, `PORT` (default `3000`), `TZ=UTC`.

## Database roles

The backend provisions the runtime role automatically on startup, so a Compose + `.env` deployment needs no external init script:

- `hng_migrate` (schema owner, runs embedded migrations from `MIGRATE_DATABASE_URL`)
- `hng_app` (runtime DML/read only via `DATABASE_URL`; created/updated by the backend with DML grants; also used by backups)

See [DEPLOYMENT.md](DEPLOYMENT.md) for role grants, secret rotation, and restore considerations.

## Backups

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
- External host-level tooling is responsible for copying/snapshotting the `backup_data` volume offsite; no S3/offsite upload is built into the backend
- Valkey is cache only and is not backed up

See [DEPLOYMENT.md](DEPLOYMENT.md) for restore drills, offsite backup guidance, and free-space checks.
