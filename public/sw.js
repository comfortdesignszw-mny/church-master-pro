// 100% Offline Standalone PWA Service Worker for Church Master Pro
const CACHE_NAME = "church-master-v2026.8";
const CORE_SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/favicon.png",
  "/apple-touch-icon.png",
  "/apple-touch-icon-180x180.png",
  "/church-logo.png",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/maskable-icon-192x192.png",
  "/maskable-icon-512x512.png",
  "/pwa-icon.png",
  "/pwa-icon-192.png",
  "/pwa-icon-512.png"
];

// Installation: Pre-cache essential app shell immediately and activate immediately
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log("[Service Worker] Pre-caching Core Shell Assets for 100% Offline Startup");
      return Promise.allSettled(CORE_SHELL_ASSETS.map((asset) => cache.add(asset)));
    }).then(() => self.skipWaiting())
  );
});

// Activation: Clean up old stale caches & claim clients immediately
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log("[Service Worker] Removing Stale Cache:", key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Interceptor: 100% Offline-First for App Shell, Bundles, and Navigation (Network-Only for /api/)
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Never intercept API calls, non-GET requests, dev websockets, or chrome extensions
  if (
    url.pathname.startsWith("/api/") ||
    request.method !== "GET" ||
    url.protocol === "chrome-extension:" ||
    url.href.includes("ws://") ||
    url.href.includes("wss://")
  ) {
    return;
  }

  // 1. Navigation requests (Opening app or changing internal routes /members, /events, etc.)
  if (request.mode === "navigate") {
    event.respondWith(
      caches.match("/index.html").then((cachedIndex) => {
        if (cachedIndex) {
          fetch(request).then((networkRes) => {
            if (networkRes && networkRes.status === 200) {
              caches.open(CACHE_NAME).then((cache) => cache.put("/index.html", networkRes));
            }
          }).catch(() => {/* Offline: safe silent ignore */});

          return cachedIndex;
        }

        return fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              const responseClone = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put("/index.html", responseClone));
            }
            return networkResponse;
          })
          .catch(() => caches.match("/index.html"));
      })
    );
    return;
  }

  // 2. Static Assets (Scripts, CSS, Images, Icons, Bundles) - Cache-First Strategy
  const isStaticAsset = (
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".jpg") ||
    url.pathname.endsWith(".png") ||
    url.pathname.endsWith(".ico") ||
    url.pathname.endsWith(".svg") ||
    url.pathname.endsWith(".woff2") ||
    url.pathname.endsWith(".woff") ||
    url.pathname.endsWith(".json") ||
    url.pathname.startsWith("/assets/")
  );

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          // In the background, optionally update cache if network is available
          fetch(request)
            .then((networkResponse) => {
              if (networkResponse && networkResponse.status === 200) {
                caches.open(CACHE_NAME).then((cache) => cache.put(request, networkResponse));
              }
            })
            .catch(() => {/* Running offline seamlessly */});

          return cachedResponse;
        }

        // Cache miss: fetch and save to cache
        return fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              const responseClone = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, responseClone));
            }
            return networkResponse;
          })
          .catch(() => {
            // Return empty or fallback if unavailable
            return new Response("", { status: 408, statusText: "Offline resource unavailable" });
          });
      })
    );
    return;
  }

  // 3. Dynamic network calls (e.g. on-demand Bible downloads, remote APIs):
  // Let them go to network normally when requested by the user.
  event.respondWith(
    fetch(request).catch(() => {
      return caches.match(request).then((match) => {
        if (match) return match;
        return new Response(JSON.stringify({ error: "Network offline", offline: true }), {
          status: 503,
          headers: { "Content-Type": "application/json" }
        });
      });
    })
  );
});

// Push notification display & click routing
self.addEventListener("push", (event) => {
  let data = { title: "Church Master Pro", body: "You have a new church notification.", route: "/" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    if (event.data) {
      data.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "/pwa-192x192.png",
      badge: "/favicon-32x32.png",
      vibrate: [200, 100, 200],
      data: { route: data.route || "/" }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetRoute = (event.notification.data && event.notification.data.route) || "/";

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          client.focus();
          client.postMessage({ type: "NOTIFICATION_NAVIGATE", route: targetRoute });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetRoute);
      }
    })
  );
});
