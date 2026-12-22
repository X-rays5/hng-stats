import type { Env, ServerAddress, ServerStatusSample } from "./types";

export interface SettingsDiscovery {
  url: string;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
  version?: string;
  gameServers: ServerAddress[];
  ircServers: ServerAddress[];
  sample: ServerStatusSample;
}

const DEFAULT_GAME_SERVERS: ServerAddress[] = [
  { host: "51.68.235.145", port: 15120 },
  { host: "145.239.64.222", port: 15130 },
];

const DEFAULT_IRC_SERVERS: ServerAddress[] = [{ host: "irc.hng-group.com", port: 16667 }];

export function parseServerList(value: string): ServerAddress[] {
  const out: ServerAddress[] = [];
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const idx = trimmed.lastIndexOf(":");
    if (idx <= 0) continue;
    const host = trimmed.slice(0, idx).trim();
    const port = Number(trimmed.slice(idx + 1).trim());
    if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
    out.push({ host, port });
  }
  return out;
}

export function addressToString(addr: ServerAddress): string {
  return `${addr.host}:${addr.port}`;
}

function parseAssignment(text: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(`^\\s*${escaped}\\s*=\\s*"([^"]*)"`, "m"));
  return match ? match[1] : undefined;
}

function fallbackServers(env: Env, fallback?: { gameServers: ServerAddress[]; ircServers: ServerAddress[] } | null) {
  const envGame = env.GAME_SERVERS ? parseServerList(env.GAME_SERVERS) : [];
  const envIrc = env.IRC_SERVER ? parseServerList(env.IRC_SERVER) : [];
  return {
    gameServers: envGame.length > 0 ? envGame : fallback?.gameServers?.length ? fallback.gameServers : DEFAULT_GAME_SERVERS,
    ircServers: envIrc.length > 0 ? envIrc : fallback?.ircServers?.length ? fallback.ircServers : DEFAULT_IRC_SERVERS,
  };
}

export async function discoverSettings(
  env: Env,
  fallback?: { gameServers: ServerAddress[]; ircServers: ServerAddress[] } | null,
): Promise<SettingsDiscovery> {
  const url = env.SETTINGS_URL || "http://game.hng-group.com/settings.js";
  const started = Date.now();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    parsedUrl = new URL("http://game.hng-group.com/settings.js");
  }
  const host = parsedUrl.hostname;
  const port = parsedUrl.port ? Number(parsedUrl.port) : parsedUrl.protocol === "https:" ? 443 : 80;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": "hng-stats-worker/0.1" },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();

    const gameRaw = parseAssignment(text, "flash_dynhttp") ?? parseAssignment(text, "web_entrance") ?? "";
    const ircRaw = parseAssignment(text, "ircserver") ?? "";
    const version = parseAssignment(text, "version");

    const discoveredGame = parseServerList(gameRaw);
    const discoveredIrc = parseServerList(ircRaw);
    const envGame = env.GAME_SERVERS ? parseServerList(env.GAME_SERVERS) : [];
    const envIrc = env.IRC_SERVER ? parseServerList(env.IRC_SERVER) : [];

    const fb = fallbackServers(env, fallback);
    const gameServers = envGame.length > 0 ? envGame : discoveredGame.length > 0 ? discoveredGame : fb.gameServers;
    const ircServers = envIrc.length > 0 ? envIrc : discoveredIrc.length > 0 ? discoveredIrc : fb.ircServers;

    return {
      url,
      ok: true,
      latencyMs,
      version,
      gameServers,
      ircServers,
      sample: {
        type: "settings",
        host,
        port,
        address: url,
        status: "up",
        latencyMs,
        version: version ?? null,
        error: null,
      },
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const message = err instanceof Error ? err.message : String(err);
    const fb = fallbackServers(env, fallback);
    return {
      url,
      ok: false,
      latencyMs,
      error: message,
      gameServers: fb.gameServers,
      ircServers: fb.ircServers,
      sample: {
        type: "settings",
        host,
        port,
        address: url,
        status: "down",
        latencyMs,
        error: message,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
