import { kvGetJson, kvPutJson } from "./cache";
import type { ServerStatusSample } from "./types";

const DNS_TTL_SECONDS = 86400;
const GEO_TTL_SECONDS = 30 * 24 * 3600;

export interface GeoInfo {
  country: string | null;
  countryCode: string | null;
  city?: string | null;
  isp?: string | null;
}

export function isIPv4(value: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveHostToIp(host: string, cache?: KVNamespace): Promise<string | null> {
  const normalized = host.trim().toLowerCase();
  if (!normalized) return null;
  if (isIPv4(normalized)) return normalized;
  const key = `hng:dns:v1:${normalized}`;
  const cached = await kvGetJson<string>(cache, key);
  if (cached) return cached;
  try {
    const res = await fetchWithTimeout(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(normalized)}&type=A`,
      { headers: { Accept: "application/dns-json", "user-agent": "hng-stats-worker/0.1" } },
      4000,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      Answer?: Array<{ type?: number; data?: string }>;
    };
    const answer = data.Answer?.find((a) => a.type === 1 && typeof a.data === "string" && isIPv4(a.data));
    if (answer?.data) {
      await kvPutJson(cache, key, answer.data, DNS_TTL_SECONDS);
      return answer.data;
    }
  } catch {
    // DNS enrichment is best-effort.
  }
  return null;
}

interface IpApiResult {
  status?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  isp?: string;
  query?: string;
}

async function lookupGeoBatch(ips: string[], cache?: KVNamespace): Promise<Map<string, GeoInfo>> {
  const result = new Map<string, GeoInfo>();
  const uncached: string[] = [];
  for (const ip of ips) {
    const cached = await kvGetJson<GeoInfo>(cache, `hng:geo:v1:${ip}`);
    if (cached) result.set(ip, cached);
    else uncached.push(ip);
  }
  if (uncached.length === 0) return result;

  const toFetch = uncached.slice(0, 100);
  try {
    const res = await fetchWithTimeout(
      "http://ip-api.com/batch?fields=status,country,countryCode,city,isp,query",
      {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "hng-stats-worker/0.1" },
        body: JSON.stringify(toFetch),
      },
      6000,
    );
    if (!res.ok) throw new Error(`geo HTTP ${res.status}`);
    const arr = (await res.json()) as IpApiResult[];
    for (const item of arr) {
      if (item.status === "success" && item.query) {
        const info: GeoInfo = {
          country: item.country ?? null,
          countryCode: item.countryCode ?? null,
          city: item.city ?? null,
          isp: item.isp ?? null,
        };
        result.set(item.query, info);
        await kvPutJson(cache, `hng:geo:v1:${item.query}`, info, GEO_TTL_SECONDS);
      }
    }
  } catch {
    // Geo lookup is best-effort; fall back to per-IP HTTPS lookup for small batches.
    if (toFetch.length <= 8) {
      await Promise.all(
        toFetch.map(async (ip) => {
          try {
            const res = await fetchWithTimeout(
              `https://ipwho.is/${encodeURIComponent(ip)}`,
              { headers: { "user-agent": "hng-stats-worker/0.1" } },
              4000,
            );
            if (!res.ok) return;
            const data = (await res.json()) as {
              success?: boolean;
              country?: string;
              country_code?: string;
              city?: string;
              connection?: { isp?: string };
            };
            if (data.success) {
              const info: GeoInfo = {
                country: data.country ?? null,
                countryCode: data.country_code ?? null,
                city: data.city ?? null,
                isp: data.connection?.isp ?? null,
              };
              result.set(ip, info);
              await kvPutJson(cache, `hng:geo:v1:${ip}`, info, GEO_TTL_SECONDS);
            }
          } catch {
            // ignore
          }
        }),
      );
    }
  }
  return result;
}

export async function enrichServerSamples(
  samples: ServerStatusSample[],
  cache?: KVNamespace,
): Promise<void> {
  try {
    const hostToIp = new Map<string, string | null>();
    const uniqueHosts = [...new Set(samples.map((s) => s.host).filter(Boolean))];
    await Promise.all(
      uniqueHosts.map(async (host) => {
        hostToIp.set(host, await resolveHostToIp(host, cache));
      }),
    );
    for (const sample of samples) {
      sample.ip = hostToIp.get(sample.host) ?? null;
    }
    const uniqueIps = [...new Set(samples.map((s) => s.ip).filter((ip): ip is string => Boolean(ip)))];
    const geo = await lookupGeoBatch(uniqueIps, cache);
    for (const sample of samples) {
      const info = sample.ip ? geo.get(sample.ip) : undefined;
      sample.country = info?.country ?? null;
      sample.countryCode = info?.countryCode ?? null;
      sample.isp = info?.isp ?? null;
    }
  } catch {
    // Enrichment must never break collection.
  }
}
