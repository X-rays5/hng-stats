export const LATEST_CACHE_KEY = "hng-stats:latest:v1";
export const STATUS_CACHE_KEY = "hng-stats:status:latest:v1";
export const CACHE_TTL_SECONDS = 600;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function kvGetJson<T>(kv: KVNamespace | undefined, key: string): Promise<T | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`KV get failed for ${key}:`, errorMessage(err));
    return null;
  }
}

export async function kvPutJson(
  kv: KVNamespace | undefined,
  key: string,
  value: unknown,
  ttlSeconds = CACHE_TTL_SECONDS,
): Promise<void> {
  if (!kv) return;
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSeconds) });
  } catch (err) {
    console.warn(`KV put failed for ${key}:`, errorMessage(err));
  }
}
