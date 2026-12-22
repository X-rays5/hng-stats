import { enrichServerSamples } from "./geo";
import {
  HngClient,
  loginHng,
  type HngSession,
  type HostingCenterInfo,
  type MonitorLoad,
  type MonitorWaitingTime,
} from "./hng";
import { deriveIrcPassword, ircChannelsForWar, probeIrcServer } from "./irc";
import type { SettingsDiscovery } from "./settings";
import { addressToString } from "./settings";
import type { Connector } from "./transport";
import type {
  GameServerInfo,
  MonitorSnapshot,
  ServerAddress,
  ServerStatusSample,
  Snapshot,
  WarStats,
} from "./types";
import { withTimeout } from "./util";

interface GameProbe {
  addr: ServerAddress;
  sample: ServerStatusSample;
  info?: GameServerInfo;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function splitHostPort(value: string, defaultPort = 25000): { host: string; port: number } {
  const idx = value.lastIndexOf(":");
  if (idx > 0) {
    const port = Number(value.slice(idx + 1));
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      return { host: value.slice(0, idx), port };
    }
  }
  return { host: value, port: defaultPort };
}

async function probeGameServer(addr: ServerAddress, connector: Connector): Promise<GameProbe> {
  const address = addressToString(addr);
  const started = Date.now();
  let client: HngClient | null = null;
  let tcpConnected = false;
  try {
    client = await HngClient.connect(addr, connector);
    tcpConnected = true;
    const info = await client.queryServerInfo(5000);
    const latencyMs = Date.now() - started;
    const sample: ServerStatusSample = {
      type: "game",
      host: addr.host,
      port: addr.port,
      address,
      status: "up",
      latencyMs,
      version: info.version,
      serverTime: info.servertime,
      onlinePlayers: info.onlineplayers,
      playersInWar: info.playersInWar,
      error: null,
    };
    return { addr, sample, info };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const sample: ServerStatusSample = {
      type: "game",
      host: addr.host,
      port: addr.port,
      address,
      status: tcpConnected ? "degraded" : "down",
      latencyMs,
      error: errorMessage(err),
    };
    return { addr, sample };
  } finally {
    client?.close();
  }
}

async function probeHttpServer(opts: {
  type: "file" | "web";
  label: string;
  host: string;
  port: number;
  url: string;
  method: "HEAD" | "GET";
  okStatus: (status: number) => boolean;
}): Promise<ServerStatusSample> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const address = opts.type === "file" ? `${opts.host}:${opts.port}` : opts.url;
  try {
    const res = await fetch(opts.url, {
      method: opts.method,
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "hng-stats-worker/0.1" },
    });
    try {
      await res.body?.cancel();
    } catch {
      // ignore body cancellation errors
    }
    const status = res.status;
    const ok = opts.okStatus(status);
    return {
      type: opts.type,
      host: opts.host,
      port: opts.port,
      address,
      label: opts.label,
      status: ok ? "up" : "degraded",
      latencyMs: Date.now() - started,
      httpStatus: status,
      details: { url: opts.url },
      error: ok ? null : `HTTP ${status}`,
    };
  } catch (err) {
    return {
      type: opts.type,
      host: opts.host,
      port: opts.port,
      address,
      label: opts.label,
      status: "down",
      latencyMs: Date.now() - started,
      details: { url: opts.url },
      error: errorMessage(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeTcpReachable(addr: ServerAddress, connector: Connector): Promise<ServerStatusSample> {
  const address = addressToString(addr);
  const started = Date.now();
  try {
    const conn = await withTimeout(connector(addr.host, addr.port), 6500, `TCP probe ${address}`);
    const sample: ServerStatusSample = {
      type: "chat",
      host: addr.host,
      port: addr.port,
      address,
      status: "degraded",
      latencyMs: Date.now() - started,
      error: "Chat auth skipped (no game session)",
    };
    conn.close();
    return sample;
  } catch (err) {
    return {
      type: "chat",
      host: addr.host,
      port: addr.port,
      address,
      status: "down",
      latencyMs: Date.now() - started,
      error: errorMessage(err),
    };
  }
}

/**
 * MonitorLoadResponse exposes waiting times once per hosting center, so the same queued
 * player/group is repeated across every center it could be matched to. Collapse identical
 * rows (all queue dimensions except hosting center) and take the max count per group.
 */
export function dedupeWaitingTimes(waitingTimes: MonitorWaitingTime[]): MonitorWaitingTime[] {
  const groups = new Map<string, MonitorWaitingTime>();
  for (const waiting of waitingTimes) {
    const key = [
      waiting.characterTemplateId,
      waiting.factionTemplateId,
      waiting.commandTemplateId,
      waiting.missionTypeMask,
      waiting.missionPresetId,
      waiting.playerTier,
      waiting.onlyWarMissions ? 1 : 0,
      waiting.averageWaitingTime,
      waiting.peakWaitingTime,
    ].join("|");
    const existing = groups.get(key);
    if (!existing || waiting.count > existing.count) groups.set(key, waiting);
  }
  return [...groups.values()];
}

function buildMonitorSnapshot(monitor: MonitorLoad | null): MonitorSnapshot | null {
  if (!monitor) return null;
  const hosting = monitor.hostingCenters.reduce(
    (acc, h) => {
      acc.free += h.free;
      acc.busy += h.busy;
      acc.reserved += h.reserved;
      acc.runningServers += h.runningServers.length;
      acc.players += h.players;
      return acc;
    },
    { centers: monitor.hostingCenters.length, free: 0, busy: 0, reserved: 0, runningServers: 0, players: 0 },
  );
  const waitingGroups = dedupeWaitingTimes(monitor.waitingTimes);
  const waitingCount = waitingGroups.reduce((sum, w) => sum + Math.max(0, w.count), 0);
  const weightedWait = waitingGroups.reduce((sum, w) => sum + w.averageWaitingTime * Math.max(1, w.count), 0);
  const weightTotal = waitingGroups.reduce((sum, w) => sum + Math.max(1, w.count), 0);
  const avgWait = waitingGroups.length > 0 && weightTotal > 0 ? weightedWait / weightTotal : null;
  const peakValues = waitingGroups.map((w) => w.peakWaitingTime).filter((v) => v > 0);
  const peakWait = peakValues.length > 0 ? Math.max(...peakValues) : null;
  return {
    playersInQueue: monitor.playersInQueue,
    sessions: monitor.concurrentSessions,
    actionSessions: monitor.concurrentActionSessions,
    lobbySessions: Math.max(0, monitor.concurrentSessions - monitor.concurrentActionSessions),
    wars: monitor.wars,
    hosting,
    waiting: {
      entries: waitingGroups.length,
      count: waitingCount,
      avgWait,
      peakWait,
    },
    autoGenerated: monitor.autoGeneratedMissions,
    currency: monitor.currency,
  };
}

async function collectActionServers(
  session: HngSession,
  servers: ServerStatusSample[],
): Promise<MonitorLoad | null> {
  let hostingCenters: HostingCenterInfo[] = [];
  let monitor: MonitorLoad | null = null;
  let hostingError: string | null = null;
  let monitorError: string | null = null;

  try {
    hostingCenters = await session.client.queryHostingCenters();
  } catch (err) {
    hostingError = errorMessage(err);
  }
  try {
    monitor = await session.client.queryMonitorLoad();
  } catch (err) {
    monitorError = errorMessage(err);
  }

  const monitorByName = new Map((monitor?.hostingCenters ?? []).map((h) => [h.name, h]));
  for (const hc of hostingCenters) {
    const addr = splitHostPort(hc.pingServiceConnect);
    const mon = monitorByName.get(hc.name);
    const status: ServerStatusSample["status"] = mon ? "up" : "degraded";
    const error = mon
      ? null
      : monitor
        ? "Not reported by monitor"
        : monitorError
          ? `Monitor data unavailable: ${monitorError}`
          : "Monitor data unavailable";
    servers.push({
      type: "action",
      host: addr.host,
      port: addr.port,
      address: hc.pingServiceConnect,
      label: hc.name,
      status,
      latencyMs: null,
      details: mon
        ? {
            free: mon.free,
            busy: mon.busy,
            reserved: mon.reserved,
            runningServers: mon.runningServers.length,
            players: mon.players,
          }
        : null,
      error,
    });
  }

  if (hostingCenters.length === 0 && hostingError) {
    servers.push({
      type: "action",
      host: "hosting-centers",
      port: 0,
      address: "hosting center directory",
      label: "hosting centers",
      status: "down",
      latencyMs: null,
      error: hostingError,
    });
  }
  return monitor;
}

export interface CollectOptions {
  username: string;
  password: string;
  discovery: SettingsDiscovery;
  connector: Connector;
  cache?: KVNamespace;
  capturedAt?: number;
}

export async function collectSnapshot(opts: CollectOptions): Promise<Snapshot> {
  const capturedAt = opts.capturedAt ?? Date.now();
  const servers: ServerStatusSample[] = [opts.discovery.sample];
  const snapshot: Snapshot = {
    capturedAt,
    ok: false,
    discovered: {
      gameServers: opts.discovery.gameServers.map(addressToString),
      ircServers: opts.discovery.ircServers.map(addressToString),
      fileServers: opts.discovery.fileServers.map((f) => f.host),
      webServers: opts.discovery.webServers.map((w) => w.url),
    },
    server: null,
    totalOnline: null,
    playersInWar: null,
    irc: { totalUsers: null, channelsFormed: null, channelCounts: {} },
    wars: [],
    servers,
  };

  // File download servers and web endpoints (from settings.js) are probed directly.
  const contentProbes: Promise<ServerStatusSample>[] = [
    ...opts.discovery.fileServers.map((f) =>
      probeHttpServer({
        type: "file",
        label: f.label,
        host: f.host,
        port: f.port,
        url: f.url,
        method: "HEAD",
        okStatus: (status) => status >= 200 && status < 400,
      }),
    ),
    ...opts.discovery.webServers.map((w) =>
      probeHttpServer({
        type: "web",
        label: w.label,
        host: w.host,
        port: w.port,
        url: w.url,
        method: w.label === "account" ? "GET" : "HEAD",
        okStatus: (status) => status < 500,
      }),
    ),
  ];
  const contentSamples = await Promise.all(contentProbes);
  servers.push(...contentSamples);

  // Probe every discovered game gateway independently.
  const gameProbes: GameProbe[] = [];
  for (const addr of opts.discovery.gameServers) {
    const probe = await probeGameServer(addr, opts.connector);
    gameProbes.push(probe);
    servers.push(probe.sample);
  }

  const upProbes = gameProbes.filter((p) => p.sample.status === "up" && p.info !== undefined);
  if (upProbes.length === 0) {
    snapshot.error = "No game server reachable";
    for (const addr of opts.discovery.ircServers) {
      servers.push(await probeTcpReachable(addr, opts.connector));
    }
    await enrichServerSamples(servers, opts.cache);
    return snapshot;
  }

  let session: HngSession | null = null;
  let primaryInfo: GameServerInfo | null = null;
  let loginError: string | null = null;

  for (const probe of upProbes) {
    let tempClient: HngClient | null = null;
    try {
      tempClient = await HngClient.connect(probe.addr, opts.connector);
      const loggedIn = await loginHng(tempClient, opts.username, opts.password, opts.connector);
      session = loggedIn;
      primaryInfo = probe.info ?? null;
      break;
    } catch (err) {
      const message = errorMessage(err);
      loginError = message;
      probe.sample.status = "degraded";
      probe.sample.error = message;
      tempClient?.close();
    }
  }

  if (!session || !primaryInfo) {
    snapshot.error = loginError ? `Login failed on all reachable game servers: ${loginError}` : "No game server reachable";
    for (const addr of opts.discovery.ircServers) {
      servers.push(await probeTcpReachable(addr, opts.connector));
    }
    await enrichServerSamples(servers, opts.cache);
    return snapshot;
  }

  snapshot.server = primaryInfo;
  snapshot.totalOnline = primaryInfo.onlineplayers;
  snapshot.playersInWar = primaryInfo.playersInWar;

  try {
    try {
      snapshot.wars = await session.client.queryWarCatalogue();
      snapshot.ok = true;
    } catch (err) {
      snapshot.error = `War catalogue failed: ${errorMessage(err)}`;
      snapshot.ok = false;
    }

    const monitor = await collectActionServers(session, servers);
    snapshot.monitor = buildMonitorSnapshot(monitor);

    const warChannelPairs: { warId: string; templateId: number; channel: string }[] = [];
    const channels: string[] = [];
    for (const war of snapshot.wars) {
      for (const item of ircChannelsForWar(war.id)) {
        channels.push(item.channel);
        warChannelPairs.push({ warId: war.id, templateId: item.templateId, channel: item.channel });
      }
    }

    const ircPassword = await deriveIrcPassword(session.sessionId, session.sessionKey);
    const nick = `u${session.playerId.toString()}`;
    const user = session.playerId.toString();
    const selfNicks = [nick, session.gamertag, session.gamertag.replace(/ /g, "_")];

    let gotCounts = false;
    let ircFirstError: string | undefined;

    for (const addr of opts.discovery.ircServers) {
      const doJoin = channels.length > 0 && !gotCounts;
      const result = await probeIrcServer({
        addr,
        ircPassword,
        nick,
        user,
        selfNicks,
        channels,
        joinChannels: doJoin,
        connector: opts.connector,
      });
      servers.push(result.sample);

      if (result.sample.status === "up") {
        if (doJoin && !gotCounts) {
          snapshot.irc.totalUsers = result.stats.totalUsers;
          snapshot.irc.channelsFormed = result.stats.channelsFormed;
          snapshot.irc.channelCounts = result.stats.channelCounts;
          for (const pair of warChannelPairs) {
            const war: WarStats | undefined = snapshot.wars.find((w) => w.id === pair.warId);
            const faction = war?.factions.find((f) => f.factionTemplateId === pair.templateId);
            if (faction) faction.ircOnline = result.stats.channelCounts[pair.channel] ?? null;
          }
          gotCounts = true;
        }
      } else if (!ircFirstError) {
        ircFirstError = result.sample.error ?? "Chat probe failed";
      }
    }

    // QueryServerInfo's playersInWar field is no longer populated (always 0), so derive the
    // number of players currently in war from the active war's faction chat channel counts.
    const factionWarCounts = snapshot.wars.flatMap((war) =>
      war.factions.map((faction) => faction.ircOnline).filter((value): value is number => value !== null),
    );
    if (factionWarCounts.length > 0) {
      snapshot.playersInWar = factionWarCounts.reduce((sum, value) => sum + value, 0);
    }

    if (channels.length > 0 && !gotCounts) {
      snapshot.irc.error = ircFirstError ?? "No chat server reachable";
    } else if (channels.length === 0) {
      snapshot.irc.error = "No active war catalogue; chat faction channels unknown";
    }
  } catch (err) {
    snapshot.irc.error = errorMessage(err);
  } finally {
    session.client.close();
    await enrichServerSamples(servers, opts.cache);
  }

  return snapshot;
}

export function createErrorSnapshot(discovery: SettingsDiscovery, error: unknown, capturedAt = Date.now()): Snapshot {
  const message = errorMessage(error);
  return {
    capturedAt,
    ok: false,
    error: message,
    discovered: {
      gameServers: discovery.gameServers.map(addressToString),
      ircServers: discovery.ircServers.map(addressToString),
      fileServers: discovery.fileServers.map((f) => f.host),
      webServers: discovery.webServers.map((w) => w.url),
    },
    server: null,
    totalOnline: null,
    playersInWar: null,
    irc: { totalUsers: null, channelsFormed: null, channelCounts: {}, error: message },
    wars: [],
    servers: [discovery.sample],
  };
}
