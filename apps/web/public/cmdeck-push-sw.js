// Fork-only (WI-3.11): shows CMDeck's Web Push notifications and opens their thread on a tap.
// The click handler follows pingdotgg/t3code#1132 (MIT). Registered only while Web Push is on.
const environmentId = new URL(self.location.href).searchParams.get("environmentId");

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const readPayload = (event) => {
  try {
    const payload = event.data?.json();
    return payload !== null && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
};

// Every push shows a notification: WebKit revokes a subscription whose pushes show nothing, so the
// server, not this worker, decides what is worth sending.
self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  const threadId = typeof payload.threadId === "string" ? payload.threadId : null;
  event.waitUntil(
    self.registration.showNotification(
      typeof payload.title === "string" && payload.title !== "" ? payload.title : "CMDeck",
      {
        icon: "/icon-192x192.png",
        badge: "/icon-192x192.png",
        tag: threadId ?? undefined,
        data: { threadId },
      },
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  const threadId = event.notification.data?.threadId;
  const path =
    typeof threadId === "string" && environmentId !== null
      ? `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`
      : "/";
  const target = new URL(path, self.location.origin);
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin !== target.origin) continue;
        await client.focus();
        // navigate() refuses a window this worker does not control; open the thread instead.
        await client.navigate(target.href).catch(() => self.clients.openWindow(target.href));
        return;
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});
