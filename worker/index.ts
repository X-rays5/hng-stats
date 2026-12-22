import { LATEST_CACHE_KEY, STATUS_CACHE_KEY, kvGetJson, kvPutJson } from "./cache";
import { collectSnapshot, createErrorSnapshot } from "./collect";
import {
  corsHeaders,
  downsampleHistory,
  getHistoryRows,
  getLastDiscovered,
  getLatestCapturedAt,
  getLatestSnapshot,
  getStatusHistory,
  getStatusLatest,
  getStatusTrends,
  insertSnapshot,
} from "./db";
import { discoverSettings } from "./settings";
import type { Env, Snapshot } from "./types";
import { openTcp } from "./transport";

function jsonResponse(
  body: unknown,
  status: number,
  env: Env,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(env),
      ...extraHeaders,
    },
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function runPoll(env: Env): Promise<Snapshot> {
  let fallback: { gameServers: { host: string; port: number }[]; ircServers: { host: string; port: number }[] } | null =
    null;
  try {
    fallback = await getLastDiscovered(env.DB);
  } catch {
    fallback = null;
  }
  const discovery = await discoverSettings(env, fallback);
  let snapshot: Snapshot;
  try {
    snapshot = await collectSnapshot({
      username: env.HNG_USER,
      password: env.HNG_PASS,
      discovery,
      connector: openTcp,
      cache: env.CACHE,
    });
  } catch (err) {
    snapshot = createErrorSnapshot(discovery, err);
  }
  try {
    await insertSnapshot(env.DB, snapshot);
  } catch (err) {
    console.error("Failed to store snapshot:", errorMessage(err));
  }
  await kvPutJson(env.CACHE, LATEST_CACHE_KEY, snapshot);
  try {
    const status = await getStatusLatest(env.DB);
    if (status.capturedAt !== null) await kvPutJson(env.CACHE, STATUS_CACHE_KEY, status);
  } catch (err) {
    console.warn("Failed to warm status cache:", errorMessage(err));
  }
  return snapshot;
}

async function runScheduled(env: Env): Promise<void> {
  try {
    const last = await getLatestCapturedAt(env.DB);
    if (last !== null && Date.now() - last < 4 * 60 * 1000) {
      console.log("Skipping scheduled poll: recent sample exists");
      return;
    }
    const snapshot = await runPoll(env);
    if (!snapshot.ok) console.error("Scheduled poll finished with error:", snapshot.error);
  } catch (err) {
    console.error("Scheduled poll failed:", errorMessage(err));
  }
}

function parseHours(url: URL, defaultHours = 24): number | null {
  const raw = url.searchParams.get("hours");
  if (raw === null) return defaultHours;
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 720) return null;
  return hours;
}

function parseTimeRange(url: URL): { from: number; to: number } | null {
  const fromRaw = url.searchParams.get("from");
  const toRaw = url.searchParams.get("to");
  if (fromRaw !== null || toRaw !== null) {
    const from = Number(fromRaw);
    const to = toRaw !== null ? Number(toRaw) : Date.now();
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
    return { from: Math.floor(from), to: Math.floor(to) };
  }
  const hours = parseHours(url);
  if (hours === null) return null;
  const to = Date.now();
  return { from: to - hours * 3600 * 1000, to };
}

function checkRefreshAuth(request: Request, env: Env, url: URL): boolean {
  const token = env.REFRESH_TOKEN;
  if (!token) return false;
  const auth = request.headers.get("Authorization");
  if (auth === `Bearer ${token}`) return true;
  return url.searchParams.get("token") === token;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/" || path === "/api/health") {
        return jsonResponse(
          {
            ok: true,
            service: "hng-stats",
            endpoints: [
              "/api/health",
              "/api/latest",
              "/api/history",
              "/api/status/latest",
              "/api/status/history",
              "/api/status/trends",
              "/api/refresh",
            ],
          },
          200,
          env,
        );
      }

      if (path === "/api/latest" && request.method === "GET") {
        const cached = await kvGetJson<Snapshot>(env.CACHE, LATEST_CACHE_KEY);
        if (cached) {
          return jsonResponse(cached, 200, env, {
            "Cache-Control": "public, max-age=60",
            "X-Cache": "HIT",
          });
        }
        const snapshot = await getLatestSnapshot(env.DB);
        if (snapshot) await kvPutJson(env.CACHE, LATEST_CACHE_KEY, snapshot);
        return jsonResponse(snapshot, 200, env, {
          "Cache-Control": "public, max-age=60",
          "X-Cache": env.CACHE ? "MISS" : "BYPASS",
        });
      }

      if (path === "/api/history" && request.method === "GET") {
        const range = parseTimeRange(url);
        if (!range) return jsonResponse({ error: "Invalid time range" }, 400, env);
        const rows = await getHistoryRows(env.DB, range.from, range.to);
        const sampled = downsampleHistory(rows);
        return jsonResponse(
          { from: range.from, to: range.to, bucketMs: sampled.bucketMs, rows: sampled.rows },
          200,
          env,
          { "Cache-Control": "public, max-age=60" },
        );
      }

      if (path === "/api/status/latest" && request.method === "GET") {
        const cached = await kvGetJson<Awaited<ReturnType<typeof getStatusLatest>>>(env.CACHE, STATUS_CACHE_KEY);
        if (cached) {
          return jsonResponse(cached, 200, env, {
            "Cache-Control": "public, max-age=60",
            "X-Cache": "HIT",
          });
        }
        const status = await getStatusLatest(env.DB);
        if (status.capturedAt !== null) await kvPutJson(env.CACHE, STATUS_CACHE_KEY, status);
        return jsonResponse(status, 200, env, {
          "Cache-Control": "public, max-age=60",
          "X-Cache": env.CACHE ? "MISS" : "BYPASS",
        });
      }

      if (path === "/api/status/history" && request.method === "GET") {
        const range = parseTimeRange(url);
        if (!range) return jsonResponse({ error: "Invalid time range" }, 400, env);
        const address = url.searchParams.get("address") ?? undefined;
        const rows = await getStatusHistory(env.DB, range.from, range.to, address);
        return jsonResponse(
          { from: range.from, to: range.to, rows },
          200,
          env,
          { "Cache-Control": "public, max-age=60" },
        );
      }

      if (path === "/api/status/trends" && request.method === "GET") {
        const range = parseTimeRange(url);
        if (!range) return jsonResponse({ error: "Invalid time range" }, 400, env);
        const trends = await getStatusTrends(env.DB, range.from, range.to);
        return jsonResponse(trends, 200, env, { "Cache-Control": "public, max-age=60" });
      }

      if (path === "/api/refresh" && request.method === "POST") {
        if (!checkRefreshAuth(request, env, url)) {
          return jsonResponse({ error: "Forbidden" }, 403, env);
        }
        const snapshot = await runPoll(env);
        if (!snapshot.ok) {
          return jsonResponse({ error: snapshot.error ?? "Poll failed", snapshot }, 502, env);
        }
        return jsonResponse(snapshot, 200, env, { "Cache-Control": "no-store" });
      }

      return jsonResponse({ error: "Not found" }, 404, env);
    } catch (err) {
      console.error("Request failed:", errorMessage(err));
      return jsonResponse({ error: "Internal server error" }, 500, env);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduled(env));
  },
};
