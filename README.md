# HNG // STATS

Heroes & Generals telemetry dashboard deployed as **one Cloudflare Worker** with static assets:

- **Cloudflare Vite plugin v2** (`@cloudflare/vite-plugin`) builds the React frontend and Worker together into one Build Output.
- **`cf` CLI** (`cf dev`, `cf build`, `cf deploy`) handles development and deployment.
- **Worker** polls game, chat, and service endpoints every **5 minutes** via Cron Trigger.
- **D1** stores time-series snapshots and per-server status history.
- **React + Vite + Tailwind v4 + shadcn/ui-style Radix components + Recharts** frontend is served by the same Worker.
- Server endpoints and IRC server are discovered dynamically from `http://game.hng-group.com/settings.js`.

There is no separate Pages project: `/api/*` runs the Worker, and everything else is served as static assets from the same Worker (`notFoundHandling: "single-page-application"`).

## What it collects

Every 5 minutes:

- Game server `QueryServerInfo`: total online players, version, server time. The server's `playersInWar` field is always 0, so players in war are derived from the summed faction war-channel chat counts instead.
- War catalogue: active war(s), all faction stats (war signups/roster, victory points, battlefields, battles won/lost, losses, deployed command points, owned major cities, faction bonus, etc.). Signup counts are shown separately from live online counts.
- Chat service: channel count and per-faction online counts from the faction war channels:
  - `#unitedstates<warId>`
  - `#germany<warId>`
  - `#soviet<warId>`
- All endpoint categories:
  - **Game gateways** from `flash_dynhttp` / `web_entrance` (TCP + `QueryServerInfo`)
  - **Chat server** from `ircserver` (protocol auth + channel counts)
  - **File download mirrors** from `unique_file_servers` (`fs1`–`fs6`, HTTP HEAD of the locale file)
  - **Web services**: `settings.js`, `tileserver`, `account_url`, plus any extra `hng-group.com` hostnames found in `settings.js`
  - **Action servers**: retrieved dynamically from the game protocol via `SubscribeHostingCenterInfoView` (IP + hosting center name) and `MonitorLoadRequest` (free/busy/reserved slots, running missions, players per hosting center)
- Monitor load extras from `MonitorLoadRequest`: concurrent sessions vs action/lobby sessions, matchmaking queue size, waiting-time aggregates, active/total skirmish and assault missions, per-faction monitor online counts, army resources per faction, auto-generated mission counts, and currency averages/medians. Stored in the `monitor_samples` table (one row per poll) and merged into `/api/history`.
- Waiting-time entries are repeated per hosting center in `MonitorLoadResponse`, so waiting players are deduplicated across centers (max count per queue group) instead of summing every center row.
- Server locations: hostnames resolved via DNS-over-HTTPS, IP geolocation + ISP via `ip-api.com/batch` (cached in KV for 30 days; DNS cached 24h)
- Per-server probes include status (`up` / `degraded` / `down`), latency, version, usage, country, IP, HTTP status, and error.
- Status history is aggregated by `/api/status/trends` into uptime and average-latency buckets by category, plus per-server uptime/latency summaries and HTTP status counts.

Self adjustments:

- `onlineplayers` is queried before login so it excludes the poller's own game session.
- IRC total users subtracts 1 for the poller's IRC connection.
- Faction IRC channel counts subtract the poller's own nick(s).

No player names or IRC nick lists are stored; only aggregate counts and server/game stats.

## Project layout

```text
hng-stats/
├─ cloudflare.config.ts       # Worker config (bindings, triggers, assets behavior)
├─ vite.config.ts             # React + Tailwind + Cloudflare Vite plugin
├─ package.json               # Single root project (frontend + Worker + tests)
├─ tsconfig.json              # Frontend/type config
├─ tsconfig.worker.json       # Worker type config
├─ index.html
├─ public/favicon.ico         # site favicon + header logo (hng.ico)
├─ src/                       # React frontend
│  ├─ App.tsx
│  ├─ main.tsx
│  ├─ index.css
│  ├─ hooks/useStats.ts
│  ├─ lib/{api,colors,format,stats,utils}.ts
│  └─ components/
│     ├─ ui/...               # shadcn/ui-style Radix components
│     ├─ Header.tsx
│     ├─ Dashboard.tsx        # Overview tab
│     ├─ WarView.tsx          # War & factions tab
│     ├─ ActivityView.tsx     # Activity & matchmaking tab
│     ├─ StatusView.tsx       # Servers tab (status + network telemetry)
│     ├─ StatCard.tsx
│     ├─ StatGrid.tsx
│     ├─ ChartCard.tsx
│     ├─ TimeSeriesChart.tsx
│     ├─ RangeToggle.tsx
│     └─ StatusBanner.tsx
└─ worker/                    # Worker backend
   ├─ index.ts                # fetch + scheduled handlers, API routes
   ├─ collect.ts              # poll orchestration, self adjustments, snapshot
   ├─ hng.ts                  # QueryServerInfo, login2, war catalogue
   ├─ irc.ts                  # IRC auth, JOIN, NAMES, 251/254 handling
   ├─ settings.ts             # settings.js dynamic server discovery
   ├─ chunk.ts                # H&G chunk framing
   ├─ proto.ts                # protobuf varint/field encoding/decoding
   ├─ crypto.ts               # SHA-1, HMAC-SHA-1, base64, latin1 helpers
   ├─ reader.ts               # buffered byte/line reader
   ├─ transport.ts            # cloudflare:sockets TCP adapter
   ├─ db.ts                   # D1 insert/query/downsample, status queries
   ├─ cache.ts                # KV latest/status cache helpers
   ├─ geo.ts                  # DNS-over-HTTPS + ip-api batch country lookup (KV cached)
   ├─ types.ts
   ├─ util.ts
   ├─ migrations/0001_init.sql
   ├─ migrations/0002_server_monitor_categories.sql
   ├─ migrations/0003_monitor_stats.sql
   ├─ migrations/0004_server_isp.sql
   ├─ migrations/0005_reset_waiting_stats.sql
   ├─ migrations/0006_backfill_players_in_war.sql
   └─ test/
      ├─ unit.ts
      ├─ integration.ts       # live poll over Node TCP adapter
      └─ node-tcp.ts
```

`cloudflare.config.ts` uses `cf/config` bindings:

- `DB`: D1 binding (`hng-stats`)
- `CACHE`: KV namespace binding (`hng-stats-cache`) — caches `/api/latest` and `/api/status/latest`
- `HNG_USER`, `HNG_PASS`, `REFRESH_TOKEN`: secrets (`bindings.secret()`)
- `ALLOWED_ORIGIN`, `SETTINGS_URL`: text vars
- Trigger: `triggers.scheduled({ schedule: "*/5 * * * *" })`
- Assets: SPA fallback + `runWorkerFirst: ["/api/*"]`
- Smart Placement: `placement: { mode: "smart" }`
- Workers Cache: `cache: { enabled: true, crossVersionCache: true }`
- Observability:
  - Workers Logs enabled, `headSamplingRate: 1`, `invocationLogs: true`, `persist: true` (dashboard logs)
  - Workers Traces enabled, `headSamplingRate: 1`, `persist: true`
  - Workers Issues enabled
  - Query strings redacted from logs/traces (`redactQueryString: true`)

## Local development

Node.js latest LTS is required. Install root dependencies:

```powershell
cd D:\repos\hng-stats
npm install
```

Create `.dev.vars` in the project root (gitignored, not committed):

```ini
HNG_USER="burner_username"
HNG_PASS="burner_password"
REFRESH_TOKEN="local-test-token"
```

Note: quote values containing special characters such as `#` — unquoted `#` starts a dotenv comment.

Authored local secrets are declared as `bindings.secret()` in `cloudflare.config.ts` and loaded by `cf dev` from `.dev.vars`.

Initialize the local D1 database:

```powershell
npm run db:migrate:local
```

`db:migrate:local` uses the placeholder database ID in `cloudflare.config.ts` (`11111111-1111-4111-8111-111111111111`) against the local simulation only. Replace the ID in `cloudflare.config.ts` for production.

Start the dev server (Vite frontend + Worker in the Workers runtime, same origin):

```powershell
npm run dev
```

Open `http://localhost:5173/`. The frontend calls same-origin `/api/*`, so no API base URL configuration is needed.

The UI is split into four tabs so each area stays readable:

- **Overview**: live KPIs + active players, faction online, faction war participants, battlefields controlled.
- **War**: faction snapshot table, share/bonus/casualties/command-points/capitals charts, army resources.
- **Activity**: sessions, queue, waiting times, action capacity/utilisation, missions, auto-generated missions, currency, monitor wars.
- **Servers**: single status table with category filters (`All`, `Game`, `Chat`, `File`, `Action`, `Web`), uptime/latency charts, country distribution, HTTP status history, and gateway version/clock drift. The UI labels the chat service as "Chat" throughout.

Test the API:

```powershell
Invoke-RestMethod http://localhost:5173/api/health
Invoke-RestMethod -Method Post http://localhost:5173/api/refresh `
  -Headers @{ Authorization = "Bearer local-test-token" }
Invoke-RestMethod http://localhost:5173/api/latest
Invoke-RestMethod "http://localhost:5173/api/history?hours=24"
Invoke-RestMethod http://localhost:5173/api/status/latest
Invoke-RestMethod "http://localhost:5173/api/status/history?hours=24"
Invoke-RestMethod "http://localhost:5173/api/status/trends?hours=24"
```

Tests:

```powershell
npm run typecheck
npm run test:unit
$env:HNG_USER="burner_username"; $env:HNG_PASS="burner_password"
npm run test:integration
```

Build / preview / deploy dry run:

```powershell
npm run build
npx vite preview
npx cf deploy --dry-run
```

`npm run build` runs type-checking and `cf build`, producing structured Build Output in `.cloudflare/output/`.

## Deployment

### 1. Authenticate

```powershell
cd D:\repos\hng-stats
npx cf auth login
```

### 2. Create D1 database and apply migration

```powershell
npx cf d1 create --name hng-stats
```

Copy the returned database ID into `cloudflare.config.ts` and replace:

```ts
DB: bindings.d1({
  name: "hng-stats",
  id: "<YOUR_DATABASE_ID>",
}),
```

Apply the migration:

```powershell
npx cf d1 migrations apply <YOUR_DATABASE_ID> --dir worker/migrations
```

`cf d1 migrations apply` targets the remote database by default; pass `--local` for local only.

### 3. Create KV namespace for cache

```powershell
npx cf kv namespaces create --title hng-stats-cache
```

Copy the returned namespace ID into `cloudflare.config.ts` and replace:

```ts
CACHE: bindings.kv({
  id: "<YOUR_KV_NAMESPACE_ID>",
}),
```

Local development works with the placeholder ID already in `cloudflare.config.ts`.

### 4. Deploy Worker + frontend together

First deploy with secrets (dotenv format, same keys as `.dev.vars`):

```powershell
npx cf deploy --secrets-file .dev.vars
```

Or set secrets individually with `npx cf workers secrets update HNG_USER` etc., then:

```powershell
npm run deploy
```

`npm run deploy` runs type-checking and `cf deploy`, which builds the Vite project and deploys the Worker with static assets. The cron trigger `*/5 * * * *` is part of `cloudflare.config.ts` and runs automatically.

For Workers Builds CI, use Deploy command `npm run deploy:ci` to apply new production D1 migrations automatically before deploying production. Use Preview command `npm run preview:ci` to apply migrations to the separate preview D1 database and deploy the Preview. D1 migrations are additive/idempotent: already-applied files are tracked in `d1_migrations`.

Previews are isolated from production via `defineConfig(({ isPreview }) => ...)` in `cloudflare.config.ts`:

| Resource | Production | Preview |
|---|---|---|
| D1 | `hng-stats` (`d6284fb2-7138-4280-96a9-c763dfbddaaa`) | `hng-stats-preview` (`eb0e5b83-8e56-4b1b-b31a-feb5acd9b405`) |
| KV | `hng-stats-cache` (`7f553452b2104b32a3def91990695d15`) | `hng-stats-cache-preview` (`58e1909555e245758f18d2fd2bb4f9ea`) |

Previews do not define the cron trigger. Preview runtime secrets must be configured separately in the dashboard under Previews Base Settings → Variables and Secrets.

Production account: use the `waaapbaap` burner (war=0 allows joining all three faction channels without mutating game state).

### Worker settings configured in `cloudflare.config.ts`

- Observability / Workers Logs: enabled, 100% sampling, invocation logs enabled, persisted to Cloudflare dashboard
- Workers Traces: enabled, 100% sampling, persisted
- Workers Issues: enabled
- Smart Placement: `mode: "smart"` (runs the Worker closer to the game/IRC backends where beneficial)
- Workers Cache: enabled with `crossVersionCache: true`; API responses already set `Cache-Control`
- Query strings redacted in logs/traces

**Build cache** is a separate Workers Builds setting (for Git-connected builds): after connecting the repo under Workers & Pages → Settings → Build, enable **Settings → Build → Build cache** in the dashboard. It is not part of `cloudflare.config.ts` when deploying via CLI.

### Optional dashboard verification after deploy

- Workers & Pages → `hng-stats` → Observability: logs/traces should appear for fetch + cron invocations.
- Settings → General: Smart Placement enabled.
- Workers Logs: invocation logs present; query strings redacted.
- Issues: available for failed invocations/5xx/uncaught exceptions.
- If using Workers Builds (Git integration): Settings → Build → Build cache enabled.

## API

| Endpoint | Method | Description |
|---|---|---|
| `/api/health` | GET | Health check |
| `/api/latest` | GET | Latest full snapshot JSON or `null` (KV cached, falls back to D1) |
| `/api/history?hours=24` | GET | Downsampled numeric time series; supports `from`/`to` epoch ms; max 720 hours |
| `/api/status/latest` | GET | Latest per-server status, overall status and summary counts (KV cached, falls back to D1) |
| `/api/status/history?hours=24&address=...` | GET | Per-server status/latency history |
| `/api/status/trends?hours=24` | GET | Aggregated uptime/latency buckets by category and per-server uptime, latency and HTTP status summaries |
| `/api/refresh` | POST | Protected by `Authorization: Bearer <REFRESH_TOKEN>` or `?token=`; runs a poll immediately |

## Design

Vercel-style dashboard structure combined with elevated brutalism:

- Monochrome Vercel-style surfaces: pure white light mode, black + dark grey dark mode, `border-radius: 0` everywhere
- Thick 2px borders + close-contrast monochrome offset shadows (light gray on white, dark gray on charcoal), instant-invert buttons/toggles
- Monochrome contrast accent: near-black `#18181b` (light) / muted zinc `#a1a1aa` (dark)
- Exposed stat grid with visible cell rules; mono `// tag` labels; heavy uppercase headings
- Inter Variable UI + JetBrains Mono labels/numbers
- Faction chart colors: US blue, Germany amber, Soviet Union red
- Recharts line charts with square active dots, gridlines, hard-bordered flat tooltips
- Dark theme: black canvas, dark grey cards, dark grey borders and near-surface shadows
- Theme follows system `prefers-color-scheme` by default; manual toggle stores an explicit override
- shadcn/ui-style components on Radix primitives

## Storage / quotas

At 5-minute polling:

- 288 sample rows/day, ~8,640 / 30 days (+ 288 monitor_samples rows/day)
- ~34 server status rows/poll → ~9,800 rows/day
- D1 free tier: 100k writes/day, 5M reads/day — far more than needed
- KV cache: `/api/latest` and `/api/status/latest` are cached under `hng-stats:latest:v1` / `hng-stats:status:latest:v1` with a 600s TTL.
  - Warmed after every poll (including error snapshots), ~576 writes/day — under the KV free 1,000 writes/day limit.
  - Reads return `X-Cache: HIT` when served from KV, otherwise `MISS` (or `BYPASS` when no KV binding is present) and fall back to D1 then populate KV.
  - History endpoints continue to query D1 directly (SQL time ranges/downsampling).

## Failure behavior

- Every discovered game gateway and IRC server is probed each poll.
- If one game gateway is down/degraded, login fails over to the next reachable gateway.
- If `settings.js` is down, the last successful server list from D1 is reused, then env overrides, then hardcoded defaults.
- If all game servers are down, an error snapshot with per-server statuses is stored and the cron retries in 5 minutes.
- If the chat service is down, game/war stats are still stored and the dashboard shows a chat degraded warning.
- The dashboard shows a warning/error banner for failed polls or stale data (>15 minutes).




