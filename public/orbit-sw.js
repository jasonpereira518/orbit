/* Orbit service worker.
 *
 * Two jobs: desktop notifications while the app is installed or backgrounded
 * (`notificationclick`), and web push (`push`): the morning message and Radar's same-day alerts, sent by the server
 * (`src/lib/push.ts`) even when no Orbit tab is open. A push carries `{ title, body, url, kind }`
 * and never a name, because a lock screen shows it to anyone nearby.
 *
 * It does NOT intercept page loads. When the server is stopped or there is no internet, the
 * browser's own error page is the honest answer, so navigations go straight to the network
 * untouched. (Earlier versions served a custom `/offline.html`; the activate step below
 * clears that cache from installs that still have it.)
 */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith("orbit-offline-")).map((key) => caches.delete(key))
      );
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.disable().catch(() => undefined);
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  // Only same-origin paths open on click: a payload is the server's, but the worker trusts no URL.
  const url = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/dashboard";
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 120) : "Orbit";
  const body = typeof data.body === "string" ? data.body.slice(0, 240) : "";
  // The kinds the server sends; a click on any other is not reported.
  const kind = ["radar_moment", "morning", "test"].includes(data.kind) ? data.kind : undefined;
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon.png",
      tag: url,
      // A push to the same address replaces the last one, and should still be heard.
      renotify: true,
      data: { url, kind },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url =
    (event.notification.data && event.notification.data.url) || "/dashboard";
  const kind = event.notification.data && event.notification.data.kind;

  // `notification_clicked` through the same allow-listed beacon the page uses
  // (`src/lib/client-events.ts`): the kind only, never the text. The server validates it and
  // takes the user from the session cookie this same-origin request carries.
  if (kind) {
    event.waitUntil(
      fetch("/api/p/v", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "event", id: crypto.randomUUID(), name: "notification_clicked", props: { kind } }),
        keepalive: true,
      }).catch(() => undefined)
    );
  }

  event.waitUntil(openPage(url));
});

/**
 * Take the person to `url`. A tab is reused only when it is already on that page: any other may
 * hold something half written. Only the tabs this worker controls are looked at, because it cannot
 * move the rest (`navigate` rejects); with none of those, a new one is opened.
 *
 * A tap lets the worker do one thing to a window, only for a moment, and `focus` spends it. So the
 * tab comes forward at once, while it loads, and if it will not move it stays as it is: it is on
 * that page already, and `openWindow` would be refused by then.
 */
async function openPage(url) {
  const { pathname } = new URL(url, self.location.origin);
  const tabs = await self.clients.matchAll({ type: "window" });
  const tab = tabs.find((client) => new URL(client.url).pathname === pathname);
  if (!tab) return self.clients.openWindow(url);
  const moved = tab.navigate(url).catch(() => undefined);
  await tab.focus().catch(() => undefined);
  return moved;
}
