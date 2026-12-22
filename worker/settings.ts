import type { Env, ServerAddress, ServerStatusSample } from "./types";

export interface FileServerInfo {
  host: string;
  port: number;
  label: string;
  url: string;
}

export interface WebServerInfo {
  label: string;
  host: string;
  port: number;
  url: string;
}

export interface SettingsDiscovery {
  url: string;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
  version?: string;
  gameServers: ServerAddress[];
  ircServers: ServerAddress[];
  fileServers: FileServerInfo[];
  webServers: WebServerInfo[];
  sample: ServerStatusSample;
}

const DEFAULT_GAME_SERVERS: ServerAddress[] = [
  { host: "51.68.235.145", port: 15120 },
  { host: "145.239.64.222", port: 15130 },
];

const DEFAULT_IRC_SERVERS: ServerAddress[] = [{ host: "irc.hng-group.com", port: 16667 }];

const DEFAULT_FILE_SERVERS: FileServerInfo[] = [
  "fs1.hng-group.com",
  "fs2.hng-group.com",
  "fs3.hng-group.com",
  "fs4.hng-group.com",
  "fs5.hng-group.com",
  "fs6.hng-group.com",
].map((host) => ({
  host,
  port: 80,
  label: host,
  url: `http://${host}/HnG_Strategy_en.xml`,
}));

const DEFAULT_WEB_SERVERS: WebServerInfo[] = [
  { label: "tileserver", host: "l3.live.hng-group.com", port: 80, url: "http://l3.live.hng-group.com/map/004" },
  { label: "account", host: "account.hng-group.com", port: 443, url: "https://account.hng-group.com/" },
];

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

function parseAllAssignments(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /^\s*([A-Za-z0-9_]+)\s*=\s*"([^"]*)"/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.set(m[1], m[2]);
  return out;
}

function urlPort(u: URL): number {
  if (u.port) return Number(u.port);
  return u.protocol === "https:" ? 443 : 80;
}

function makeUrl(raw: string, defaultProtocol = "http://"): URL | null {
  const value = raw.includes("://") ? raw : `${defaultProtocol}${raw}`;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function parseFileServers(text: string): FileServerInfo[] {
  const raw = parseAssignment(text, "unique_file_servers") ?? "";
  const localeFile = parseAssignment(text, "locale_en") || "HnG_Strategy_en.xml";
  const servers: FileServerInfo[] = [];
  for (const part of raw.split(/[;,]/)) {
    const value = part.trim();
    if (!value) continue;
    const u = makeUrl(value, "http://");
    if (u) {
      const url = new URL(`/${localeFile}`, u);
      servers.push({
        host: u.hostname,
        port: urlPort(u),
        label: u.hostname,
        url: url.toString(),
      });
    }
  }
  return servers;
}

function parseWebServers(text: string): WebServerInfo[] {
  const servers: WebServerInfo[] = [];
  const seen = new Set<string>();
  const add = (label: string, u: URL) => {
    const key = `${u.hostname}:${urlPort(u)}`;
    if (seen.has(key)) return;
    seen.add(key);
    servers.push({ label, host: u.hostname, port: urlPort(u), url: u.toString() });
  };

  const tilesRaw = parseAssignment(text, "tileserver");
  if (tilesRaw) {
    const u = makeUrl(tilesRaw, "http://");
    if (u) add("tileserver", u);
  }

  const accountRaw = parseAssignment(text, "account_url");
  if (accountRaw) {
    const u = makeUrl(accountRaw, "https://");
    if (u) {
      const loginUrl = `${u.protocol}//${u.host}${u.pathname === "/" ? "/" : u.pathname}`;
      add("account", new URL(loginUrl));
    }
  }

  // Catch any additional service hostnames that may be added to settings.js later.
  const knownKeys = new Set([
    "flash_dynhttp",
    "web_entrance",
    "ircserver",
    "unique_file_servers",
    "tileserver",
    "account_url",
    "uniqueversionfilename",
    "uniqueflashfile",
  ]);
  for (const [key, value] of parseAllAssignments(text)) {
    if (knownKeys.has(key) || key.startsWith("locale_")) continue;
    const matches = value.match(/https?:\/\/[^\s;"']+|[a-z0-9.-]+\.hng-group\.com(?::\d+)?/gi) ?? [];
    for (const raw of matches) {
      const u = makeUrl(raw, raw.includes("://") ? "http://" : "http://");
      if (u) add(key, u);
    }
  }
  return servers;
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
    const discoveredFiles = parseFileServers(text);
    const discoveredWeb = parseWebServers(text);
    const envGame = env.GAME_SERVERS ? parseServerList(env.GAME_SERVERS) : [];
    const envIrc = env.IRC_SERVER ? parseServerList(env.IRC_SERVER) : [];

    const fb = fallbackServers(env, fallback);
    const gameServers = envGame.length > 0 ? envGame : discoveredGame.length > 0 ? discoveredGame : fb.gameServers;
    const ircServers = envIrc.length > 0 ? envIrc : discoveredIrc.length > 0 ? discoveredIrc : fb.ircServers;
    const fileServers = discoveredFiles.length > 0 ? discoveredFiles : DEFAULT_FILE_SERVERS;
    const webServers = discoveredWeb.length > 0 ? discoveredWeb : DEFAULT_WEB_SERVERS;

    return {
      url,
      ok: true,
      latencyMs,
      version,
      gameServers,
      ircServers,
      fileServers,
      webServers,
      sample: {
        type: "settings",
        host,
        port,
        address: url,
        label: "settings.js",
        status: "up",
        latencyMs,
        version: version ?? null,
        httpStatus: 200,
        details: { url },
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
      fileServers: DEFAULT_FILE_SERVERS,
      webServers: DEFAULT_WEB_SERVERS,
      sample: {
        type: "settings",
        host,
        port,
        address: url,
        label: "settings.js",
        status: "down",
        latencyMs,
        details: { url },
        error: message,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
