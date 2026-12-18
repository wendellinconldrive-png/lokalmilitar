self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data?.json() || {};
  } catch (error) {
    payload = { title: "LOKAL MILITAR", body: event.data?.text() || "Você tem um novo aviso." };
  }
  event.waitUntil(self.registration.showNotification(payload.title || "LOKAL MILITAR", {
    body: payload.body || "Você tem um novo aviso.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    // Mesmo evento não empilha duplicado na área de notificação; evento
    // novo do mesmo tipo substitui o anterior e volta a alertar.
    tag: payload.tag || payload.type || "lokal-militar",
    renotify: true,
    vibrate: [120, 60, 120],
    timestamp: Date.now(),
    data: { url: payload.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
    const appWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (appWindow) {
      await appWindow.focus();
      if ("navigate" in appWindow) await appWindow.navigate(target.href);
      return;
    }
    await clients.openWindow(target.href);
  }));
});

// ---- Shell offline (fase 1) ----
// Navegação: network-first (versão nova entra quando online), com o
// shell em cache como reserva offline. Arquivos estáticos com hash:
// cache-first. API nunca passa pelo cache do service worker — dados
// offline vêm do IndexedDB da aplicação.
const SHELL_CACHE = "lokal-militar-shell-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(["/", "/index.html", "/manifest.json", "/icon-192.png", "/icon-512.png"]))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((name) => name.startsWith("lokal-militar-shell-") && name !== SHELL_CACHE)
          .map((name) => caches.delete(name)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // API e externos: rede
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put("/index.html", copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match("/index.html")),
    );
    return;
  }
  if (url.pathname.startsWith("/static/") || /\.(?:js|css|png|jpg|svg|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((response) => {
        const copy = response.clone();
        caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        return response;
      })),
    );
  }
});
