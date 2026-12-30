# HNG // STATS

Live telemetry dashboard for the Heroes & Generals community revival server Sunrise. See how many players are online, how the war is going, what matchmaking and the action servers are doing, how the player economy looks, and which infrastructure endpoints are healthy.

![HNG // STATS dashboard overview](docs/screenshots/overview.png)

## What it offers

- **Live overview** - total online players, players in war, war signups, matchmaking queue, in-match/in-launcher counts, and peak players for the selected period.
- **War command center** - faction standings, victory points, capitals held, casualties, win rates, and war army totals scoped to the currently active war across overview, map, trends, and army resources; the History sub-tab still exposes all recorded wars.
- **Interactive war map** - every battlefield city and supplyline connection drawn from the client map layout, live territory control, capitals, battle, skirmish, and action-game markers, per-faction assault team counts, fun/unfun battle markers using Battle Director ticket criteria (derived from the H&G Tools Fun Battle Calculator), Auto-Resolver winner projection weighted by per-unit Warfund resupply costs downloaded from the game files, live AR countdown timers for fun battles (activation + 6h 10m 30s "battle is starting" phase, separate from the 10m getting-ready phase), clickable battle/skirmish modal with live army resource totals, fun checks, and AR projections, per-battle background Web Push ending/ended alerts with an audible ping, an auto-alerts option that subscribes every battle becoming active while the tab is open, zoom/pan/hover details, and fullscreen mode for the map plus sidebar.
- **Assault teams catalogue** - full game-file-driven reference for every assault-team type grouped across factions: localized names/descriptions, branch, level, speed, vision, command points, attack/transport radii, server Gold/Warfund buy and resupply prices, Warfund bonuses, personnel/vehicle counts, composition, upgrade links, raw template fields, progression levels, and resource categories.
- **Weapons and vehicles armory** - game-file-driven catalogues for infantry weapons, ammunition, modifications, and vehicles: localized names/descriptions, server Gold/Credit buy and repair prices, raw weapon stats, damage per magazine, DPS, hits-to-kill, TTK and falloff charts with raw damage and hits-to-kill curves, armor damage/DPS and penetration, sway/recoil handling stats, one-magazine recoil spray patterns, bullet-drop/aim-compensation charts, cone-of-fire toggle (off by default because CoF is currently disabled in-game), loadout ammo/modifier selectors, wear/field-maintenance costs, hit-location and badge multipliers from `combatbadgetemplate` (Heavy Set, Fast Reload/Gunner, Iron Fist / Infantry First, Grenadier), vehicle durability/mobility stats, mounted weapons with ammo, and vehicle upgrades. Data is downloaded dynamically from the game file servers and served separately at `/api/armory`.
- **Deployment advisor (POC)** - infantry-focused proof of concept that ranks live battles and individual supply-line skirmishes for your faction, assault-team class, and unit tier using remaining resources, tier-level counter matchups, flat participation/victory bonuses, class-pooled Warfund bounties, expected win probability from faction win rate + equipment favor + attack/defense side, morale costs, Veteran membership (+75% toggle), and expected net WF/ROI after estimated resupply consumption. Includes faction-opponent and engagement filters, multi-AT distribution plans, persisted settings, and excludes ending engagements plus ground engagements cut off from the friendly supply network (flying units can still reach encircled battlefields). You can also mark engagements with the ATs you intend to send; multiple AT types for the same city are combined into one deployment commitment entry and any AT type can be added manually. Committed ATs above your manual AT count are projected into the battle pool immediately as if already sent, your AT count for each type is manually adjustable (no automatic matching), and your existing ATs count toward your pool share while the battle stays eligible for adding more. For assault battles, expanded details show each existing attack line into the town with the friendly and enemy AT types and counts on it, and recommend up to two existing friendly lines whose next-AT share is within 65% of the best available line; lines and whole battles can be excluded from advice per war (restorable from the Excluded battles panel) and excluded entries are ignored until re-enabled, while quiet lines are never suggested because joining one would open a new line (air units cannot select specific lines and are assigned randomly). The page uses War-style sub-tabs (`/advisor/board`, `/advisor/commitments`, `/advisor/manual`): the Assault Board combines the Distribution Plan summary and Planned-only filter with the ranked battle list, Commitments holds the manual city entries, and Field Manual holds the Unit Counter Profile, Score Model, and Tag Legend. Score focus is fixed to Warfund farm (75/15/10). Runs entirely client-side from the latest snapshot; calibration is focused on Infantry, while other classes use rougher class-based estimates.
- **War history and playback** - per-war evolution charts and permanent war-map playback (5-minute frames for each war's first hour, hourly after) starting on the first frame, with adjustable playback speed, zoom/pan, and fullscreen mode, including the first and last frame of every recorded war.
- **Matchmaking and activity** - sessions, queue and wait times, action-server capacity and utilisation, action-game activity, server-created missions, and monitor wars.
- **Player economy** - server-reported average and median gold, credits, and warfunds balances for currently online players, with history.
- **Server health** - uptime, latency, HTTP status, geo/ISP, country distribution, and gateway versions/clock offsets for game, chat, file, action, and web endpoints.
- **Live by default** - the backend keeps the same persistent push subscriptions as the Flash client for war-map state, hosting centers, and resource changes, refreshes battle details every 10 seconds, and streams updates into the dashboard. Live data is served from Valkey, with write-through to PostgreSQL on a configurable interval (5 minutes by default), plus dark/light themes, responsive layouts, and direct links for every view.
- **Aggregate-only data** - stores only counts and server/game stats, never individual or identifying player data.

Take the full visual tour in [docs/SHOWCASE.md](docs/SHOWCASE.md).

## Quick start

Requirements: Docker Engine with Compose v2.

```bash
cp .env.example .env
# Set POSTGRES_PASSWORD, HNG_APP_PASSWORD, HNG_USER, HNG_PASS, REFRESH_TOKEN
docker compose up -d --build
```

Open `http://localhost:8080` (the frontend binds to `127.0.0.1` by default; set `HOST_BIND_IP` / `FRONTEND_PORT` if needed).

- Using a different server? Set `SETTINGS_URL` in `.env`.
- Production? Copy to `.env.prod` (`chmod 600`), pass `--env-file .env.prod` to every `docker compose` command, pin `HNG_BACKEND_IMAGE` / `HNG_FRONTEND_IMAGE` release tags, set `ALLOWED_ORIGIN` to your HTTPS origin, and configure `ALERT_WEBHOOK_URL`; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- Putting a TLS reverse proxy in front? Required for public hosts; disable response buffering for `/api/events` so live updates stay live. nginx already sets a strict CSP and security headers.
- Want background battle notifications while the site is closed? Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in `.env`; Web Push requires HTTPS outside localhost.
- Need the full list of settings? See [`.env.example`](.env.example).

## Documentation

- [Showcase](docs/SHOWCASE.md) - screenshots and a tour of every view
- [Technical reference](docs/REFERENCE.md) - architecture, data collection, storage and retention, API, configuration, database roles, backups
- [Development guide](docs/DEVELOPMENT.md) - local development, tests, war-map layout updates, CI/CD, project layout
- [Deployment and operations](docs/DEPLOYMENT.md) - production deployment, soak checks, backup/restore, cutover, rollback, secret rotation

## Privacy and data

HNG // STATS is built around aggregate telemetry only. It does not store individual player profiles, usernames, chat messages, or any identifying player data. The dashboard reports counts and server/game statistics such as online players, faction totals, battle states, matchmaking queues, economy averages, and infrastructure health, including public endpoint details and ISP/country enrichment for monitored servers.

- The site loads **Cloudflare Web Analytics** (`static.cloudflareinsights.com/beacon.min.js`) to collect cookieless page-view and performance metrics for the site operator. It is the only third-party analytics script on the page; there are no ads, tracking pixels, or player accounts.
- Browser preferences (theme, active tab, per-battle alert watchlist, and auto-alerts setting) stay in `localStorage`
- **Optional Web Push alerts** store the browser push endpoint, its public `p256dh`/`auth` encryption keys, battlefield ID/name, war ID, and last alerted battle state in PostgreSQL (`push_subscriptions`). These records are used only to deliver battle ending/ended notifications, are deleted when alerts are disabled or the battle/war ends, and contain no player identifiers. Push payloads include only the battle name, state, and link path.
- Only aggregate counts, server/game stats, and those optional Web Push subscription records are stored in PostgreSQL and cached live in Valkey
- Compact 5-minute telemetry history is kept unlimited by default
- Raw full JSON snapshots are pruned after 30 days by default
- Live state is cached in Valkey and written through to PostgreSQL every 5 minutes by default
- War-map history is stored permanently at 5-minute resolution for each war's first hour, then hourly resolution

## License

See [LICENSE](LICENSE).
