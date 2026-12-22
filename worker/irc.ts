import { base64Encode, hmacSha1, latin1Encode } from "./crypto";
import { utf8Encode } from "./proto";
import { BufferedReader } from "./reader";
import type { Connector, TcpConnection } from "./transport";
import type { IrcStats, ServerAddress, ServerStatusSample } from "./types";
import { withTimeout } from "./util";

export interface IrcLine {
  prefix?: string;
  command: string;
  params: string[];
}

export function parseIrcLine(line: string): IrcLine {
  let rest = line;
  let prefix: string | undefined;
  if (rest.startsWith(":")) {
    const sp = rest.indexOf(" ");
    if (sp < 0) return { prefix: rest.slice(1), command: "", params: [] };
    prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  const m = rest.match(/^(\S+)(?:\s+(.*))?$/);
  if (!m) return { prefix, command: "", params: [] };
  const command = m[1].toUpperCase();
  const tail = m[2] ?? "";
  const params: string[] = [];
  let i = 0;
  while (i < tail.length) {
    while (i < tail.length && tail[i] === " ") i++;
    if (i >= tail.length) break;
    if (tail[i] === ":") {
      params.push(tail.slice(i + 1));
      break;
    }
    let j = tail.indexOf(" ", i);
    if (j < 0) j = tail.length;
    params.push(tail.slice(i, j));
    i = j + 1;
  }
  return { prefix, command, params };
}

export async function deriveIrcPassword(sessionId: bigint, sessionKey: Uint8Array): Promise<string> {
  const sid = sessionId.toString();
  const digest = await hmacSha1(sessionKey, latin1Encode(`${sid}IRC`));
  return `${sid}::${base64Encode(digest)}`;
}

class IrcConnection {
  private reader: BufferedReader;

  constructor(private conn: TcpConnection) {
    this.reader = new BufferedReader(conn);
  }

  async send(line: string): Promise<void> {
    await this.conn.write(utf8Encode(`${line}\r\n`));
  }

  async readLine(timeoutMs: number): Promise<string | null> {
    try {
      return await withTimeout(this.reader.readLine(), Math.max(50, timeoutMs), "Chat read");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("timed out")) return null;
      throw err;
    }
  }

  close(): void {
    try {
      this.conn.close();
    } catch {
      // ignore
    }
  }
}

export interface IrcProbeOptions {
  addr: ServerAddress;
  ircPassword: string;
  nick: string;
  user: string;
  selfNicks: string[];
  channels: string[];
  joinChannels: boolean;
  connector: Connector;
}

export interface IrcProbeResult {
  sample: ServerStatusSample;
  stats: IrcStats;
}

function stripNickMode(nick: string): string {
  return nick.replace(/^[~&@%+]+/, "");
}

function parseUserCount(line: string): number | null {
  const m = line.match(/There are (\d+) users/i);
  return m ? Number(m[1]) : null;
}

export async function probeIrcServer(opts: IrcProbeOptions): Promise<IrcProbeResult> {
  const { addr, ircPassword, nick, user, selfNicks, channels, joinChannels, connector } = opts;
  const address = `${addr.host}:${addr.port}`;
  const started = Date.now();
  let conn: IrcConnection | null = null;
  let tcpConnected = false;
  let authed = false;
  let rawUsers: number | null = null;
  let channelsFormed: number | null = null;
  let authError: string | null = null;
  const names = new Map<string, Set<string>>();
  const unavailable = new Set<string>();

  try {
    const tcp = await withTimeout(connector(addr.host, addr.port), 6500, `Chat connect ${address}`);
    tcpConnected = true;
    conn = new IrcConnection(tcp);

    await conn.send(`PASS ${ircPassword}`);
    await conn.send(`NICK ${nick}`);
    await conn.send(`USER ${user} "anon.com" "0.0.0.0" :anon`);

    const parsePending = new Set(channels);
    let joined = false;
    const authDeadline = Date.now() + 5000;

    while (Date.now() < authDeadline && !authed) {
      const line = await conn.readLine(Math.min(1500, Math.max(100, authDeadline - Date.now())));
      if (line === null) continue;
      const parsed = parseIrcLine(line);
      if (parsed.command === "PING") {
        const token = parsed.params[0] ?? "";
        await conn.send(`PONG :${token}`);
        continue;
      }
      if (parsed.command === "001") {
        authed = true;
        if (joinChannels && channels.length > 0) {
          await conn.send(`JOIN ${channels.join(",")}`);
          joined = true;
        }
        continue;
      }
      if (parsed.command === "433") {
        authError = "Nickname already in use";
        continue;
      }
      if (parsed.command === "ERROR") {
        authError = parsed.params.join(" ") || "Chat error";
        continue;
      }
      if (parsed.command === "251") {
        const count = parseUserCount(line);
        if (count !== null) rawUsers = count;
      } else if (parsed.command === "254") {
        const count = Number(parsed.params[1] ?? parsed.params[0]);
        if (Number.isFinite(count)) channelsFormed = count;
      }
    }

    if (!authed) {
      throw new Error(authError ?? "Chat authentication timed out");
    }

    if (!joined) {
      // Non-joining probe: collect 251/254 for a short window.
      const deadline = Date.now() + 1800;
      while (Date.now() < deadline && rawUsers === null) {
        const line = await conn.readLine(Math.min(800, Math.max(100, deadline - Date.now())));
        if (line === null) continue;
        const parsed = parseIrcLine(line);
        if (parsed.command === "PING") await conn.send(`PONG :${parsed.params[0] ?? ""}`);
        if (parsed.command === "251") rawUsers = parseUserCount(line);
        else if (parsed.command === "254") {
          const count = Number(parsed.params[1] ?? parsed.params[0]);
          if (Number.isFinite(count)) channelsFormed = count;
        }
      }
    } else {
      const deadline = Date.now() + 5500;
      while (Date.now() < deadline) {
        if (rawUsers !== null && parsePending.size === 0) break;
        const line = await conn.readLine(Math.min(800, Math.max(100, deadline - Date.now())));
        if (line === null) continue;
        const parsed = parseIrcLine(line);
        if (parsed.command === "PING") {
          await conn.send(`PONG :${parsed.params[0] ?? ""}`);
        } else if (parsed.command === "251") {
          rawUsers = parseUserCount(line);
        } else if (parsed.command === "254") {
          const count = Number(parsed.params[1] ?? parsed.params[0]);
          if (Number.isFinite(count)) channelsFormed = count;
        } else if (parsed.command === "353") {
          const channel = parsed.params[2];
          const list = parsed.params[3] ?? "";
          if (channel) {
            let set = names.get(channel);
            if (!set) {
              set = new Set<string>();
              names.set(channel, set);
            }
            for (const rawNick of list.split(" ")) {
              const clean = stripNickMode(rawNick.trim());
              if (clean) set.add(clean);
            }
          }
        } else if (parsed.command === "366") {
          const channel = parsed.params[1];
          if (channel) parsePending.delete(channel);
        } else if (parsed.command === "403" || parsed.command === "474" || parsed.command === "471" || parsed.command === "473") {
          const channel = parsed.params[1];
          if (channel) {
            unavailable.add(channel);
            parsePending.delete(channel);
          }
        }
      }
    }

    try {
      await conn.send("QUIT :stats");
    } catch {
      // ignore
    }
  } catch (err) {
    authError = err instanceof Error ? err.message : String(err);
  } finally {
    conn?.close();
  }

  const selfSet = new Set(selfNicks);
  const channelCounts: Record<string, number> = {};
  if (joinChannels) {
    for (const channel of channels) {
      const users = names.get(channel) ?? new Set<string>();
      let count = users.size;
      for (const self of selfSet) {
        if (users.has(self)) count -= 1;
      }
      channelCounts[channel] = Math.max(0, count);
      if (unavailable.has(channel)) channelCounts[channel] = 0;
    }
  }

  const totalUsers = rawUsers !== null ? Math.max(0, rawUsers - 1) : null;
  const latencyMs = Date.now() - started;
  const status: ServerStatusSample["status"] = authed ? "up" : tcpConnected ? "degraded" : "down";
  const error = authed ? null : (authError ?? "Chat connection failed");

  const sample: ServerStatusSample = {
    type: "chat",
    host: addr.host,
    port: addr.port,
    address,
    status,
    latencyMs,
    ircUsers: totalUsers,
    ircChannels: channelsFormed,
    error,
  };

  const stats: IrcStats = {
    totalUsers,
    channelsFormed,
    channelCounts,
    ...(error ? { error } : {}),
  };

  return { sample, stats };
}

export function ircChannelsForWar(warId: string): { templateId: number; channel: string }[] {
  return [
    { templateId: 1, channel: `#unitedstates${warId}` },
    { templateId: 2, channel: `#germany${warId}` },
    { templateId: 3, channel: `#soviet${warId}` },
  ];
}

export function ircChannelForFaction(warId: string, templateId: number): string | null {
  switch (templateId) {
    case 1:
      return `#unitedstates${warId}`;
    case 2:
      return `#germany${warId}`;
    case 3:
      return `#soviet${warId}`;
    default:
      return null;
  }
}

