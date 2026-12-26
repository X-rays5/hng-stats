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

sw.addEventListener("install", () => {
  void sw.skipWaiting();
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(sw.clients.claim());
});

sw.addEventListener("push", (event) => {
  let data: Record<string, unknown> = {};
  try {
    const parsed = event.data ? event.data.json() : {};
    if (parsed && typeof parsed === "object") {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" ? data.title : "HNG // Stats battle alert";
  const options: SwNotificationOptions = {
    body: typeof data.body === "string" ? data.body : "",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    renotify: Boolean(data.tag),
    data: {
      url: typeof data.url === "string" ? data.url : "/war/map",
      battlefieldId: data.battlefieldId ?? null,
      state: data.state ?? null,
    },
  };
  event.waitUntil(sw.registration.showNotification(title, options));
});

sw.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url;
  const url = new URL(
    typeof rawUrl === "string" ? rawUrl : "/war/map",
    sw.location.origin,
  ).href;
  event.waitUntil(
    (async () => {
      const windows = await sw.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        try {
          if (new URL(client.url).origin === sw.location.origin) {
            await client.focus();
            if (typeof client.navigate === "function") {
              await client.navigate(url);
            }
            return;
          }
        } catch {
          // Try the next window client.
        }
      }
      await sw.clients.openWindow(url);
    })(),
  );
});
