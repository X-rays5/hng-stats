# Technical Reference

This document covers how HNG // STATS works under the hood: architecture, data collection, storage and retention, API, configuration, database roles, and backups.

- For local development and tests, see [DEVELOPMENT.md](DEVELOPMENT.md).
- For production deployment and operations, see [DEPLOYMENT.md](DEPLOYMENT.md).
- For screenshots and a product tour, see [SHOWCASE.md](SHOWCASE.md).

## Architecture and services

HNG // STATS runs as a single-host Docker Compose stack:

- **Backend:** Rust 1.91 + axum + tokio + Diesel async + PostgreSQL 19 + Valkey 9
- **Frontend:** React + Vite + Tailwind v4 + shadcn-style Radix components + Recharts (Node 24 build, nginx 1.29 runtime)
- **Live updates:** Server-Sent Events (SSE) at `/api/events`
- **Serving:** one nginx webserver container (unprivileged, listens on 8080) serves the SPA and proxies `/api/*` to the internal backend, with CSP and security headers
- **Deployment:** Docker Compose; frontend published on `127.0.0.1:8080` by default (`HOST_BIND_IP` / `FRONTEND_PORT` override) behind a TLS reverse proxy
- **Networks:** Postgres/Valkey on an isolated `internal` Docker network (no egress, no published ports); backend dual-homed on `internal` + `app`; frontend only on `app`
- **CI/CD:** GitHub Actions with multi-arch images, CI-gated semantic-version releases, and nightly builds

```text
frontend  -> nginx :8080 (published as 127.0.0.1:8080 by default) -> SPA + /api reverse proxy
backend   -> axum :3000 (app/internal only)  -> collector + API + SSE + scheduler + backups
postgres  -> postgres:19-alpine (internal only)
valkey    -> valkey/valkey:9-alpine (internal only)
```

Locally you can point a browser at `http://localhost:8080`. For public hosts, place a TLS reverse proxy/tunnel in front: the container serves plain HTTP and Web Push requires HTTPS outside localhost. When using an external proxy, disable response buffering for `/api/events` and allow long-lived connections. nginx adds CSP, `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`, and `Permissions-Policy` via `frontend/security-headers.conf` (included in every location that sets `add_header`). The backend healthcheck (`hng-stats healthcheck`) probes `/api/ready` so a Postgres outage marks it unhealthy.

## What it collects

Collection follows the Flash client's push subscriptions. A single live collector keeps the authenticated game TCP session open and handles server pushes and keepalives continuously:

- **Initial and fallback pull:** at startup (or after reconnect) the collector performs a full pull. Every `LIVE_FALLBACK_SECONDS` (default 300) it runs a fallback full pull to refresh pull-only data and catch any missed state, even if the server sent no push updates. The Flash client updates the war catalogue hourly while a missing-data timer polls every 60 seconds; this backend keeps the 5-minute fallback cadence, which covers catalogue, monitor, chat, probes, and geo enrichment.
- **Push subscriptions:** the collector subscribes to the same views as the Flash client and applies `KeyValueChangeSet` `set`/`delete` entries immediately:
  - `subscribewarmapview` - live `battlefieldstatus` control, `supplylinestatus` ownership, `battle` markers (active battlefield battles with map entity type 1 and supply-line skirmishes with map entity type 3, including line position and excluded faction), and the `war` table (including `begintime`, `endtime`, and `daycycletimescale`) to detect war transitions and the in-game war clock. The server also pushes `faction`, `missionresource`, `accesspointstatus`, `air_commandnode_base`, and `transport_commandnode_segment` tables on this view; unused tables are ignored.
  - `subscriberesourceview` - `armyresource` and faction resource queue/production changes. A debounced `MonitorLoadRequest` pull refreshes aggregate army resources and other monitor fields when resource pushes arrive.
  - `SubscribeHostingCenterInfoView` - live hosting-center directory changes; the action-server list in the snapshot is rebuilt immediately and ping/monitor details are refreshed on the fallback pull.
- **Battle and skirmish details:** `GetMissionDetailsResponse` (`assaultteams` / `armyresources`, players, and action-game status) is pulled for every active battle and skirmish every `WAR_DETAILS_INTERVAL_SECONDS` (default 10 seconds, matching the Flash client's selected-battle details timer, which runs every 10 one-second ticks). Map changes that add or remove engagements trigger an immediate details refresh.
- **Settings discovery:** `SETTINGS_URL` (default `http://game.hng-group.com/settings.js`; change it for other deployments) discovers game gateways, chat server, file mirrors (`fs1`-`fs6`), tileserver, account service, extra service hostnames, and the `uniqueversionfilename` manifest. `GAME_SERVERS` and `IRC_SERVER` env vars override discovery.
- **Game gateways:** `QueryServerInfo` (online players, version, server time) and war catalogue (factions, victory points, battlefields, signups/roster, losses, command points, owned capitals).
- **Chat service:** TCP connectivity/latency probe of the chat server only. The probe does not send game-session credentials over the server's plain-text IRC protocol, so IRC user/channel counts are not collected; per-faction online counts come from the game monitor's active-war factions (template `0` = no war faction is excluded). `playersInWar` is derived from those faction online counts because `QueryServerInfo.playersInWar` is no longer populated.
- **Action servers:** hosting centers via the pushed `HostingCenterInfo` table plus `MonitorLoadRequest` (free/busy/reserved slots, missions, players, queue/waiting aggregates deduplicated across hosting centers, sessions, auto-generated missions, currency averages/medians for currently online players, army resources).
- **File mirrors and web services:** HTTP status, latency, and history.
- **Geo/ISP enrichment:** DNS-over-HTTPS + Cloudflare Radar API when `CLOUDFLARE_API_TOKEN` is set (primary), then `ipwho.is` over HTTPS, with `ip-api.com/batch` over HTTP as a last-resort fallback; results cached in Valkey.
- **Waiting queue fix:** `MonitorLoadResponse.waitingTimes` repeats queue entries per hosting center; the backend deduplicates queue dimensions and sums the max count per group instead of double-counting across centers.
- **War map:** static battlefield positions, capitals, supplyline connections (including access-point template/abbr mappings per line), and army composition templates are parsed from the client `WarDatabase` tables. The backend fetches them at startup and hourly from the hashed `WarDatabase` files on the game file servers listed in `settings.js` (version manifest -> `WarDatabase` file list -> SHA-256/size-verified table downloads), plus the English game text file (`HnG_Strategy_en.xml`) from the `Flash_Resources` manifest for assault-team names/descriptions. It caches the JSON payload in Valkey (`hng-stats:wardata:v3`, 7-day TTL, refreshed on success), and serves it at `/api/wardata`; the frontend loads this payload before rendering, and `/api/wardata` returns `503` until initial data is available. The collector joins the burner account to the active war, subscribes to `subscribewarmapview`, and updates `warMap` in the live snapshot from pushed table changes plus battle/skirmish details. Battle and skirmish entries include `lines` on battles grouped by mission access-point template ID (`1234567890` is the defender objective pool), with per-line faction AT/resource counts, plus raw `start` / `activationTimeStamp` battle-table timestamps and parsed `startTimeMs` / `activationTimeMs` epoch values; owner/player ID field 4 on mission assault teams is reserved and never decoded or stored. The battle modal can enable background Web Push notifications plus a Web Audio ping for a specific battle; the backend push worker watches the active war map for transitions into ending (`actionGames[].ending`) and ended (removed from active battles), sends VAPID-signed encrypted pushes, and removes subscriptions after the ended alert. The War Map also has an auto-alerts option that subscribes every battle becoming active while the tab is open; browser subscriptions/watches are stored in localStorage (`hng-stats-battle-alerts`, `hng-stats-battle-auto-alerts`) and server subscriptions in `push_subscriptions`. While subscribed it also answers server keepalives; the session is re-authenticated if it is lost or requests fail.
- **Fun battle markers:** the War Map evaluates each side's live mission resources against the Battle Director / H&G Tools Fun Battle Calculator ticket criteria (18 tickets for 2-faction assault/skirmish, 12 for 3-way assault or infantry/para-only encounter; 12 infantry/para spawns per ticket, 10 recon/tank/plane spawns per ticket with crew/vehicle/pilot/aircraft matches; at least half the required tickets from infantry/paratroopers). Unfun engagements get dashed red rings on the map plus `UNFUN` badges and ticket summaries in the sidebar, hover tooltip, and battle modal. Airborne/grounded paratrooper splits and transport-plane caps are approximated because the API aggregates paratrooper resources. For every battle and skirmish the sidebar, hover tooltip, and modal also show an Auto-Resolver projection: each side's remaining resources weighted by per-unit Warfund resupply costs derived dynamically from `wardata.assaultTeams.teams` (`soldierResupplyRate` for personnel categories, `vehicleResupplyRate` for vehicles/aircraft), with no hardcoded fallback values (missing data raises an error), plus the projected winner, share, and margin. Fun (all-sides-fun) battles and skirmishes not running on an action server show a live AR countdown anchored to `activationTimeMs`: battles first spend up to 10 minutes in "battle is getting ready", then the separate "battle is starting" phase of 6h 10m 30s runs before AR resolves, so the AR deadline is `activationTimeMs + 6h 10m 30s` (the getting-ready 10 minutes is not part of that 6h 10m 30s delay).
- **Assault teams catalogue:** `/assault-teams` is a game-file-driven reference page for every assault-team type in the `WarDatabase`, grouped across factions because the base templates are shared (20 deployable types / 60 faction templates, plus 3 HQ/commander/reserve support node types / 9 templates). It shows localized names and descriptions from `HnG_Strategy_en.xml`, branch/pool class, level, speed, vision, command points, attack/transport radii, personnel (S) and vehicle (V) counts, army-resource and personnel composition, upgrade parent/child links, airborne/ground counterparts, and raw `commandnodetemplate` fields. Buy prices and full-resupply costs (Gold and Warfunds) come directly from the game's `Pricing` table (`commandnodetemplate`, `reinforceSoldier`, `reinforceVehicle` rows) using the template's personnel/vehicle counts, with the per-soldier/per-vehicle rates shown as well. It also includes the `AssaultTeamLevel` XP thresholds and instant-buy prices from `Pricing`, plus all `armyresourcecategory` definitions. No separate API call is needed: the data is part of `/api/wardata` under `assaultTeams`.
- **Weapons and vehicles armory:** `/weapons` and `/vehicles` are a separate game-file-driven armory served by `/api/armory` (not part of war data). A dedicated refresher fetches the `weapontemplate`, `ammotemplate`, `weaponAmmoMapping`, `WeaponModifierTemplate`, `WeaponModMapping`, `WeaponModCategory`, `weaponslotcategory`, `vehicletemplate`, `VehicleWeaponSlot`, `vehicleupgradetemplate`, `VehicleUpgradeSlot`, `factiontemplate`, `Pricing`, `combatbadgetemplate`, and `combatbadgetype` tables from the hashed `WarDatabase` files plus `HnG_Strategy_en.xml` for localized titles/descriptions, caches the payload in Valkey (`hng-stats:armory:v3`, 7-day TTL, refreshed hourly), and serves it with ETag/gzip/503 semantics like `/api/wardata`. The weapons page covers infantry weapons and equipment with usable ammo types, barrel/internal/sight/trigger modifications, Gold/Credit purchase and repair prices, raw template stats, and a client-side calculator for damage, damage per magazine, DPS, hits-to-kill, TTK, armor damage/DPS, armor penetration, recoil, sway, range, wear/cost per magazine, field maintenance, recoil spray patterns over one magazine, and bullet drop at range, including target hit location (torso/head/arms/legs), badge multipliers from the game's `combatbadgetemplate` table (Heavy Set, Fast Reload, Iron Fist / Infantry First, Grenadier), and a cone-of-fire toggle that defaults to off because cone of fire is currently disabled in-game. The vehicles page covers tanks, planes, recon, transports, anti-air, and civilian vehicles with durability/mobility stats, mounted weapons and ammo, upgrades, purchase/repair prices, a mounted-weapon calculator with hit location and vehicle badge multipliers (Heavy Set, Gunner, Iron Fist / Infantry First, Grenadier), recoil pattern and bullet-drop charts, and raw-damage falloff curves (no TTK/hits-to-kill for vehicle weapons). No local game install or image rebuild is needed when the game updates.
- **Deployment advisor (POC):** a client-side-only, **infantry-focused** heuristic (`/advisor`) that ranks live battles and individual supply-line skirmishes from the same `/api/latest` `warMap` data. It uses remaining army resources, tier-level unit-vs-target counter weights, assault-team Warfund pool classes, flat participation/victory bonuses from the wardata army composition templates, resupply costs and an estimated consumption fraction for expected net WF/ROI, optional Veteran membership (x1.75 on p, v, and bounties), expected win probability from faction war win rate + equipment favor + defending/attacking side, morale entry/recovery values, and ground supply-network reachability from owned major cities (towns with an active battle still accept reinforcements but cannot relay supply or launch attacks). Flying units skip the supply-network filter because they can reach encircled battlefields from airfields, and all air-role units are excluded from supply-line skirmishes. It also builds multi-AT distribution plans with marginal allocation, filters by opponent and engagement type, stores the last-used settings and local deployment commitments in browser localStorage (one combined entry per city, with any AT type addable manually and a manual AT count per type), and projects committed ATs above the manual per-unit-type AT count into the battle pool immediately as if already sent (no automatic matching; using the updated pool/share and still allowing recommendations for more ATs). For assault battles, expanded rows show the per-access-point line breakdown from mission details (which AT types/counts are on each existing line into the town) and recommend up to two existing friendly attack lines whose next-AT share is within 65% of the best available line (preferring smaller friendly pools then fewer friendly ATs; quiet lines with no friendly ATs are never suggested because joining one would open a new line). Lines can be excluded per battle instance and whole battles can be excluded per war, both persisted in browser storage, ignored by rankings/plans until re-enabled, and restorable from the Excluded battles panel; air-role units cannot choose specific lines and are assigned randomly, so line advice is hidden for them; ending and unreachable ground engagements are excluded. Calibration is focused mainly on Infantry economics; other classes use rougher class-based expected-KD/spawn-rate estimates. Its UI uses War-style sub-tabs (`/advisor/board`, `/advisor/commitments`, `/advisor/manual`): the Assault Board combines the Distribution Plan summary and Planned-only filter with the ranked battle list (planned rows carry their line, pool shift, captured share, net WF, and morale cost), Commitments holds the combined city entries, and Field Manual holds the Unit Counter Profile, Score Model, and Tag Legend. Score focus is fixed to Warfund farm (75/15/10). It uses the shared wardata loaded once from `/api/wardata` and adds no advisor-specific API calls; scores are heuristic and not guaranteed payouts.

### Contract notes

- **Total online** = `QueryServerInfo.onlineplayers` (logged-in game clients).
- **Players in war** = total faction online across active war factions (from the game monitor).
- **War signups** = war catalogue `playerCount` (signed-up/roster participants, not necessarily online).
- **Chat connections** = not collected (plain-text IRC credentials are not sent); chat server health is TCP connectivity/latency only.

No individual/identifying player data is stored - only aggregate counts and server/game stats. If monitor faction counts cannot be retrieved for a poll, affected values (`playersInWar`, faction online counts, and the derived no-faction bucket) are stored/returned as null rather than zero. The frontend includes the cookieless Cloudflare Web Analytics beacon (`static.cloudflareinsights.com/beacon.min.js`) for site page-view/performance metrics; application telemetry itself remains aggregate-only.

## Storage and retention

- **Live state in Valkey:** every push update, details refresh, monitor refresh, and fallback pull updates the latest snapshot in Valkey (`hng-stats:latest:v1`) and publishes an SSE update. API requests read Valkey first; PostgreSQL is only read when Valkey has no cached data (for example during a Valkey outage or after cache expiration).
- **Write-through to PostgreSQL:** the live snapshot is written to PostgreSQL at most once per `DB_WRITE_INTERVAL_SECONDS` (default 300, matching the previous 5-minute cadence), plus immediately on startup and manual refresh. The write interval also controls the compact telemetry sample cadence.
- **Compact 5-minute telemetry** (`samples`, `monitor_samples`, `server_samples`) is retained according to `SAMPLE_RETENTION_DAYS` (`0` = unlimited, default).
- **Raw full JSON snapshots** (`sample_raw_snapshots`) are retained according to `RAW_SNAPSHOT_RETENTION_DAYS` (default `30`; the latest snapshot is always kept).
- **War-map history (first hour at 5-minute resolution, hourly after)** is stored permanently and is not subject to raw snapshot retention. The live collector writes the first frame of a newly observed war immediately, updates `war_map_latest` on every write-through, persists the previous war's final live frame when a war transition is detected from the pushed `war` table or a catalogue refresh, and flushes the current snapshot on graceful shutdown. `war_map_frames` stores a frame every 5 minutes during the first hour of the war (using the in-game war clock derived from `begintime`, `endtime`, and `daycycletimescale`; falling back to the observation window when metadata is unavailable) and one frame per hourly bucket afterward, while history merges the latest frame, so the first and last observed frames of each war are preserved.
- **Valkey** is a disposable cache and pub/sub layer and is not backed up.
- At the default settings, the database is estimated to grow by roughly 2.5-3 GB per year, excluding backups. The largest contributors are `server_samples` and permanent hourly war-map frames; the 30-day raw snapshot window stays around 300 MB.

## API

| Endpoint | Method | Description |
|---|---|---|
| `/api/health` | GET | Liveness check |
| `/api/ready` | GET | Readiness: Postgres hard requirement, Valkey reported as degraded if unavailable |
| `/api/latest` | GET | Latest live snapshot JSON or `null` (Valkey first, Postgres fallback only when Valkey has no cached snapshot) |
| `/api/history?hours=24` | GET | Downsampled numeric history; supports `from`/`to` epoch ms, max 720 hours, and optional `warId` to scope rows to one war |
| `/api/status/latest` | GET | Latest per-server status, overall status, summary counts |
| `/api/status/history?hours=24&address=...` | GET | Per-server status/latency history |
| `/api/status/trends?hours=24` | GET | Aggregated uptime/latency buckets by category + per-server summaries/HTTP status counts |
| `/api/wars` | GET | Recorded war list with names, wartime, first/last seen, sample counts |
| `/api/wars/history?warId=...` | GET | Full observed evolution series for a recorded war |
| `/api/wars/map-history?warId=...` | GET | Permanent hourly war-map frames for a recorded war |
| `/api/events` | GET | SSE stream (`stats-updated` events with `kind: "live"` for latest-snapshot updates or `kind: "snapshot"` for DB write-through/full resync; heartbeat) |
| `/api/refresh` | POST | Trigger an immediate live pull + write-through; **bearer token only** (`Authorization: Bearer <REFRESH_TOKEN>`); shared Valkey rate limit |
| `/api/metrics` | GET | Optional Prometheus text metrics when `PROMETHEUS_ENABLED=true` |
| `/api/config` | GET | Client range config (`maxRangeDays`, `historyFrom`, `historyTo`) |
| `/api/wardata` | GET | War map layout, army composition, and assault-team catalogue parsed from the client `WarDatabase` plus English localization (auto-refreshed from game file servers, Valkey-cached, ETag, gzip; 503 until loaded) |
| `/api/armory` | GET | Weapons, ammunition, modifications, vehicles, mounted weapons/upgrades, and badge multipliers parsed from the client `WarDatabase` and `Pricing` tables plus English localization (separate auto-refresh, Valkey cache `hng-stats:armory:v3`, ETag, gzip; 503 until loaded) |
| `/api/push/config` | GET | Web Push availability + VAPID public key for browser subscriptions |
| `/api/push/subscribe` | POST / DELETE | Add/update or remove a per-battle Web Push subscription (JSON endpoint + keys + `battlefieldId`/`battlefieldName`) |

`?token=` query auth was removed intentionally. With the live collector enabled, `/api/refresh` triggers an immediate live full pull and write-through; if the live collector is disabled it falls back to the legacy full poll. Manual refresh while another poll is running returns `409`; exceeding the shared rate limit returns `429` (`REFRESH_RATE_LIMIT_PER_MINUTE`, default 10); if the Valkey rate limiter is unavailable refresh fails closed with `503`.

## Configuration

See `.env.example` for all variables. Important ones:

- `SETTINGS_URL` - configurable `settings.js` URL; custom URLs do not silently fall back to hardcoded hng-group endpoints.
- `DATABASE_URL` / `MIGRATE_DATABASE_URL` - runtime app role / migration owner role (the Compose `migrate` service uses the owner role; the long-running backend only receives `DATABASE_URL`).
- `VALKEY_URL` - Valkey connection string.
- `HNG_USER`, `HNG_PASS`, `REFRESH_TOKEN` - burner game account + refresh bearer token.
- `CLOUDFLARE_API_TOKEN` - optional Cloudflare API token with `Radar Read` permission; preferred geo/ISP lookup source.
- `LIVE_FALLBACK_SECONDS` - initial/fallback full pull interval for the live collector (default `300`; push updates still apply immediately).
- `WAR_DETAILS_INTERVAL_SECONDS` - battle/skirmish details refresh interval (default `10`, matching the Flash client).
- `DB_WRITE_INTERVAL_SECONDS` - minimum interval between live snapshot write-throughs to PostgreSQL (default `300`; startup and manual refresh write immediately).
- `FETCH_ON_STARTUP`, `POLLER_ENABLED` - live collector startup and enable/disable behavior. The live collector uses the interval settings above; `POLL_CRON` is no longer referenced by Compose, `.env.example`, or docs (the backend config still accepts it but does not schedule collection with it).
- `SAMPLE_RETENTION_DAYS` - retention for compact 5-minute telemetry tables (`0` = unlimited, default).
- `RAW_SNAPSHOT_RETENTION_DAYS` - retention for raw full JSON snapshots (`0` = unlimited, default `30`; latest snapshot is always kept).
- `BACKUP_*` - local disk backup job (atomic dumps in the `backup_data` volume at `/backups`; copy offsite with host tooling as described in [DEPLOYMENT.md](DEPLOYMENT.md)).
- `ALERT_WEBHOOK_URL` - optional alert webhook for failed polls/backups (strongly recommended in production; Discord webhook URLs receive `{"content": ...}`, other URLs receive `{"message": ...}`).
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` - Web Push VAPID keypair + contact subject; when set, the backend worker sends background battle ending/ended pushes to subscribed browsers (including while the site is closed) and stores subscriptions in PostgreSQL.
- `PROMETHEUS_ENABLED` - expose `/api/metrics` when true.
- `REFRESH_RATE_LIMIT_PER_MINUTE` - shared Valkey refresh limit (default 10).
- `ALLOWED_ORIGIN`, `RUST_LOG`, `PORT` (default `3000`), `TZ=UTC`.
- `HOST_BIND_IP` (default `127.0.0.1`), `FRONTEND_PORT` (default `8080`) - host bind address/port for the frontend; keep loopback behind a reverse proxy, or set `HOST_BIND_IP=0.0.0.0` only with firewall/TLS.
- `HNG_BACKEND_IMAGE`, `HNG_FRONTEND_IMAGE` - optional published image overrides (default `ghcr.io/x-rays5/hng-stats-backend:latest` / `-frontend:latest`); pin release tags in production. Compose `build:` contexts remain available for local builds.
- `VITE_API_BASE` - frontend build-time API base override (empty = same-origin nginx `/api` proxy).

## Database roles

The one-shot `migrate` service provisions the runtime role and migrations automatically, so a Compose + `.env` deployment needs no external init script:

- `hng_migrate` (schema owner, runs embedded migrations from `MIGRATE_DATABASE_URL` in the `migrate` service only)
- `hng_app` (runtime DML/read only via `DATABASE_URL`; created/updated by the `migrate` service with grants on known application tables/sequences; also used by backups)

See [DEPLOYMENT.md](DEPLOYMENT.md) for role grants, secret rotation, and restore considerations.

## Backups

Backups are **local disk only**, written into the `backup_data` volume mounted at `/backups`:

```env
BACKUP_ENABLED=true
BACKUP_CRON=0 3 * * *
BACKUP_RETENTION_DAYS=7
```

- `BACKUP_CRON` uses standard 5-field cron (`minute hour day-of-month month day-of-week`; legacy 6-field values with seconds remain accepted for existing deployments); invalid expressions fail startup with a clear `Fatal error` naming `BACKUP_CRON`
- Uses `pg_dump --format=custom --no-owner --no-privileges`
- Atomic temp file + rename, mode `0600`, validated with `pg_restore --list`
- Refuses to run when the backup volume has less than 10 MB free
- Advisory lock prevents overlapping/fleet-wide duplicate backups
- Retention pruning only touches `hng-stats-*.dump` and keeps the newest dump
- Manual run: `docker compose exec backend hng-stats backup-once`
- Failed scheduled backups and failed polls are sent to `ALERT_WEBHOOK_URL` when configured
- External host-level tooling is responsible for copying/snapshotting the `backup_data` volume offsite (for example encrypted `restic` or `rclone`); no S3/offsite upload is built into the backend
- Valkey is cache only and is not backed up

See [DEPLOYMENT.md](DEPLOYMENT.md) for restore drills, offsite backup guidance, and free-space checks.
