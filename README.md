# HNG // STATS

Heroes & Generals telemetry dashboard hosted on Cloudflare:

- **Worker (TypeScript)** polls game + IRC servers every **5 minutes** via Cron Trigger.
- **D1** stores time-series snapshots and per-server status history.
- **Pages (React + Vite + Tailwind v4 + shadcn/ui + Recharts)** renders the dashboard and server status page.
- Server endpoints and IRC server are discovered dynamically from `http://game.hng-group.com/settings.js`.

## What it collects

Every 5 minutes:

- Game server `QueryServerInfo`: total online players, `playersInWar`, version, server time.
- War catalogue: active war(s), all faction stats (war participants, victory points, battlefields, battles won/lost, losses, deployed command points, etc.).
- IRC: total IRC users, channel count, and per-faction online counts from the faction channels:
  - `#unitedstates<warId>`
  - `#germany<warId>`
  - `#soviet<warId>`
- Per-server probes: settings endpoint, every discovered game gateway, every discovered IRC server — status (`up` / `degraded` / `down`), latency, version, usage, and error.

Self adjustments:

- `onlineplayers` is queried before login so it excludes the poller's own game session.
- IRC total users subtracts 1 for the poller's IRC connection.
- Faction IRC channel counts subtract the poller's own nick(s).

No player names or IRC nick lists are stored; only aggregate counts and server/game stats.

## Project layout

```text
hng-stats/
├─ worker/
│  ├─ src/
│  │  ├─ index.ts          # Worker fetch + scheduled handlers, API routes
│  │  ├─ collect.ts        # poll orchestration, self adjustments, snapshot
│  │  ├─ hng.ts            # QueryServerInfo, login2, war catalogue
│  │  ├─ irc.ts            # IRC auth, JOIN, NAMES, 251/254 handling
│  │  ├─ settings.ts       # settings.js dynamic server discovery
│  │  ├─ chunk.ts          # H&G chunk framing
│  │  ├─ proto.ts          # protobuf varint/field encoding/decoding
│  │  ├─ crypto.ts         # SHA-1, HMAC-SHA-1, base64, latin1 helpers
│  │  ├─ reader.ts         # buffered byte/line reader
│  │  ├─ transport.ts      # cloudflare:sockets TCP adapter
│  │  ├─ db.ts             # D1 insert/query/downsample, status queries
│  │  ├─ types.ts
│  │  └─ util.ts
│  ├─ test/
│  │  ├─ unit.ts
│  │  ├─ integration.ts    # live poll over Node TCP adapter
│  │  └─ node-tcp.ts
│  ├─ migrations/
│  │  └─ 0001_init.sql
│  ├─ wrangler.toml
│  └─ package.json
└─ web/
   ├─ src/
   │  ├─ App.tsx
   │  ├─ main.tsx
   │  ├─ index.css
   │  ├─ hooks/useStats.ts
   │  ├─ lib/{api,colors,format,utils}.ts
   │  └─ components/
   │     ├─ ui/...          # shadcn/ui-style Radix components
   │     ├─ Header.tsx
   │     ├─ Dashboard.tsx
   │     ├─ StatusView.tsx
   │     ├─ StatCard.tsx
   │     ├─ ChartCard.tsx
   │     ├─ TimeSeriesChart.tsx
   │     ├─ RangeToggle.tsx
   │     └─ StatusBanner.tsx
   ├─ index.html
   └─ package.json
```

## Local development

### Worker

```powershell
cd D:\repos\hng-stats\worker
npm install
npx wrangler d1 execute hng-stats --local --file=migrations/0001_init.sql
```

Create `worker/.dev.vars` (gitignored, not committed):

```ini
HNG_USER="burner_username"
HNG_PASS="burner_password"
REFRESH_TOKEN="local-test-token"
```

Note: quote values containing special characters such as `#` — unquoted `#` starts a dotenv comment. Restart `wrangler dev` after editing `.dev.vars`.

Run locally:

```powershell
npm run dev
```

Test the API:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/api/health
Invoke-RestMethod -Method Post http://127.0.0.1:8787/api/refresh `
  -Headers @{ Authorization = "Bearer local-test-token" }
Invoke-RestMethod http://127.0.0.1:8787/api/latest
Invoke-RestMethod "http://127.0.0.1:8787/api/history?hours=24"
Invoke-RestMethod http://127.0.0.1:8787/api/status/latest
Invoke-RestMethod "http://127.0.0.1:8787/api/status/history?hours=24"
```

Tests:

```powershell
npm run typecheck
npm run test:unit
$env:HNG_USER="burner_username"; $env:HNG_PASS="burner_password"
npm run test:integration
```

`test:integration` uses a Node `net` TCP adapter implementing the same `TcpConnection` interface and performs a full live poll without Cloudflare.

### Web

```powershell
cd D:\repos\hng-stats\web
npm install
Copy-Item .env.example .env.development
# edit .env.development -> VITE_API_BASE=http://127.0.0.1:8787
npm run dev
```

Build for production:

```powershell
npm run build
```

## Deployment

### 1. Create D1 database and apply migration

```powershell
cd D:\repos\hng-stats\worker
npx wrangler login
npx wrangler d1 create hng-stats
```

Copy the returned `database_id` into `worker/wrangler.toml`.

```powershell
npx wrangler d1 execute hng-stats --remote --file=migrations/0001_init.sql
```

### 2. Set Worker secrets

```powershell
npx wrangler secret put HNG_USER
npx wrangler secret put HNG_PASS
npx wrangler secret put REFRESH_TOKEN
```

Use the `waaapbaap` burner account for production (war=0 allows joining all three faction channels without mutating game state).

### 3. Deploy Worker

```powershell
npx wrangler deploy
```

Note the deployed URL, e.g. `https://hng-stats.<subdomain>.workers.dev`.

The cron trigger `*/5 * * * *` is declared in `wrangler.toml` and runs automatically.

### 4. Deploy Pages frontend

```powershell
cd D:\repos\hng-stats\web
npm install
# Either create .env.production with VITE_API_BASE=<worker url>
# or set VITE_API_BASE in the Cloudflare Pages project environment variables.
npm run build
npx wrangler pages deploy dist --project-name hng-stats
```

Set Worker var `ALLOWED_ORIGIN` to the Pages origin (or keep `*`) and redeploy if needed.

## API

| Endpoint | Method | Description |
|---|---|---|
| `/api/health` | GET | Health check |
| `/api/latest` | GET | Latest full snapshot JSON or `null` |
| `/api/history?hours=24` | GET | Downsampled numeric time series; supports `from`/`to` epoch ms; max 720 hours |
| `/api/status/latest` | GET | Latest per-server status, overall status and summary counts |
| `/api/status/history?hours=24&address=...` | GET | Per-server status/latency history |
| `/api/refresh` | POST | Protected by `Authorization: Bearer <REFRESH_TOKEN>` or `?token=`; runs a poll immediately |

## Design

Blocky old-Vercel style:

- `border-radius: 0` everywhere, `1px` hairline borders, no shadows/gradients
- Light theme default, dark theme toggle
- Inter Variable UI + JetBrains Mono labels/numbers
- Palette: neutral black/white/gray + Vercel blue `#0070F3`; factions US blue, Germany amber, Soviet Union red
- Recharts line charts with square active dots, hairline gridlines, bordered flat tooltips
- shadcn/ui-style components on Radix primitives

## Storage / quotas

At 5-minute polling:

- 288 sample rows/day, ~8,640 / 30 days
- ~4 server status rows/poll → ~1,152 rows/day
- D1 free tier: 100k writes/day, 5M reads/day — far more than needed
- KV is not required; if ever desired, it can cache `/api/latest` or replace history storage with per-day blobs

## Failure behavior

- Every discovered game gateway and IRC server is probed each poll.
- If one game gateway is down/degraded, login fails over to the next reachable gateway.
- If `settings.js` is down, the last successful server list from D1 is reused, then env overrides, then hardcoded defaults.
- If all game servers are down, an error snapshot with per-server statuses is stored and the cron retries in 5 minutes.
- If IRC is down, game/war stats are still stored and the dashboard shows an IRC degraded warning.
- The dashboard shows a warning/error banner for failed polls or stale data (>15 minutes).
