# HNG Stats — Rust Migration Plan

Branch: `feat/rust-backend`

Replace the Cloudflare Worker frontend/backend project with:

- **Backend:** Rust 2024 + axum + tokio + Diesel (`diesel-async`) + `prost`
- **Database:** PostgreSQL 19
- **Cache / event bus:** Valkey
- **Live updates:** Server-Sent Events (SSE), not WebSockets
- **Containers:** separate frontend and backend images, plus Postgres and Valkey in compose
- **CI/CD:** GitHub Actions with tag releases and nightly builds

## Target layout

```text
hng-stats/
├─ backend/                 # Rust crate (axum + tokio + diesel)
│  ├─ Cargo.toml
│  ├─ build.rs              # prost-build + migrations rerun hint
│  ├─ diesel.toml
│  ├─ Dockerfile
│  ├─ proto/                # H&G .proto definitions reconstructed from SWF descriptors
│  ├─ migrations/           # Diesel migrations (up.sql + down.sql)
│  └─ src/
│     ├─ main.rs
│     ├─ config.rs
│     ├─ state.rs
│     ├─ api/               # routes, DTOs, auth, SSE
│     ├─ collector/         # poll orchestration, concurrency, timeouts
│     ├─ hng/               # chunks, login crypto, prost messages
│     ├─ chat/              # chat probe
│     ├─ settings/          # settings.js discovery
│     ├─ geo/               # DoH + ip-api + ISP enrichment
│     ├─ db/                # Diesel models, queries, downsampling, trends
│     ├─ cache/             # Valkey client + pub/sub
│     ├─ scheduler/         # poll + backup jobs
│     └─ events/            # SSE broadcast
├─ frontend/                # existing React/Vite/Tailwind app
│  ├─ Dockerfile            # node build -> nginx
│  ├─ nginx.conf            # SPA fallback + /api proxy + SSE-safe settings
│  └─ src/
├─ docs/
├─ docker-compose.yml
├─ .env.example
├─ .github/workflows/
│  ├─ ci.yml
│  ├─ diesel-test.yml
│  └─ build-and-release.yml
└─ README.md / DEPLOYMENT.md
```

## Backend stack

Follow patterns from `D:\repos\gmaps-reviews-bot`:

- Rust edition 2024, strict clippy lints (`unwrap_used`, `expect_used`, `panic`, `indexing_slicing` denied in production code)
- `axum` + `tokio` HTTP server
- `diesel` 2.3 + `diesel_migrations` + `diesel-async` with `deadpool` or `bb8`
  - Async pool for HTTP handlers and scheduler work
  - Sync Diesel only wrapped in `spawn_blocking` for startup migration harness
- `tokio-cron-scheduler` for 5-minute polling and periodic backups
- `prost` + `prost-build` for protobuf messages
- `redis-rs` or `fred` for Valkey cache/pub-sub
- `reqwest` shared client with connection pooling and timeouts
- `tower-http` for compression, tracing, CORS, timeouts
- `tracing` + `tracing-subscriber` structured logs
- Embedded migrations run automatically at startup

## Protobuf strategy

Use generated protobuf types instead of porting the hand-written parser:

- Reconstruct `backend/proto/*.proto` from the SWF `_fieldDescriptors` for:
  - login / server info
  - war catalogue + factions
  - `MonitorLoadRequest` / `MonitorLoadResponse`
  - `MonitorWaitingTime`, `MonitorCurrency`, `MonitorWar`, hosting centers, etc.
- Generate Rust structs in `build.rs` using `prost-build`
- Install `protobuf-compiler` in the Docker builder or use `protoc-bin-vendored`
- Keep custom H&G transport pieces in Rust:
  - chunk framing (`buildRequest`, command IDs, payloads)
  - login crypto (SHA-1 / HMAC-SHA-1 / XOR / base64)
  - keepalive handling
  - chat line protocol
  - HTTP/settings discovery
- Keep captured payload fixtures as Rust unit tests.

## Collector architecture

- Parallelize independent probes with bounded concurrency (`JoinSet` / `buffer_unordered`):
  - game gateways simultaneously before picking one for login
  - chat servers concurrently after credential derivation
  - file mirrors and web endpoints concurrently using one shared `reqwest::Client`
- Enforce per-stage and overall poll deadlines with `tokio::time::timeout`.
- Add an in-process poll mutex/guard to prevent overlapping polls; retain the recent-sample skip check.
- Preserve behavior fixes from the Worker implementation:
  - `playersInWar` derived from faction war-channel counts
  - waiting queue counts deduplicated across hosting centers
  - `General` excluded from deployable army resources, grouped/sorted resources
  - ISP enrichment stored per server
  - status trend aggregation
- One PostgreSQL transaction per poll (`samples`, `monitor_samples`, `server_samples`).
- Geo/DNS caches in Valkey; pipeline reads with `MGET`/pipeline. On Valkey failure, degrade gracefully to uncached lookups.

## Database design

Port D1 migrations to Diesel migrations:

- `samples` (wide numeric history + optional raw snapshot)
- `monitor_samples` (extended war/monitor history)
- `server_samples` (per-server probe history, ISP, JSONB details)

Optimizations:

- Keep epoch-millisecond timestamps as `BIGINT` for frontend API compatibility.
- Use `JSONB` for `details` / raw JSON.
- Indexes:
  - `samples (captured_at)`
  - `monitor_samples (captured_at)` PK
  - `server_samples (captured_at)` and `(server_type, address, captured_at)`
  - optional BRIN index on `server_samples (captured_at)` for large history
- Retention / growth:
  - configurable retention for raw snapshots (e.g. 30 days)
  - optional monthly partitioning or retention cleanup for `server_samples`
  - rollup/aggregate table or Valkey cache for `/api/status/trends` if needed
- Cache `/api/status/trends` and `/api/history` responses in Valkey for 60–120s, versioned per poll generation.

## Valkey usage

- Cache keys:
  - latest snapshot
  - latest status
  - status trends / history (short TTL)
  - DNS (24h) and geo/ISP (30d) lookups
- Pub/Sub channel (e.g. `hng:events:stats-updated`) for SSE fan-out:
  - poller publishes after each poll
  - each backend instance subscribes and broadcasts to its SSE clients
  - works for single or multiple backend replicas
- Cache outage must never break read API or polling; fall back to Postgres with warning logs.

## Live updates — SSE

- Endpoint: `GET /api/events`
- `axum::response::sse` + `tokio::sync::broadcast` fed by Valkey Pub/Sub
- Event payload: minimal `{"capturedAt": ...}`; frontend invalidates React Query caches
- Heartbeat comment every 15–30s
- Graceful shutdown closes SSE streams cleanly
- nginx proxy settings:
  - `proxy_buffering off`
  - long read timeout
  - `X-Accel-Buffering: no` response header
- Frontend:
  - single `EventSource` hooked into React Query invalidation
  - fallback polling at normal 60s when SSE disconnected; reduce to ~5 min when connected

## Scheduler & backups

### Poll scheduler

- `tokio-cron-scheduler` job every 5 minutes (`0 */5 * * * *`)
- Optional startup poll (`FETCH_ON_STARTUP=true`)
- Configurable via `POLL_CRON`
- Skip if recent sample exists

### Periodic backups

Config:

```env
BACKUP_ENABLED=false
BACKUP_CRON=0 0 3 * * *
BACKUP_DIR=/backups
BACKUP_RETENTION_DAYS=7
```

Behavior:

- Independent scheduler job; does nothing when `BACKUP_ENABLED=false`
- `pg_dump --format=custom --no-owner --no-privileges` to:
  `BACKUP_DIR/hng-stats-YYYYMMDD-HHMMSS.dump`
- Atomic write (temp file then rename)
- Delete files older than retention
- Single-flight mutex prevents overlapping backups
- Log path/size/duration/failures via `tracing`; never log DB password/full URL
- Valkey does not need backup (rebuildable cache)
- Runtime image installs PostgreSQL 19 `pg_dump` (PGDG repo or matching client package)
- Optional CLI flag/subcommand `backup-once` for manual runs and CI verification

## API surface

Maintain current JSON shapes:

- `GET /api/health` (liveness)
- `GET /api/ready` (Postgres + Valkey readiness)
- `GET /api/latest`
- `GET /api/history?hours=…`
- `GET /api/status/latest`
- `GET /api/status/history?hours=…&address=…`
- `GET /api/status/trends?hours=…`
- `POST /api/refresh` (bearer token, constant-time compare, rate limited)
- `GET /api/events` (SSE)

API hardening:

- `tower-http` compression, tracing, CORS, timeouts, body limits
- Consistent cached/fallback behavior
- Graceful shutdown on SIGTERM
- Optional Prometheus metrics: poll duration/failures, SSE clients, cache hit rate

## Frontend plan

- Move existing React/Vite/Tailwind app to `frontend/`
- URL tab routing already implemented (`/overview`, `/war`, `/activity`, `/servers`, localStorage fallback)
- Add SSE hook + dynamic fallback polling
- Performance:
  - `React.lazy` for `WarView`, `ActivityView`, `StatusView`
  - Latin-only font imports if suitable
  - keep Recharts animations disabled already
- Nginx:
  - SPA fallback
  - hashed assets immutable long cache
  - `index.html` no-cache
  - gzip
  - `/api` proxy with SSE-safe settings
  - run unprivileged if possible

## Docker & Compose

Example compose services:

```yaml
services:
  postgres:
    image: postgres:19-alpine
    environment:
      POSTGRES_USER: hng
      POSTGRES_PASSWORD: hng_password
      POSTGRES_DB: hng_stats
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck: pg_isready

  valkey:
    image: valkey/valkey:8-alpine # pin exact stable tag at implementation
    volumes:
      - valkey_data:/data
    healthcheck: valkey-cli ping

  backend:
    image: ghcr.io/x-rays5/hng-stats-backend:latest
    build: ./backend
    depends_on:
      postgres: { condition: service_healthy }
      valkey: { condition: service_healthy }
    environment:
      DATABASE_URL: postgres://hng:hng_password@postgres:5432/hng_stats
      VALKEY_URL: redis://valkey:6379
      HNG_USER: replace
      HNG_PASS: replace
      REFRESH_TOKEN: replace
      SETTINGS_URL: http://game.hng-group.com/settings.js
      ALLOWED_ORIGIN: "*"
      BACKUP_ENABLED: "true"
      BACKUP_CRON: "0 0 3 * * *"
      BACKUP_DIR: /backups
      BACKUP_RETENTION_DAYS: "7"
    volumes:
      - backup_data:/backups
    restart: unless-stopped

  frontend:
    image: ghcr.io/x-rays5/hng-stats-frontend:latest
    build: ./frontend
    depends_on:
      - backend
    ports:
      - "8080:80"
    restart: unless-stopped

volumes:
  postgres_data:
  valkey_data:
  backup_data:
```

Hardening:

- Postgres and Valkey not exposed publicly
- Internal network
- healthchecks for all four services
- backend/frontend run as non-root where possible
- backend Dockerfile uses cargo-chef + sccache/BuildKit/GHA cache
- frontend Dockerfile multi-stage node -> nginx
- runtime includes libpq + matching `pg_dump`

## Environment variables

```env
DATABASE_URL=
VALKEY_URL=redis://valkey:6379
HNG_USER=
HNG_PASS=
REFRESH_TOKEN=
SETTINGS_URL=http://game.hng-group.com/settings.js
ALLOWED_ORIGIN=*
RUST_LOG=info
POLL_CRON=0 */5 * * * *
FETCH_ON_STARTUP=true
BACKUP_ENABLED=false
BACKUP_CRON=0 0 3 * * *
BACKUP_DIR=/backups
BACKUP_RETENTION_DAYS=7
PROMETHEUS_ENABLED=false
```

## GitHub Actions

### `ci.yml`

On pull requests and pushes:

- Backend: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` with Postgres 19 + Valkey services
- Diesel migration test: `diesel setup`, `diesel migration revert --all`, `diesel migration run`
- Backup smoke test: run backup-once against test DB and verify dump/retention
- Frontend: `npm ci`, typecheck, build
- Docker build validation for both images, no push
- Optional `cargo audit`

### `diesel-test.yml`

Reusable workflow like reference project with Postgres 19 service.

### `build-and-release.yml`

Triggers:

- tags `v*`
- nightly schedule `0 2 * * *`
- `workflow_dispatch`

Images:

- `ghcr.io/x-rays5/hng-stats-backend`
- `ghcr.io/x-rays5/hng-stats-frontend`

Release tags for `v1.1.1`:

- `v1.1.1`
- `v1.1`
- `v1`
- `latest`

Nightly:

- version `{Cargo.toml version}-nightly-YYYYMMDD`
- tags `nightly` and that version
- only run when commits exist since last nightly
- create nightly git tag

Release:

- create GitHub Release with generated notes and image pull info for both images
- add workflow `concurrency` group to prevent racing tag/nightly runs
- optional buildx SBOM/provenance

## Implementation phases

1. **Phase 1 — Repository restructure**
   - Move React app to `frontend/`
   - Add `backend/` Rust crate skeleton
   - Preserve Worker code in git history; plan removal after parity

2. **Phase 2 — Backend foundation**
   - Config validation, tracing, axum health routes
   - Diesel async pool + embedded migrations
   - Postgres schema/indexes

3. **Phase 3 — Protocol + collector port**
   - `.proto` definitions + `prost-build`
   - Chunk framing/crypto/login/chat/settings/geo/collector modules
   - Unit tests with fixtures + live env-gated integration test
   - Concurrency, timeouts, poll mutex, transaction

4. **Phase 4 — API parity + Valkey + SSE**
   - All existing endpoints
   - Valkey cache/pipeline/pub-sub with graceful fallback
   - SSE endpoint + frontend hook
   - Compression, caching, auth hardening, metrics/logging

5. **Phase 5 — Scheduler + backups**
   - `tokio-cron-scheduler` poll job
   - Backup job + retention + `backup-once`
   - Graceful shutdown

6. **Phase 6 — Frontend integration**
   - API base/same-origin proxy
   - SSE + polling fallback
   - Lazy-loaded tabs/font optimization
   - nginx config

7. **Phase 7 — Docker + compose**
   - Backend/frontend Dockerfiles
   - compose with Postgres 19 + Valkey + volumes/healthchecks
   - `.env.example`, deployment docs

8. **Phase 8 — CI/CD**
   - `ci.yml`, `diesel-test.yml`, `build-and-release.yml`
   - Release tags + nightly builds for both images

9. **Phase 9 — Data migration + cutover**
   - Export D1 history to Postgres (or start fresh — decision pending)
   - Deploy compose stack, verify parity
   - Switch domain/proxy; retire Cloudflare Worker config

10. **Phase 10 — Hardening**
    - Load/soak test, backup restore test
    - Optional metrics dashboards, image scans, provenance

## Open decisions

- Migrate existing D1 history or start fresh
- Confirm GHCR image names (`hng-stats-backend`, `hng-stats-frontend`)
- Expose only frontend port `8080:80` (recommended)
- Pin exact Valkey major at implementation time
- Build `linux/amd64` only or also `linux/arm64`
- Keep Cloudflare deployment running until parity is verified
- Offsite backup upload needed later (S3-compatible) or local volume only
