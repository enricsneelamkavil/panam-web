/* Panam PWA service worker (FP-1.2).
 * Static app-shell caching only. No IndexedDB/financial data, OAuth, API, push,
 * background sync, cron, or closed-tab scheduling is cached or scheduled.
 */

const SW_VERSION = "panam-shell-unbuilt";
const SHELL_CACHE = `${SW_VERSION}-shell`;
const ASSET_CACHE = `${SW_VERSION}-assets`;
const MANIFEST_URL = "/sw-precache.json";

function isCacheableAsset(url) {
  return (
    url.origin === self.location.origin &&
    url.pathname !== "/api" &&
    !url.pathname.startsWith("/api/") &&
    !url.search.includes("oauth") &&
    !url.search.includes("token")
  );
}

async function precacheShell() {
  const response = await fetch(MANIFEST_URL, { cache: "no-store" });
  if (!response.ok || response.redirected)
    throw new Error("Cannot download the static shell manifest.");
  const { version, urls } = await response.json();
  if (version !== SW_VERSION || !Array.isArray(urls) || !urls.includes("/offline.html"))
    throw new Error("Static shell manifest does not match the worker.");
  const requests = urls.map((path) => {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//"))
      throw new Error("Invalid static shell URL.");
    const url = new URL(path, self.location.origin);
    if (!isCacheableAsset(url) || url.search) throw new Error("Invalid static shell URL.");
    return new Request(url, { cache: "reload", redirect: "error" });
  });
  const cache = await caches.open(SHELL_CACHE);
  // Bound concurrent requests. An unsuccessful install cannot claim clients.
  for (let offset = 0; offset < requests.length; offset += 12)
    await cache.addAll(requests.slice(offset, offset + 12));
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
          if (response.ok && !response.redirected && response.type === "basic") {
            // Do not cache HTML containing user data; app shell routes are static.
            await shell.put(request, response.clone());
          }
          return response;
        } catch {
          const cached =
            (await shell.match(request)) ??
            (await shell.match(new URL(url.pathname.replace(/\/?$/, "/"), url.origin))) ??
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
        if (response.ok && !response.redirected && response.type === "basic") {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return cached ?? Response.error();
      }
    })(),
  );
});
