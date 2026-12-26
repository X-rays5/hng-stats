interface ExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface PushEventLike extends ExtendableEventLike {
  data: { json(): unknown } | null;
}

interface NotificationClickEventLike extends ExtendableEventLike {
  notification: Notification & {
    data?: { url?: unknown } | null;
  };
}

interface SwNotificationOptions extends NotificationOptions {
  renotify?: boolean;
}

interface SwWindowClient {
  url: string;
  focus(): Promise<SwWindowClient>;
  navigate?(url: string): Promise<SwWindowClient | null>;
}

interface ServiceWorkerScope {
  skipWaiting(): Promise<void>;
  clients: {
    claim(): Promise<void>;
    matchAll(options: {
      type: "window";
      includeUncontrolled: boolean;
    }): Promise<SwWindowClient[]>;
    openWindow(url: string): Promise<SwWindowClient | null>;
  };
  registration: {
    showNotification(title: string, options?: SwNotificationOptions): Promise<void>;
  };
  location: { origin: string };
  addEventListener(type: "install", listener: () => void): void;
  addEventListener(type: "activate", listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: "push", listener: (event: PushEventLike) => void): void;
  addEventListener(
    type: "notificationclick",
    listener: (event: NotificationClickEventLike) => void,
  ): void;
}

const sw = globalThis as unknown as ServiceWorkerScope;

const DEFAULT_NOTIFICATION_URL = "/war/map";
const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 500;
const MAX_TAG_LENGTH = 100;

function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

function optionalString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" || !value) return null;
  return value.slice(0, maxLength);
}

function resolveSameOriginUrl(rawUrl: unknown, origin: string): string {
  const fallback = new URL(DEFAULT_NOTIFICATION_URL, origin).href;
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return fallback;
  try {
    const resolved = new URL(rawUrl, origin);
    if (resolved.origin !== origin) return fallback;
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return fallback;
    return resolved.href;
  } catch {
    return fallback;
  }
}

sw.addEventListener("install", () => {
  void sw.skipWaiting();
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(sw.clients.claim());
});

sw.addEventListener("push", (event) => {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = event.data ? event.data.json() : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  const title = boundedString(data.title, MAX_TITLE_LENGTH) ?? "HNG // Stats battle alert";
  const body = boundedString(data.body, MAX_BODY_LENGTH) ?? "";
  const tag = boundedString(data.tag, MAX_TAG_LENGTH) ?? undefined;
  const options: SwNotificationOptions = {
    body,
    tag,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    renotify: Boolean(tag),
    data: {
      url: optionalString(data.url, 500) ?? DEFAULT_NOTIFICATION_URL,
      battlefieldId: optionalString(data.battlefieldId, 200),
      state: optionalString(data.state, 32),
    },
  };
  event.waitUntil(sw.registration.showNotification(title, options).catch(() => {}));
});

sw.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = resolveSameOriginUrl(event.notification.data?.url, sw.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const sameOrigin: SwWindowClient[] = [];
      for (const client of windows) {
        try {
          if (new URL(client.url).origin === sw.location.origin) sameOrigin.push(client);
        } catch {
          // Skip malformed client URLs.
        }
      }
      const target = sameOrigin.find((client) => client.url === url) ?? sameOrigin[0];
      if (target) {
        let focused = false;
        try {
          await target.focus();
          focused = true;
        } catch {
          // Fall through to opening a window if focusing fails.
        }
        if (focused) {
          if (target.url !== url && typeof target.navigate === "function") {
            try {
              await target.navigate(url);
            } catch {
              // Keep the focused client if navigation is unavailable.
            }
          }
          return;
        }
      }
      await sw.clients.openWindow(url);
    })(),
  );
});
