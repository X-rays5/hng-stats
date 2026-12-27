# Development Guide

This document covers local development, checks, tests, war-map data updates, CI/CD, and the project layout. For architecture, data collection, API, and configuration details, see [REFERENCE.md](REFERENCE.md).

## Local development

Prerequisites: Rust toolchain (edition 2024, CI uses 1.91), Node 24 LTS + npm, Docker Compose (recommended for Postgres/Valkey).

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

For a full local stack instead of running the backend directly:

```bash
cp .env.example .env
docker compose up -d --build
# frontend: http://127.0.0.1:8080 (bound to localhost by default; see HOST_BIND_IP)
```

Compose keeps Postgres and Valkey on an internal network without published ports;
if you run `cargo run` outside Compose you need local Postgres/Valkey instances (or
a local override publishing them on localhost only) and matching `DATABASE_URL`,
`VALKEY_URL`, and (for migrations) `MIGRATE_DATABASE_URL` or `cargo run -- migrate`.
Compose runs migrations in a one-shot `migrate` service before starting `backend`.
The backend image runs unprivileged with a
read-only root filesystem and `/tmp` tmpfs; backups write to the `backup_data`
volume at `/backups`. `POLL_CRON` is no longer read by Compose or `.env.example`;
live collection is interval-based (`LIVE_FALLBACK_SECONDS`,
`WAR_DETAILS_INTERVAL_SECONDS`, `DB_WRITE_INTERVAL_SECONDS`).

Use `.env.prod` with `--env-file .env.prod` for production Compose commands; the
default `.env` is ignored by `docker compose` only when you pass another env file.
`.env`, `.env.prod`, and `.dev.vars` are gitignored and must never be committed; see
[DEPLOYMENT.md](DEPLOYMENT.md) for secret rotation.

## Backend tests

```powershell
cd backend
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
# live protocol smoke test (requires HNG_USER/HNG_PASS in env):
cargo test live_collect_smoke -- --ignored --nocapture
```

## Frontend checks

```powershell
cd frontend
npm run build       # runs tsc --noEmit typecheck and vite build
```

## War map layout updates

The backend fetches the H&G client `WarDatabase` binary tables (`battlefield`, `capital`, `accesspoint`, `accesspointtemplate`, `supplyline`, `commandnodetemplate`, `commandnodetemplatearmyresourcetemplaterelation`, `commandnodetemplatecharactertemplaterelation`, `charactertemplate`, `armyresourcecategory`, `AssaultTeamLevel`, `factiontemplate`, and `Pricing`) at runtime from the hashed files advertised by the H&G file servers in `settings.js`. It also fetches `HnG_Strategy_en.xml` from the `Flash_Resources` manifest for assault-team and resource display names/descriptions. It verifies the manifest SHA-256/size, parses the tables and localization in Rust, caches the resulting payload in Valkey, and serves it at `/api/wardata`; the frontend loads that payload before rendering. Startup uses the Valkey cache when present, refreshes from the file servers immediately/hourly (retrying after 5 minutes on failure), and returns `503` until initial data is available. No local game install or image rebuild is needed for game updates. The payload's `assaultTeams` section feeds the `/assault-teams` catalogue page with every deployable AT and command/support node grouped across factions, level/speed/vision/command points/attack and transport radii, server Gold/Warfund buy and resupply prices from `Pricing`, personnel and army-resource composition, Warfund bonuses, upgrade links, and raw template fields.

A separate armory refresher fetches the weapon and vehicle tables (`weapontemplate`, `ammotemplate`, `weaponAmmoMapping`, `WeaponModifierTemplate`, `WeaponModMapping`, `WeaponModCategory`, `weaponslotcategory`, `vehicletemplate`, `VehicleWeaponSlot`, `vehicleupgradetemplate`, `VehicleUpgradeSlot`, `factiontemplate`, `Pricing`, `combatbadgetemplate`, and `combatbadgetype`) plus the same English localization file, caches the result in Valkey under `hng-stats:armory:v3`, and serves it at `/api/armory` with ETag/gzip/503 semantics. The `/weapons` and `/vehicles` pages lazy-load this endpoint and compute damage, raw-damage/hits-to-kill/TTK falloff charts, armor penetration/DPS, recoil spray patterns, bullet drop, hit-location and badge modifiers, cone-of-fire toggle (off by default), loadout modifiers, and wear/maintenance costs in the browser from the raw game values.

The map background images (`frontend/public/warmap-background.webp` and `warmap-water.webp`) remain separate client-derived static assets.

## End-to-end and soak tests

`bash scripts/e2e-compose.sh` builds and starts an isolated Compose stack with a deliberately unreachable `SETTINGS_URL` (so no live game credentials are required) and verifies:

- the script runs under a unique `COMPOSE_PROJECT_NAME` with a dedicated empty env file and throwaway credentials, so its `down -v` can never delete a real stack's volumes
- it aborts if the target localhost port is occupied (default `8080`; override with `E2E_PORT`)
- scratch files/logs use `mktemp -d` and are cleaned up by an `EXIT` trap
- frontend SPA routes, security headers, and `/api` proxy through nginx
- migrations + startup error-snapshot collection
- refresh auth (`403` without bearer)
- SSE event through nginx on manual refresh
- Valkey outage fallback (reads still served from Postgres)
- local disk backup creation, `pg_restore --list` validation, and restore into a scratch database
- Postgres outage readiness failure (`/api/ready` returns `503`)

`bash scripts/soak-compose.sh` is a read-only health/live-collection soak checker for a running stack (`REQUIRE_LIVE=true` for production cutover verification; see [DEPLOYMENT.md](DEPLOYMENT.md)).

## CI/CD

- `.github/workflows/ci.yml` - PR/push checks on `main`: one backend job runs Rust fmt/clippy/tests plus Diesel migration run -> revert -> re-run (sharing one Postgres/Valkey service pair); one `docker-build` job builds the amd64 backend/frontend images concurrently via Buildx Bake (`docker-bake.hcl`; the frontend Docker build already runs `npm run build`, i.e. `tsc --noEmit` + Vite, so there is no duplicate frontend job), validates Compose config, and runs compose e2e/failure-injection tests on those images. Docker cache scopes (`backend-amd64`/`frontend-amd64`) are shared with releases.
- `.github/workflows/build-and-release.yml` - does not call CI or rebuild images twice. A matrix builds/pushes multi-arch (`linux/amd64`, `linux/arm64`) images for `ghcr.io/x-rays5/hng-stats-backend` and `ghcr.io/x-rays5/hng-stats-frontend` once by digest. `e2e-release` pulls those exact built amd64 digests and runs the compose e2e/failure-injection suite before `publish-images` moves semver (`vX.Y.Z`, `vX.Y`, `vX`, `latest`) or nightly (`nightly`, `{version}-nightly-YYYYMMDD.{run_number}.{short_sha}`) tags and creates the GitHub Release. Prerelease tags do not move `latest`; nightly git tags are created before image tags are moved. Third-party Actions are pinned to commit SHAs, jobs use least-privilege permissions, and shell steps receive event data via `env:` instead of direct `${{ }}` interpolation.
- GHCR packages are intended to be public. Container images use pinned bases: `postgres:19-alpine`, `valkey/valkey:9-alpine`, `rust:1.91-alpine`, `node:24-alpine`, `nginx:1.29-alpine`, and `alpine:3.25`.
- CI caches Rust build artifacts (`Swatinem/rust-cache`), npm downloads, Diesel CLI, and BuildKit/GHA Docker layers across CI and release builds. Dockerfiles use manual dependency-layer caching (backend builds a dummy entrypoint to cache Rust dependencies; frontend caches the npm cache via BuildKit), not cargo-chef.
- Frontend security headers live in `frontend/security-headers.conf` and are included from `frontend/nginx.conf` at server level and in every location that defines `add_header`. If the inline theme bootstrap script in `frontend/index.html` changes, update both line-ending hashes in the CSP.

## Project layout

```text
backend/                  Rust axum backend + Diesel migrations + proto + fixtures
frontend/                 React/Vite SPA + nginx config + shared security headers snippet
docs/SHOWCASE.md          Product tour with dark-mode screenshots
docs/REFERENCE.md         Architecture, data collection, API, configuration, backups
docs/DEVELOPMENT.md       Local development, tests, CI/CD, project layout
docs/DEPLOYMENT.md        Deploy, soak, backup/restore/offsite, cutover/rollback runbook
scripts/e2e-compose.sh    Isolated compose e2e + failure-injection test
scripts/soak-compose.sh   Read-only soak checker
docker-compose.yml
.github/workflows/
```
