# HNG Stats — Rust Migration Plan

Branch: `feat/rust-backend`

Replace the Cloudflare Worker frontend/backend project with:

- **Backend:** Rust 2024 + axum + tokio + Diesel (`diesel-async`) + `prost`
- **Database:** PostgreSQL 19
- **Cache / event bus:** Valkey
- **Live updates:** Server-Sent Events (SSE), not WebSockets
- **Containers:** separate frontend and backend images, plus Postgres and Valkey in compose
- **CI/CD:** GitHub Actions with tag releases and nightly builds

This plan incorporates independent reviews of the backend architecture, database/ops/release workflow, and frontend/API parity.

## Target layout

```text
hng-stats/
├─ backend/                 # Rust crate (axum + tokio + diesel)
│  ├─ Cargo.toml
│  ├─ Cargo.lock
│  ├─ build.rs              # prost-build + migrations rerun hint
│  ├─ diesel.toml
│  ├─ Dockerfile
│  ├─ proto/                # H&G .proto definitions reconstructed from SWF descriptors
│  ├─ migrations/           # Diesel migrations (up.sql + down.sql)
│  ├─ tests/
│  │  └─ fixtures/          # captured wire payloads for parity tests
│  └─ src/
│     ├─ main.rs
│     ├─ config.rs
│     ├─ state.rs
│     ├─ api/               # routes, DTOs, auth, JSON errors, SSE
│     ├─ collector/         # poll orchestration, concurrency, timeouts
│     ├─ hng/               # chunks, login crypto, prost messages
│     ├─ chat/              # chat probe
│     ├─ settings/          # settings.js discovery
│     ├─ geo/               # DoH + ip-api/ipwho.is + ISP enrichment
│     ├─ db/                # Diesel models, queries, downsampling, trends
│     ├─ cache/             # Valkey client + pub/sub
│     ├─ scheduler/         # poll + backup jobs
│     └─ events/            # SSE broadcast
├─ frontend/                # React/Vite/Tailwind app, decoupled from Worker
│  ├─ Dockerfile            # node build -> nginx
│  ├─ nginx.conf            # SPA fallback + /api proxy + SSE-safe settings
│  ├─ package.json          # no Cloudflare plugin/dev scripts
│  ├─ vite.config.ts        # plain React + Tailwind + dev proxy
│  └─ src/
├─ docs/
├─ postgres/
│  └─ init/                 # creates hng_migrate + hng_app roles/db bootstrap
├─ docker-compose.yml
├─ .env.example
├─ .github/workflows/
│  ├─ ci.yml
│  ├─ diesel-test.yml
│  └─ build-and-release.yml
└─ README.md / DEPLOYMENT.md
```

## Backend stack

Follow patterns from `D:\repos\gmaps-reviews-bot`, with these adjustments:

- Rust edition 2024, strict clippy lints (`unwrap_used`, `expect_used`, `panic`, `indexing_slicing` denied in production code; tests opt out explicitly, including integration-test crate)
- `axum` + `tokio` HTTP server; tokio features include `rt`, `rt-multi-thread`, `macros`, `signal`, `time`, `net`, `sync`, `process`, `fs`, `io-util`
- `diesel` 2.3 + `diesel_migrations` + `diesel-async` with **one chosen pool** (`deadpool` or `bb8`), sized against Postgres `max_connections`; sync Diesel only wrapped in `spawn_blocking` for startup migrations
- Explicit `AppState { pool, valkey, config: Arc<Config>, http_client, broadcast_tx, shutdown_token, ... }` passed via axum `State` — do **not** copy the reference project's global `LazyLock`/`OnceLock` singletons
- `tokio-cron-scheduler` kept in `main` as an owned handle; validate cron expressions at startup and call `shutdown()` on SIGTERM
- `prost` + `prost-build` for protobuf messages
- Concrete Valkey crate: `redis-rs` (`default-features = false`, `tokio-comp`, `connection-manager`) for cache, plus a dedicated supervised connection for Pub/Sub
- `reqwest` with `rustls-tls` and `default-features = false` so the slim runtime does not need OpenSSL; shared `Client` with connect/request timeouts, pooling, user agent
- `tower-http` per-route middleware: compression/tracing/CORS/timeouts on normal API routes, **excluding SSE**
- `tracing` + `tracing-subscriber` structured logs; config `Debug` must redact secrets
- Config validation at startup; missing required secrets/vars fail clearly without panicking

## Protobuf strategy

Use generated protobuf types instead of porting the hand-written parser, but capture fixtures first:

1. **Capture mode before porting messages:**
   - Add a temporary/diagnostic capture path for raw wire payloads: `QueryServerInfo`, war catalogue, `SubscribeHostingCenterInfoView` table entries, `MonitorLoadResponse`, keepalive, full login exchange (`login2_begin`, `login2_response`, `login2_postlogin`), and chat/IRC session.
   - Store sanitized fixtures in `backend/tests/fixtures/`.
   - Differential-test old TypeScript parser and new `prost` decoder against the same bytes.
2. Reconstruct `backend/proto/*.proto` from SWF `_fieldDescriptors`.
3. Generate Rust types with `prost-build`; install `protobuf-compiler` in Docker/CI or use `protoc-bin-vendored`.
4. Keep custom transport pieces in Rust:
   - chunk framing (`buildRequest`, command IDs, payloads)
   - login crypto (SHA-1 / HMAC-SHA-1 / XOR / base64)
   - keepalive handling
   - chat line protocol
   - HTTP/settings discovery

Protocol hazards to encode deliberately:

- **Reused field numbers:** `login2_challenge` and `login2_result` reuse field numbers with different types (field 6 is redirect string vs nested message; field 3 string vs result-code varint). Model them as separate messages.
- **64-bit IDs:** war/faction/player/session IDs exceed 2^53; use `u64`/`i64` and serialize JSON fields as decimal strings, never `f64`.
- **Float32 wait times:** prost maps `float` to `f32`; store Postgres values as `DOUBLE PRECISION`, not `REAL`.
- **Unpacked repeated scalars:** `ownedMajorCities` arrives as unpacked varints; verify prost packed/unpacked decode with fixtures and don't rely on prost to re-encode server-expected forms.
- **Binary-safe text checks:** chunk/table markers must compare raw bytes or use lossy UTF-8, never strict `from_utf8`.
- **Unknown fields:** prost drops unknown fields and errors on wrong field types where the old parser skipped; keep API DTOs separate from wire types, log raw payload diagnostics on decode failure, and test unknown-field tolerance.
- **Docker builder:** copy `proto/` before `cargo chef cook` so `prost-build` runs consistently.

## Chunk / socket layer requirements

- Iterative parsing/traversal (no recursion on network data) with depth and node-count limits.
- Cap chunk size (e.g. 4–16 MB) before allocation and cap gzip decompression output.
- Use per-connection `BytesMut` buffers with `read_buf`/`read` and `timeout_at`; do **not** wrap non-cancel-safe `read_exact`/line reads directly in `tokio::time::timeout`.
- Preserve `HngClient` semantics:
  - incrementing `cmdId` (`wrapping_add`)
  - keepalive reply `buildRequest("keepalive", 0, fieldVarint(1, 8374))`
  - ignore `LoginQueueUpdate` and mismatched cmd IDs
  - `queryHostingCenters` ends on matching `subscriberesponse` or matching cmd ID
  - one stateful socket per client; never share concurrently
- On timeout or protocol error, poison/drop the connection and reconnect instead of reusing it (current Worker reuses a failed client for `MonitorLoadRequest`).
- `latin1Encode` semantics: validate `HNG_PASS` as ASCII at config load or implement exact low-byte encoding for SHA-1 password hash.
- Named timeout constants matching current behavior: TCP connect 6s, request 7s, QueryServerInfo 5s, war catalogue 8s, hosting centers 7s, monitor load 8s, chat connect 6.5s/auth 5s/join collection 5.5s, settings/HTTP probes 5s, DoH 4s, ip-api 6s; plus one overall poll deadline.
- On overall poll deadline, store a `createErrorSnapshot` row rather than dropping the poll.

## Collector architecture

- Parallelize independent probes with bounded concurrency (`JoinSet` / `buffer_unordered`):
  - game gateways simultaneously before choosing one for login
  - chat servers concurrently after credential derivation, but pick the first successful server in discovery order deterministically
  - file mirrors and web endpoints concurrently using the shared client
- Preserve login fallback details:
  - redirect code 93 reconnects up to 5 times
  - code 96 proceeds; other codes fail that gateway
  - failed login marks that gateway sample `degraded` and tries next `upProbe` in discovery order
- Preserve `snapshot.ok` semantics: true only when war catalogue succeeds, even if monitor/hosting/chat fail (`getLastDiscovered` depends on `ok`).
- Preserve action server ordering from discovery; do not leak `HashMap` iteration order.
- Waiting queue dedupe: key includes all queue dimensions except hosting center name/count; use `f32::to_bits()` for float fields in the key (normalize `-0.0`/NaN); take max `count` per group; sum `max(0,count)`; weight wait average with `max(1,count)`.
- Keep `id != "0" || pingServiceConnect` filter and `address = hc.pingServiceConnect` verbatim.
- Preserve chat self adjustments and counting semantics: subtract the poller's own chat connection from `totalUsers`, subtract poller self-nicks from faction channel counts, keep first-successful-join `gotCounts` behavior, and retain `rawUsers - 1` handling.
- **Configurable settings URL (confirmed requirement):** all discovery is driven by `SETTINGS_URL` (default `http://game.hng-group.com/settings.js`); no hardcoded target elsewhere.
  - `SETTINGS_URL` is configurable per deployment and validated as http/https URL; probe sample address uses the configured URL
  - `GAME_SERVERS` and `IRC_SERVER` env overrides
  - fallback chain env -> discovered from `SETTINGS_URL` -> last-known-good DB for that settings URL -> safe defaults only when using the default settings URL; for custom `SETTINGS_URL`, do not silently fall back to hardcoded hng-group endpoints (require env overrides or fail with recorded error)
  - multiline regex, tileserver/account + extra host extraction from settings.js; restrict extracted hosts to http/https and derive allowed host domain from configured `SETTINGS_URL`/env allowlist rather than hardcoded `hng-group.com` where possible
  - identical `address` formats: `host:port` for files, URL for web, raw `pingServiceConnect` for action
- Geo lookup is best-effort and configurable; optional disable for tests/rate limits. `ip-api.com/batch` response items keyed by `query` (order not guaranteed); fallback `ipwho.is` for small batches.
- For HTTP probes using GET (`account`), drop/cancel the response body without reading it; keep shared `reqwest` client pooling/timeouts.
- Pipeline Valkey reads/writes in bounded batches (`MGET`/pipeline, e.g. 200 keys) with fail-fast short timeouts + backoff/circuit breaker.

## Poll coordination & single-flight

- **Process guard:** in-process `try_lock`; scheduler ticks skip if poll already running.
- **Cross-instance guard:** Postgres advisory lock (`pg_try_advisory_lock`) or Valkey `SET NX PX` lock with renewal around every poll. Keep in-process lock as fast path.
- `/api/refresh` while a poll is in flight returns `409 {"error":"Refresh already in progress"}` (or joins the in-flight result deterministically; choose one and test).
- **Idempotency:** unique/conflict handling on `captured_at`; `monitor_samples` uses `ON CONFLICT (captured_at) DO UPDATE`/retry-safe upsert, not blind replace.
- **Commit ordering:** perform the DB transaction first; only after commit update Valkey latest/status cache, bump poll generation, and publish SSE event. Do not hide DB insert failures behind a cache update.
- **Failure backoff & jitter:** add startup jitter and exponential backoff for repeated gateway/global failures so dead services aren't hammered every 5 minutes indefinitely; still store error snapshots and return to normal 5-minute cadence after recovery. Cap concurrent H&G TCP connections and avoid retry storms. Expose backoff/jitter constants via config with safe defaults.
- **Migrations lock:** acquire an advisory lock around startup migrations (or run a dedicated migration job), especially for multiple replicas. Document one-time data migrations (waiting reset, playersInWar backfill) with no-op/reversible down policy. Use `-- no-transaction` metadata where `CREATE INDEX CONCURRENTLY`/partition DDL requires it.
- **Configurable poller:** `POLLER_ENABLED` so read-only replicas can disable polling if desired; default compose runs one backend but locks make multi-replica safe.

## Database design

Port D1 migrations to Diesel migrations (every migration needs working `up.sql` + `down.sql`):

- `samples` (core numeric history, unique/idempotent capture handling)
- `monitor_samples` (extended war/monitor history)
- `server_samples` (per-server probes, ISP, JSONB details)
- `sample_raw_snapshots` (**separate table** for raw snapshot JSON)

Raw snapshot retention:

- Never null/trim `raw_json` inside `samples`; store raw snapshots separately (`raw JSONB` or `TEXT` for exact key-order/whitespace preservation).
- Retention deletes only old `sample_raw_snapshots` rows and **never** deletes the latest or latest-ok snapshot needed by `/api/latest` and `getLastDiscovered`.
- If raw retention drops discovery history, reconstruct discovery from latest ok server rows or a dedicated `last_discovered` cache row.

Schema/type notes:

- Keep epoch-millisecond timestamps as `BIGINT` for API parity.
- Flag columns (`ok`, `settings_ok`) use `SMALLINT` or map queries to booleans consistently.
- `REAL` wait/currency values become `DOUBLE PRECISION`.
- `details_json`/`raw_json` JSONB; ensure camelCase fields inside details survive (`runningServers`, `url`, etc.).
- Indexes:
  - `samples (captured_at)`, `monitor_samples (captured_at)` PK
  - `server_samples (captured_at)` and `(server_type, address, captured_at)`
  - BRIN option on `server_samples (captured_at)` for large append-only history (measure first)
  - If partitioning is added later, partition key (`captured_at`) must be part of PK/unique indexes and every query must include it for pruning
- Large history query pattern:
  - `/api/status/trends` runs in a single `REPEATABLE READ` transaction (or one statement) so points and servers agree
  - cast aggregate results explicitly (`::bigint`, `::double precision`)
  - clamp `from`/`to` range to the same max 720h window as `hours` to prevent unbounded scans
  - cache range results in Valkey keyed by bucketed/normalized range + poll generation (never raw `Date.now()` millisecond keys that can never hit)
- History merging:
  - `/api/history` merges `samples` + `monitor_samples` by exact `captured_at` with all keys always present (`null` when absent)
  - preserve downsampling constants: `maxPoints = 1500`, min `bucketMs = 300000`, 2-decimal averages, `bucketMs: 300000` even when not downsampled, and the 20,000-row source query limit
  - ensure integral numbers serialize like JS (not `398.0`) where exact parity matters
  - prefer typed `QueryableByName` structs with snake_case SQL columns + serde camelCase DTOs over untyped row maps for the wide history queries
  - avoid blocking runtime: use `diesel-async` pool + query timeouts
- **Cutover data decision (confirmed):** start with a fresh Postgres database (DB wipe is fine; no D1 history import). No importer is needed; keep the existing Cloudflare deployment running until Rust parity is verified, then switch over with a clean DB.

## Valkey usage

- Concrete client `redis-rs` (tokio-comp + connection-manager); separate connection for Pub/Sub.
- Cache keys namespaced by environment/version, preserving existing semantics (`hng-stats:latest:v1`, `hng-stats:status:latest:v1`, TTL 600s); bump generation after poll.
- Cache `/api/status/trends` and `/api/history` for 60–120s with normalized range/hour/address + generation keys.
- DNS 24h; geo/ISP 30d; pipeline reads/writes in bounded batches.
- Fail fast: short connect/response timeout + circuit breaker/backoff. Valkey outage degrades to Postgres/uncached paths and logs warnings; never fails `/api/ready` or read endpoints.
- Pub/Sub channel `hng:events:stats-updated` with supervised reconnect + resubscribe/backoff; fire-and-forget publish requires poll-generation fallback and reconnect catch-up invalidation.
- Rate limiting for `/api/refresh` shared across replicas via Valkey; fail closed for refresh auth if limiter unavailable; limit concurrency not just request rate; trust `X-Forwarded-For` only from known proxy.

## Live updates — SSE

- Endpoint: `GET /api/events`
- `axum::response::sse` + bounded `tokio::sync::broadcast` fed by Valkey Pub/Sub
- Event contract explicit: named event (e.g. `event: stats-updated`) with minimal JSON `{"capturedAt": ...}`; frontend uses `addEventListener`, not just `onmessage`
- Send heartbeat comment every 15–30s
- Publish on **both** successful and failed polls so dashboards surface error snapshots; after DB commit
- `broadcast` `Lagged` means slow client: emit resync event / continue, do not close stream
- **Failure backoff & jitter:** startup jitter + exponential backoff on repeated H&G/gateway failures; cap concurrent H&G sockets; preserve error snapshots and normal cadence after recovery
- **Cancellation:** SSE streams select on `CancellationToken`/watch channel; graceful shutdown stops scheduler, cancels SSE within ~10–15s, kills child backup process if running, then exits
- Per-route middleware: exclude `/api/events` from global timeout/compression; set `Cache-Control: no-cache` and `X-Accel-Buffering: no`; never return `204` (EventSource stops reconnecting)
- Frontend:
  - single `EventSource(apiUrl("/api/events"))`
  - invalidate React Query on `open`/reconnect **and** each event (missed events are not replayed)
  - fallback polling 60s when disconnected, ~5min when connected
  - handle named event, error state, StrictMode cleanup, tab wake catch-up

## Scheduler & backups

### Poll scheduler

- `tokio-cron-scheduler` job every 5 minutes (`0 */5 * * * *`); configurable `POLL_CRON`
- Optional startup poll (`FETCH_ON_STARTUP=true`)
- Skip if poll lock held or recent sample exists
- Keep scheduler handle in `main`; shutdown gracefully

### Periodic backups

Config:

```env
BACKUP_ENABLED=false
BACKUP_CRON=0 0 3 * * *
BACKUP_DIR=/backups
BACKUP_RETENTION_DAYS=7
```

Behavior:

- Independent scheduler job; no-op when disabled
- Cross-replica single-flight via Postgres advisory lock (plus in-process guard)
- `pg_dump --format=custom --no-owner --no-privileges` using `tokio::process::Command`
- **Secrets:** pass `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` via child environment (or `.pgpass`), never on argv; never log URL/password
- Output: unique temp filename (`.tmp.<pid>`), write complete, `fsync` file + directory, `chmod 0600`, atomic `rename` within same filesystem to `BACKUP_DIR/hng-stats-YYYYMMDD-HHMMSS.dump`
- Validate dump with `pg_restore --list`; on failure remove the temp file and log the error
- Retention only matches `hng-stats-*.dump` and never deletes the newest valid dump; check free space before running
- Child process killed/waited on shutdown; `backup-once` CLI exits non-zero on failure
- Runtime image installs PostgreSQL 19 `pg_dump`/`pg_restore` matching client package (verify `pg_dump --version` in CI; use `postgres:19-alpine` client/sidecar fallback if Alpine package lags)
- Volume ownership must permit non-root backend UID write access (entrypoint or image directory ownership or compose UID)
- Valkey not backed up (rebuildable cache)
- CI restore smoke test: restore dump into scratch DB and verify schema/row counts
- **Local disk only:** backups are written solely to `BACKUP_DIR` on the mounted disk/volume; an external host-level backup system can snapshot/copy that volume. No S3/offsite upload or encryption is built into the backend. Keep retention cleanup inside the backend and document the volume path for external backup tooling. Run periodic restore drills/manual verification, not just CI checks.
- **Disk protection:** check free space before backup and expose backup failure/volume usage via alerts/logs so disk-full doesn't silently stop backups.

## API surface

Maintain exact current JSON shapes:

- `GET /api/health` (liveness; match current health payload fields/endpoints list)
- `GET /api/ready` (Postgres hard requirement; Valkey reported degraded but HTTP 200)
- `GET /api/latest` — `200 null` when no sample; lowercase `server.servertime`/`onlineplayers`, camelCase elsewhere
- `GET /api/history?hours=…` — also supports `from`/`to` epoch ms; invalid range -> JSON 400; all history keys always present
- `GET /api/status/latest` — empty DB returns full object with `capturedAt: null`, `overallStatus: "unknown"`, zero summary, `servers: []`
- `GET /api/status/history?hours=…&address=…` — `{ from, to, rows }` (no `bucketMs`)
- `GET /api/status/trends?hours=…` — all five category objects always present, sorted points, exact rounding/bucketMs, ordered HTTP statuses; `categoryOf` maps `settings` to `web` consistently in both latest status and trends
- `POST /api/refresh` — **bearer token only (confirmed)**; drop legacy `?token=` query auth (documented breaking change); constant-time compare; `403 {"error":"Forbidden"}`; `409` if in-flight; `502 {error, snapshot}` on poll failure; `no-store`
- `GET /api/events` — SSE

Error/caching parity:

- Custom axum JSON fallback for 404/405/500; all errors `{ "error": string }`
- Preserve `X-Cache: HIT/MISS/BYPASS` and expected cache headers
- Resolve SSE vs HTTP cache conflict: API JSON uses `Cache-Control: no-cache`/ETag revalidation or frontend fetches with `cache: "no-store"`; nginx does not cache `/api`; `/api/refresh` `no-store`
- `tower-http` compression/tracing/CORS/timeouts on regular routes only (per-route layers), not SSE
- Graceful shutdown on SIGTERM; bounded drain
- Optional Prometheus metrics: poll duration/failures, SSE clients, cache hit rate
- **Alerting:** optional webhook/alert sink (Discord/ntfy/etc.) for failed polls, repeated poll failures, stale data, backup failures, and low backup volume disk space; healthchecks alone do not notify anyone
- Golden contract tests using real Worker JSON fixtures: empty DB, populated snapshot with monitor/servers, history with/without monitor_samples, trends, invalid range, refresh 403/409/502, details camelCase

## Frontend plan

### Decouple from Cloudflare before moving

- `frontend/package.json`: remove `cf` scripts/devDeps, `@cloudflare/vite-plugin`, worker typecheck; scripts `dev: vite`, `build: tsc -p tsconfig.json --noEmit && vite build`, `preview: vite preview`
- `frontend/vite.config.ts`: plain React + Tailwind + dev proxy `/api` -> backend (or `VITE_API_BASE`)
- `frontend/tsconfig.json`: remove `cloudflare.config.ts` include; separate worker tsconfig no longer in frontend package
- `VITE_API_BASE` optional (empty = same-origin nginx proxy); update `.env.example` comments

### App/UI/runtime

- URL tab routing already implemented (`/overview`, `/war`, `/activity`, `/servers`, localStorage fallback)
- Add SSE hook + live-state-driven React Query intervals + `onopen` invalidation
- Performance:
  - lazy-load **all** tabs (`Dashboard` too, since it imports Recharts) or split Recharts vendor chunk
  - add error boundary / stale-chunk reload handling after deploys
  - memoize `Dashboard` chart rows/series/cards like War/Activity
  - consider offscreen chart mounting/point caps for War tab (many charts × 1500 pts)
  - surface history/trends query errors instead of "NO DATA"
  - evaluate `connectNulls` behavior in `TimeSeriesChart` so gaps are not visually bridged as if data existed
  - replace ~296KB `favicon.ico` used as header logo with small SVG/PNG/optimized icon
  - font-subset note: unicode-range already limits downloads; manual Latin-only subset optional

### Single public webserver entrypoint

The frontend container's nginx is the **unified webserver entrypoint** for the whole app:

- Serves the built SPA static assets
- Reverse-proxies all `/api/*` requests to the internal backend container
- Exposes one public HTTP port (`8080:80` or non-root unprivileged port equivalent)
- Backend stays internal on the compose network (not published)
- Users can hit the frontend container directly, or put Caddy/Traefik/external nginx/Cloudflare Tunnel in front for TLS and custom domains
- All SSE, refresh timeout, SPA fallback, compression, and security-header rules live in this one nginx config, so self-hosters don't need to configure anything else

### Nginx

- SPA fallback `try_files $uri /index.html`
- Hashed assets immutable long cache; `index.html` `no-cache`
- gzip enabled for static/text but exclude `text/event-stream`
- `/api/` proxy (watch trailing-slash behavior keeping `/api` prefix):
  - `proxy_http_version 1.1`
  - `Connection ""`
  - `proxy_buffering off`, `proxy_cache off`
  - `proxy_read_timeout` > heartbeat; `/api/refresh` timeout long enough for synchronous poll
  - no global proxy timeout that kills SSE
- **Docker DNS:** nginx resolves upstream names at startup; use Docker `resolver` + variable `proxy_pass` (or reload) so backend container recreation doesn't leave permanent 502
- health endpoint/healthcheck; non-root nginx listen port consistency (use unprivileged image or map correct port)
- security headers/CSP if compatible

## Docker & Compose

Compose example:

```yaml
services:
  postgres:
    image: postgres:alpine # latest upstream Alpine release; verify current tag/path in CI
    environment:
      POSTGRES_USER: hng_migrate
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}
      POSTGRES_DB: hng_stats
    volumes:
      # Postgres 18+ official image layout; verify tag/path at implementation time
      - postgres_data:/var/lib/postgresql
      - ./postgres/init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U hng_migrate -d hng_stats"]
      interval: 10s
      timeout: 5s
      retries: 5
    restart: unless-stopped

  valkey:
    image: valkey/valkey:latest # latest upstream release; verify Alpine tag in CI
    volumes:
      - valkey_data:/data
    healthcheck:
      test: ["CMD", "valkey-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5
    restart: unless-stopped

  backend:
    image: ghcr.io/x-rays5/hng-stats-backend:latest
    build: ./backend
    depends_on:
      postgres: { condition: service_healthy }
      valkey: { condition: service_healthy }
    environment:
      DATABASE_URL: postgres://hng_app:${HNG_APP_PASSWORD:?set HNG_APP_PASSWORD}@postgres:5432/hng_stats
      MIGRATE_DATABASE_URL: postgres://hng_migrate:${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}@postgres:5432/hng_stats
      VALKEY_URL: redis://valkey:6379
      HNG_USER: ${HNG_USER:?set HNG_USER}
      HNG_PASS: ${HNG_PASS:?set HNG_PASS}
      REFRESH_TOKEN: ${REFRESH_TOKEN:?set REFRESH_TOKEN}
      SETTINGS_URL: ${SETTINGS_URL:-http://game.hng-group.com/settings.js}
      ALLOWED_ORIGIN: ${ALLOWED_ORIGIN:-http://localhost:8080}
      RUST_LOG: info
      POLL_CRON: "0 */5 * * * *"
      FETCH_ON_STARTUP: "true"
      BACKUP_ENABLED: "true"
      BACKUP_CRON: "0 0 3 * * *"
      BACKUP_DIR: /backups
      BACKUP_RETENTION_DAYS: "7"
    volumes:
      - backup_data:/backups
    healthcheck:
      test: ["CMD", "/usr/local/bin/hng-stats", "healthcheck"]
      interval: 15s
      timeout: 5s
      retries: 5
    stop_grace_period: 20s
    restart: unless-stopped

  frontend: # single public webserver entrypoint: SPA + /api reverse proxy
    image: ghcr.io/x-rays5/hng-stats-frontend:latest
    build: ./frontend
    depends_on:
      backend: { condition: service_healthy }
    ports:
      - "8080:80"
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost/"]
      interval: 15s
      timeout: 5s
      retries: 5
    restart: unless-stopped

volumes:
  postgres_data:
  valkey_data:
  backup_data:
```

Hardening:

- Postgres and Valkey not exposed publicly; internal network only
- **Least-privilege Postgres roles (confirmed):** use separate `hng_migrate` (owner/DDL, migrations) and `hng_app` (runtime DML/read) roles; init script/compose creates both roles, backend uses `MIGRATE_DATABASE_URL` only for startup migrations and `DATABASE_URL` (hng_app) for all runtime queries
- Secrets from `.env`/Docker secrets/SOPS/secret manager, never hardcoded; `.dockerignore` excludes `.env`, `.dev.vars`, `target`, backups, `node_modules`
- Consider Postgres TLS if DB is ever outside the compose network; Valkey auth if ever published; document secrets rotation procedure
- **Log rotation:** configure Docker `json-file` logging `max-size`/`max-file` for all services so logs can't fill host disk; ship/alert on poll/backup failures and stale data
- **Production TLS / reverse proxy:** optional and outside this repo's concern. The frontend nginx container is the single direct entrypoint (HTTP `8080`) serving both SPA and proxied backend API; users may access directly or place any TLS reverse proxy/tunnel in front themselves. Docs briefly note SSE-safe proxy settings only.
- **Cron timezone:** enforce/document UTC for `POLL_CRON` and `BACKUP_CRON` (`TZ=UTC` in containers) so backup/poll schedules don't shift with server timezone
- Backend/frontend non-root; `/backups` writable by backend UID
- Runtime image: `ca-certificates`, `libpq5`, matching Postgres 19 `pg_dump`/`pg_restore`; exec-form `CMD ["/usr/local/bin/hng-stats"]`
- **Alpine base images** (all images Alpine where practical):
  - Backend builder: `rust:1.91-alpine` (musl target) with build deps (`musl-dev`, `pkg-config`, `libpq-dev`, `protobuf-dev`/`protoc`, `gcc`/`clang`, `cargo-chef`)
  - Backend runtime: `alpine:3.22+` minimal with only `ca-certificates`, `libpq`, and a latest PostgreSQL `pg_dump`/`pg_restore` client matching the latest server major (verify `pg_dump --version` in CI; if Alpine's package lags, use a `postgres:alpine` backup sidecar or explicitly vendor/copy the matching client)
  - Use `rustls-tls` for reqwest so no OpenSSL runtime dependency is needed
  - Frontend build: `node:alpine` (latest Node LTS compatible with Vite 8); runtime: `nginx:alpine` or unprivileged nginx Alpine image
  - Postgres: `postgres:alpine` (latest upstream Alpine release); Valkey: `valkey/valkey:latest` (latest upstream; use Alpine variant if available)
  - Keep all compilers/build deps in builder stages only; run backend/frontend as non-root; use `hng-stats healthcheck` exec probe so runtime doesn't need curl/wget
- Backend Dockerfile: cargo-chef + sccache/BuildKit/GHA cache, copy `proto/` before cook, `--locked`
- Frontend multi-stage Node build with devDeps + nginx runtime; copy `dist/`
- Compose healthchecks for all four services; use health conditions for depends_on
- Valkey no auth acceptable only because unpublished; document before any port exposure

## Environment variables

```env
DATABASE_URL=
MIGRATE_DATABASE_URL=
VALKEY_URL=redis://valkey:6379
HNG_USER=
HNG_PASS=
REFRESH_TOKEN=
SETTINGS_URL=http://game.hng-group.com/settings.js
GAME_SERVERS=
IRC_SERVER=
ALLOWED_ORIGIN=http://localhost:8080
RUST_LOG=info
POLL_CRON=0 */5 * * * *
FETCH_ON_STARTUP=true
POLLER_ENABLED=true
BACKUP_ENABLED=false
BACKUP_CRON=0 0 3 * * *
BACKUP_DIR=/backups
BACKUP_RETENTION_DAYS=7
PROMETHEUS_ENABLED=false
ALERT_WEBHOOK_URL=
VITE_API_BASE=
TZ=UTC
```

## GitHub Actions

Pin third-party Actions to commit SHAs; least-privilege permissions per job (`contents: read` for CI, write only in release job). Commit `Cargo.lock` and use `--locked`.

### `ci.yml`

On PRs and pushes including `feat/rust-backend` and `main`:

- Backend: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (request `components: clippy, rustfmt` from setup-rust action), install/provide `protoc`
- Postgres 19 + Valkey services for DB/cache tests; DB tests serial or transaction-isolated
- Diesel migration test: `diesel setup`, `diesel migration revert --all`, `diesel migration run` (every down.sql tested)
- Backup smoke: run `backup-once`, restore dump into scratch DB, verify schema/row counts + retention cleanup with synthetic old files
- Additional tests: range validation, cache/generation behavior, SSE/pubsub fallback, advisory lock single-flight, waiting dedupe, protobuf fixture differential tests, and migration from a fresh schema baseline
- Frontend: `npm ci`, typecheck, build (no Cloudflare plugins)
- Docker build validation for both images, no push (validates Alpine/musl + `pg_dump --version` 19)
- **Compose end-to-end smoke test:** start stack, run migrations/poll, verify frontend loads, tab routes work, `/api/events` SSE event received, manual refresh works
- **Failure-injection tests:** Valkey down (API still serves), Postgres down (readiness fails cleanly), H&G unreachable (error snapshot + UI banner)
- Frontend browser smoke test (Playwright or equivalent) for tabs/SSE/refresh if practical
- Required `cargo audit` (or explicit allowlist) + `cargo deny`/Dependabot/Renovate policy
- Add `rust-toolchain.toml`; pin production image digests; optional SBOM/provenance validation

### `diesel-test.yml`

Reusable Postgres 19 migration workflow with pg_dump/client matching 19 and up/revert/re-run checks.

### `build-and-release.yml`

Triggers:

- tags `v*` (keep nightly tags prefixed `nightly-` or otherwise not matching `v*`)
- nightly schedule `0 2 * * *`
- `workflow_dispatch` (release mode requires an existing tag/tag input, not a branch ref; default nightly otherwise)

Images:

- `ghcr.io/x-rays5/hng-stats-backend`
- `ghcr.io/x-rays5/hng-stats-frontend`

Release tags for `v1.1.1`:

- `v1.1.1`
- `v1.1`
- `v1`
- `latest`

Process:

- Use a matrix or two build jobs pushing by digest; only after **both** images succeed, run `imagetools create` to apply/update all semver + `latest` tags and create GitHub Release. Never create release/tag if one image failed.
- Nightly: version `{Cargo.toml version}-nightly-YYYYMMDD`; idempotent git tag creation/check; push only after both images succeed; only run when commits exist since last nightly.
- `latest` must not move for prerelease/nightly tags.
- Workflow `concurrency` with `cancel-in-progress: false` to serialize tags/nightly sharing `latest`.
- Optional provenance/SBOM requires `id-token: write`/`attestations: write`.
- **Public GHCR packages (confirmed):** images are `ghcr.io/x-rays5/hng-stats-backend` and `ghcr.io/x-rays5/hng-stats-frontend`; make packages public so compose can pull without credentials.
- **Multi-arch (confirmed):** build/push `linux/amd64,linux/arm64` for both images using Buildx/QEMU; all base images (`rust:alpine`, `node:alpine`, `nginx:alpine`, `alpine`, `postgres:alpine`, `valkey:latest`) are multi-arch; CI validates native amd64 and buildx cross-build for both.

## Implementation phases

1. **Phase 1 — Repository restructure**
   - Move React app to `frontend/`; remove Cloudflare plugin/scripts/tsconfig coupling; add dev proxy
   - Create `backend/` Rust crate skeleton; preserve Worker code in git history
   - Add `.dockerignore`, `.env.example`

2. **Phase 2 — Backend foundation**
   - Config validation (secrets redacted), tracing, axum health/ready with explicit AppState
   - Diesel async pool + advisory-locked embedded migrations
   - Postgres schema/indexes + `sample_raw_snapshots`

3. **Phase 3 — Protocol fixtures + collector port**
   - Capture sanitized wire fixtures; write `.proto` + prost differential tests
   - Port framing/crypto/login/chat/settings/geo/collector with bounds, cancel-safe I/O, timeout constants, deterministic concurrency
   - Advisory-locked poll single-flight, transaction ordering, idempotent upserts

4. **Phase 4 — API parity + Valkey + SSE**
   - All endpoints with exact JSON contract + JSON error fallback
   - Golden contract tests from Worker fixtures
   - Valkey fail-fast cache/pipeline/pub-sub + generation keys + shared refresh limiter
   - SSE with cancellation, heartbeat, named events, no-store/no-cache consistency

5. **Phase 5 — Scheduler + backups**
   - `tokio-cron-scheduler` poll job + graceful scheduler shutdown
   - Backup job: advisory lock, env-based credentials, atomic/fsync/chmod, verify dump, retention, `backup-once`
   - Bounded graceful SIGTERM handling

6. **Phase 6 — Frontend integration**
   - API base/same-origin proxy, SSE hook + polling fallback + error states
   - Lazy all tabs/Recharts, error boundary, memoized rows, smaller favicon
   - Nginx config with DNS resolver, SSE settings, caching, gzip, security headers

7. **Phase 7 — Docker + compose**
   - Backend/frontend Dockerfiles (non-root, matching pg_dump, cargo-chef)
   - Compose with Postgres 19 + Valkey + volumes/healthchecks/stop grace period
   - Deployment docs

8. **Phase 8 — CI/CD**
   - `ci.yml`, `diesel-test.yml`, `build-and-release.yml`
   - Two-image digest-then-tag release flow, nightly + concurrency guard

9. **Phase 9 — Cutover (fresh DB confirmed)**
   - Start fresh Postgres (DB wipe is fine; no D1 history import)
   - Deploy compose stack with the single frontend nginx entrypoint, verify live polling/API/SSE and smoke restore
   - Keep Worker available until Rust stack handles live polling + history for at least 24h; then switch domain/proxy and retire Cloudflare config/scripts
   - Rollback plan: switch reverse proxy/DNS back to Cloudflare; document API additive/backward-compatible rolling updates so frontend/backend images can update independently

10. **Phase 10 — Hardening & operations**
    - Soak/load test, restore drill, backup free-space test
    - Configure alerting webhook + Docker log rotation; verify disk usage
    - Optional metrics dashboards, image scans, SBOM/provenance, Dependabot/Renovate, rust-toolchain.toml
    - Update docs/runbook/DEPLOYMENT.md with TLS, backup/restore, role setup, secret rotation, cutover/rollback

## Confirmed decisions

- Fresh Postgres database (DB wipe fine; no D1 history import)
- GHCR images `ghcr.io/x-rays5/hng-stats-backend` and `ghcr.io/x-rays5/hng-stats-frontend`, public
- Single public entrypoint via frontend nginx on `8080:80`; backend internal
- PostgreSQL and Valkey track latest upstream releases/Alpine variants; verify tags in CI
- Multi-arch images: `linux/amd64` + `linux/arm64`
- Multiple Postgres roles: `hng_migrate` (DDL) and `hng_app` (runtime DML)
- Refresh endpoint bearer-only (`?token=` removed)
- `SETTINGS_URL` fully configurable; no hardcoded upstream target/fallback leaks
- Backups are local disk/volume only; external host backup handles offsite retention
- TLS terminator is optional and out of scope for this repo

## Open decisions

- Frontend host port `8080:80` confirmed; Cloudflare shutdown is handled separately by the owner when ready

## Implementation-time verification (not user decisions)

- Verify current upstream image tags (`postgres:alpine`, `valkey/valkey:latest`/Alpine variant) exist, are multi-arch, and match the latest upstream releases at implementation time
- Verify Postgres latest official image data-directory/volume mount point (Postgres 18+ images use `/var/lib/postgresql` layout rather than `/var/lib/postgresql/data`) and matching `pg_dump` client major in backend Alpine runtime
