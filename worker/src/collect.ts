import { HngClient, loginHng, type HngSession } from "./hng";
import { deriveIrcPassword, ircChannelsForWar, probeIrcServer } from "./irc";
import type { SettingsDiscovery } from "./settings";
import { addressToString } from "./settings";
import type { Connector } from "./transport";
import type { GameServerInfo, ServerAddress, ServerStatusSample, Snapshot, WarStats } from "./types";
import { withTimeout } from "./util";

interface GameProbe {
  addr: ServerAddress;
  sample: ServerStatusSample;
  info?: GameServerInfo;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

async function probeTcpReachable(addr: ServerAddress, connector: Connector): Promise<ServerStatusSample> {
  const address = addressToString(addr);
  const started = Date.now();
  try {
    const conn = await withTimeout(connector(addr.host, addr.port), 6500, `TCP probe ${address}`);
    const sample: ServerStatusSample = {
      type: "irc",
      host: addr.host,
      port: addr.port,
      address,
      status: "degraded",
      latencyMs: Date.now() - started,
      error: "IRC auth skipped (no game session)",
    };
    conn.close();
    return sample;
  } catch (err) {
    return {
      type: "irc",
      host: addr.host,
      port: addr.port,
      address,
      status: "down",
      latencyMs: Date.now() - started,
      error: errorMessage(err),
    };
  }
}

export interface CollectOptions {
  username: string;
  password: string;
  discovery: SettingsDiscovery;
  connector: Connector;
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
    },
    server: null,
    totalOnline: null,
    playersInWar: null,
    irc: { totalUsers: null, channelsFormed: null, channelCounts: {} },
    wars: [],
    servers,
  };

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
    return snapshot;
  }

  snapshot.server = primaryInfo;
  snapshot.totalOnline = primaryInfo.onlineplayers;
  snapshot.playersInWar = primaryInfo.playersInWar;

  try {
    snapshot.wars = await session.client.queryWarCatalogue();
    snapshot.ok = true;
  } catch (err) {
    snapshot.error = `War catalogue failed: ${errorMessage(err)}`;
    snapshot.ok = false;
  }

  try {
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
        ircFirstError = result.sample.error ?? "IRC probe failed";
      }
    }

    if (channels.length > 0 && !gotCounts) {
      snapshot.irc.error = ircFirstError ?? "No IRC server reachable";
    } else if (channels.length === 0) {
      snapshot.irc.error = "No active war catalogue; IRC faction channels unknown";
    }
  } catch (err) {
    snapshot.irc.error = errorMessage(err);
  } finally {
    session.client.close();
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
    },
    server: null,
    totalOnline: null,
    playersInWar: null,
    irc: { totalUsers: null, channelsFormed: null, channelCounts: {}, error: message },
    wars: [],
    servers: [discovery.sample],
  };
}
