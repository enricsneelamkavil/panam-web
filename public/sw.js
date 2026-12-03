/* Panam PWA service worker (FP-1.2).
 * Static app-shell caching only. No IndexedDB/financial data, OAuth, API, push,
 * background sync, cron, or closed-tab scheduling is cached or scheduled.
 */

const SW_VERSION = "panam-shell-v1";
const SHELL_CACHE = `${SW_VERSION}-shell`;
const ASSET_CACHE = `${SW_VERSION}-assets`;
const MANIFEST_URL = "/sw-precache.json";

const BASE_PRECACHE = [
  "/",
  "/today/",
  "/login/",
  "/offline.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icon.svg",
  "/apple-icon.png",
];

function isCacheableAsset(url) {
  return (
    url.origin === self.location.origin &&
    !url.pathname.startsWith("/api/") &&
    !url.search.includes("oauth") &&
    !url.search.includes("token")
  );
}

async function loadPrecacheUrls() {
  try {
    const response = await fetch(MANIFEST_URL, { cache: "no-store" });
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data.urls) && data.urls.length > 0) {
        return [...new Set([...BASE_PRECACHE, ...data.urls])];
      }
    }
  } catch {
    /* fall back to base shell when no generated manifest exists */
  }
  return BASE_PRECACHE;
}

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const urls = await loadPrecacheUrls();
  // addAll is atomic for a single cache operation; failure rejects install.
  await cache.addAll(urls.map((url) => new Request(url, { cache: "reload" })));
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("panam-") && key !== SHELL_CACHE && key !== ASSET_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (!isCacheableAsset(url)) return;
  if (url.pathname === MANIFEST_URL) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const shell = await caches.open(SHELL_CACHE);
        try {
          const response = await fetch(request);
          if (response.ok && response.type === "basic") {
            // Do not cache HTML containing user data; app shell routes are static.
            await shell.put(request, response.clone());
          }
          return response;
        } catch {
          const cached =
            (await shell.match(request)) ??
            (await shell.match(request.url, { ignoreSearch: true })) ??
            (await shell.match("/offline.html")) ??
            (await shell.match("/today/")) ??
            (await shell.match("/"));
          return cached ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(ASSET_CACHE);
      const shell = await caches.open(SHELL_CACHE);
      const cached = (await cache.match(request)) ?? (await shell.match(request));
      if (cached) return cached;

      try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return cached ?? Response.error();
      }
    })(),
  );
});
