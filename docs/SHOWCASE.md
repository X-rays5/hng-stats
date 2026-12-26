# HNG // STATS - Showcase

A visual tour of the Heroes & Generals community revival telemetry dashboard. It turns live game gateway, chat, action-server, mirror, and web-service telemetry into a single real-time operations view.

> Screenshots show the dark theme with live data unless noted. Counts are a snapshot in time, and captures wait for count-up, chart draw, and panel animations to settle.

## Live overview

The landing page is a command deck rather than a wall of charts. Animated KPI cards show total online players, players in war, war signups, matchmaking queue, in-match/in-launcher counts, and peak players for the selected period. The hero **Active Players** chart sits beside live **Faction Standings** with animated victory-race bars, and the **Trend Explorer** switches between Faction Online, Faction War Signups, and Battlefields Controlled without stacking three more charts down the page. Explorer headline numbers are explicitly labelled (for example `Latest total signups`), and every chart legend shows the latest value for each series.

![HNG // STATS overview dashboard](screenshots/overview.png)

## War & factions

### War overview

The war overview summarizes the current war: leading faction, victory points, capitals held, casualties, and command points, followed by a faction snapshot with online counts, signups, win rate, battles played, command points, losses, and total deployed army strength.

![War overview with faction snapshot and army totals](screenshots/war-overview.png)

### Live war map

The war map shows the live state of the war across Europe:

- Every battlefield city and supplyline connection drawn on the map, with gaps where no battlefields exist
- 13 capitals with faction ownership, victory points, and live status badges
- Faction territory shading, live battle markers, and running action-game markers with player counts
- Scroll-wheel zoom, drag pan, animated pan-to-battle, toolbar zoom/reset, and hover tooltips for cities
- A responsive right rail for **Battles Running**, **Battles Starting**, and **Skirmishes** that fills the map height, keeps compact categories compact, and gives long lists the remaining room with internal scrolling
- Auto-alerts and fullscreen controls in the map header, with a persistent legend below the map instead of covering the map surface

![Live war map with capitals, battles, supplylines, and sidebar](screenshots/war-map.png)

### Battle details modal

Selecting a battle or skirmish opens a focus-trapped modal with live faction assault-team counts, resource composition, fun/unfun ticket checks, and the per-battle alert control.

![Battle resource modal with faction breakdown](screenshots/war-map-battle-modal.png)

### Fullscreen war map

Open the map in fullscreen from the button in the header:

![Fullscreen war map view](screenshots/war-map-fullscreen.png)

### War map history playback

Each recorded war opens into a **War Evolution** explorer for victory points, battlefields controlled, signups, casualties, and command points, followed by the **War Map Evolution** playback panel showing ownership, active battles, and action games at each point in the war.

![War map evolution playback](screenshots/war-history-evolution.png)

### War trends

The old chart wall is now a grouped **Trend Explorer** with Territory, Battles, Losses, and Command groups. Each metric shows its latest value and range delta; selecting a metric redraws one featured chart.

![War trends chart explorer](screenshots/war-trends.png)

### Army resources

Army logistics tracks deployed and stockpiled resources per faction, grouped into infantry/recon, armor, and air force categories.

![Army resources table](screenshots/war-logistics.png)

## Activity & matchmaking

The activity view combines KPI cards, an **Activity Trends** explorer for sessions, queue, wait time, action-server capacity, utilisation, players in action, mission activity, and auto-generated games, plus a **Live Matchmaking** snapshot with session and capacity split bars. Auto-generated game types and monitor wars remain below as compact tables.

![Activity and matchmaking dashboard](screenshots/activity.png)

## Currency

Currency tracking shows average and median Gold, Credits, and Warfunds balances. The **Balance Trends** explorer switches between all three currencies in one chart panel instead of stacking three more charts.

![Currency balance dashboard](screenshots/currency.png)

## Server status

The servers view monitors the discovered infrastructure: game gateways, chat, file mirrors, action servers, and web services. It includes a **Network Trends** explorer for fleet uptime, category uptime, and category latency, followed by per-server status with geo/ISP details, HTTP status history, country distribution, and gateway versions/clock offsets.

![Server status dashboard](screenshots/servers.png)

## Deployment advisor

The **Deployment Advisor** ranks live assaults and supply-line skirmishes by expected Warfund value, builds a greedy multi-AT distribution plan, and projects manual deployment commitments into the same battle math.

### Assault Board

The mission setup rail stays sticky while the Assault Board shows the distribution plan, top pick, and ranked engagements. Starting battles no longer carry a redundant `BATTLE STARTING` tag; only running battles and skirmishes are badged.

![Deployment Advisor assault board](screenshots/advisor-board.png)

### Candidate details

Expanding a candidate reveals the full ledger: recommended attack line, warfund math, force composition, and expected outcome.

![Deployment Advisor candidate details](screenshots/advisor-candidate-details.png)

### Deployment commitments

The Commitments tab keeps one combined city entry with manual AT counts and per-type removal.

![Deployment Advisor commitments](screenshots/advisor-commitments.png)

### Field manual

The Field Manual keeps reference sections collapsed until opened, with the selected unit's counter profile, score model, and tag legend.

![Deployment Advisor field manual](screenshots/advisor-field-manual.png)

## Light theme

The same monochrome brutalist system is available in light mode, with black primaries, neutral surfaces, and game-faction colours preserved.

![HNG // STATS overview in light theme](screenshots/overview-light.png)

## Responsive layout

The layout reflows for mobile: the primary nav scrolls horizontally, KPI cards collapse to two columns, the trend explorer becomes a horizontal/vertical metric list above its chart, and the war map rail moves below the map.

<table>
  <tr>
    <td valign="top"><img src="screenshots/mobile-overview.png" width="280" alt="Mobile overview layout"></td>
    <td valign="top"><img src="screenshots/mobile-war-map.png" width="280" alt="Mobile war map layout"></td>
    <td valign="top"><img src="screenshots/mobile-advisor.png" width="280" alt="Mobile deployment advisor header and mission setup"></td>
  </tr>
</table>
