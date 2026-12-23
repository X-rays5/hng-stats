# HNG // STATS - Showcase

A visual tour of the Heroes & Generals community revival telemetry dashboard. It turns live game gateway, chat, action-server, mirror, and web-service telemetry into a single real-time operations view.

> Screenshots show the dark theme with live data. Counts are a snapshot in time.

## Live overview

The landing page puts server health and activity at a glance: total online, players in war, war signups, matchmaking queue, players in match / launcher, and peak players for the selected period. Every chart is interactive with range selection (`6H` through `1Y`), toggleable legend series, and crosshair tooltips with faction share percentages.

![HNG // STATS overview dashboard](screenshots/overview.png)

## War & factions

### War overview

The war overview summarizes the current war: leading faction, victory points, capitals held, casualties, and command points, followed by a faction snapshot with online counts, signups, win rate, battles played, losses, and total deployed army strength.

![War overview with faction snapshot and army totals](screenshots/war-overview.png)

### Live war map

The war map is generated from the client `WarDatabase` and joined with live `subscribewarmapview` status:

- Every live battlefield city and supplyline connection is drawn, with unused tutorial/off-map battlefields excluded
- 13 capitals with faction ownership, victory points, and live status badges
- Territory shading clipped to battle coverage, leaving gaps where no battlefields exist
- Live battle markers and running action-game markers with player counts
- Scroll-wheel zoom, drag pan, toolbar zoom/reset, and hover tooltips for cities
- Equal-height sidebar sections for **Battles Running**, **Battles Starting**, and **Capitals**
- Battles with a running action game are excluded from the **Battles Starting** list
- Fullscreen mode expands the entire widget, including the sidebar, with a dynamically fitted viewport

![Live war map with capitals, battles, supplylines, and sidebar](screenshots/war-map.png)

Open the map in fullscreen from the button in the header:

![Fullscreen war map view](screenshots/war-map-fullscreen.png)

### War map history playback

Each recorded war expands into evolution charts for victory points, battlefields controlled, signups, casualties, and command points. The **War Map Evolution** panel plays back permanent hourly map frames, preserving the first and last frame of every war and showing ownership, active battles, and action games at each point in time.

![War map evolution playback](screenshots/war-history-evolution.png)

### War trends

Trend charts break down faction online counts, signups, victory points, battlefields controlled, wins/losses, casualties by branch, and command points over time.

![War trends charts](screenshots/war-trends.png)

### Army resources

Army logistics tracks deployed and stockpiled resources per faction, grouped into infantry/recon, armor, and air force categories.

![Army resources table](screenshots/war-logistics.png)

## Activity & matchmaking

The activity view covers concurrent sessions, in-match and in-launcher counts, deduplicated matchmaking queue and wait times, action-server capacity and utilisation, action-game activity, server-created missions, and monitor-war online counts.

![Activity and matchmaking dashboard](screenshots/activity.png)

## Currency

Currency tracking shows average and median balances for gold, credits, and warfunds, with historical balance charts.

![Currency balance dashboard](screenshots/currency.png)

## Server status

The servers view monitors the discovered infrastructure: game gateways, chat, file mirrors, action servers, and web services. It includes fleet uptime, category uptime/latency charts, per-server status with geo/ISP details, HTTP status history, country distribution, and gateway versions/clock offsets.

![Server status dashboard](screenshots/servers.png)

## How it works

```text
Game gateway / chat / action servers / file mirrors / web services
                              |
                              v
        Rust collector (axum + tokio + Diesel async)
          - persistent authenticated game session
          - 5-minute polls (configurable)
          - war-map, latency, geo/ISP enrichment
                              |
              +---------------+---------------+
              |                               |
              v                               v
     PostgreSQL 19                      Valkey cache
     - compact 5-minute samples         - latest snapshot cache
     - 30-day raw snapshots             - live invalidation pub/sub
     - permanent hourly war-map frames
              |
              v
        SSE + JSON API (/api/*)
              |
              v
  React + Vite + Tailwind v4 + Recharts SPA
  (served by a single public nginx container)
```

### Privacy and retention

- Only aggregate counts and server/game stats are stored, never individual or identifying player data
- Compact 5-minute history is kept unlimited by default (`SAMPLE_RETENTION_DAYS=0`)
- Raw snapshots are pruned after 30 days by default
- War-map history is stored permanently at hourly resolution, always keeping the first and last frame of each war
- Storage stays modest: roughly 2.5-3 GB for a year of database history at defaults

### Running locally

The fastest path is Docker Compose:

```bash
cp .env.example .env
# fill in the required credentials, then:
docker compose up -d --build
```

Open `http://localhost:8080`. See the main [README](../README.md) for a quick start, the [technical reference](REFERENCE.md) for configuration and API details, and the [deployment guide](DEPLOYMENT.md) for production operations.
