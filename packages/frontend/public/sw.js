// @ts-nocheck
// Bump this on offline-cache behavior changes. Keep the prior release's static
// cache during activation so already-open tabs can still load old lazy chunks.
const CACHE_VERSION = 1;
const CACHE_PREFIX = "darts-offline-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-v${CACHE_VERSION}`;
const STATIC_CACHE = `${CACHE_PREFIX}static-v${CACHE_VERSION}`;
const ROOT_URL = new URL("/", self.location.origin).href;
const PUBLIC_APP_ASSETS = new Set([
  "/apple-icon.png",
  "/favicon.ico",
  "/icon.png",
  "/icon0.svg",
  "/icon1.png",
  "/icon-192x192.png",
  "/icon-512x512.png",
  "/manifest.webmanifest",
]);

function isAppShellNavigation(request) {
  const url = new URL(request.url);
  return (
    request.mode === "navigate" &&
    url.origin === self.location.origin &&
    url.pathname === "/" &&
    url.search === ""
  );
}

function isCacheableAppAsset(request) {
  const url = new URL(request.url);
  return (
    url.origin === self.location.origin &&
    ((url.pathname.startsWith("/_next/static/") &&
      !url.pathname.startsWith("/_next/static/development/")) ||
      PUBLIC_APP_ASSETS.has(url.pathname))
  );
}

function isCacheableShell(response) {
  return (
    response.ok &&
    response.headers.get("content-type")?.includes("text/html") &&
    response.headers.get("x-darts-offline-shell") === "public" &&
    !response.headers.has("set-cookie")
  );
}

async function cacheShellAssets(response, shellCache, staticCache) {
  if (!isCacheableShell(response)) {
    throw new Error("The root response is not a public offline shell.");
  }

  const html = await response.clone().text();
  const assetUrls = new Set();
  const assetAttribute = /(?:src|href)=["']([^"']+)["']/g;
  for (const match of html.matchAll(assetAttribute)) {
    const assetUrl = new URL(match[1], self.location.origin);
    if (
      assetUrl.origin === self.location.origin &&
      isCacheableAppAsset(new Request(assetUrl.href))
    ) {
      assetUrls.add(assetUrl.href);
    }
  }

  await Promise.all(
    [...assetUrls].map(async (assetUrl) => {
      const request = new Request(assetUrl);
      if (!isCacheableAppAsset(request)) return;
      const assetResponse = await fetch(request, { cache: "no-store" });
      if (!assetResponse.ok || assetResponse.type === "opaque") {
        throw new Error(`Could not cache app asset: ${assetUrl}`);
      }
      await staticCache.put(request, assetResponse);
    }),
  );

  await shellCache.put(ROOT_URL, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const [shellCache, staticCache] = await Promise.all([
        caches.open(SHELL_CACHE),
        caches.open(STATIC_CACHE),
      ]);
      const response = await fetch(ROOT_URL, {
        cache: "no-store",
        headers: { Accept: "text/html" },
      });
      await cacheShellAssets(response, shellCache, staticCache);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const previousShell =
        CACHE_VERSION > 1 ? `${CACHE_PREFIX}shell-v${CACHE_VERSION - 1}` : "";
      const previousStatic =
        CACHE_VERSION > 1 ? `${CACHE_PREFIX}static-v${CACHE_VERSION - 1}` : "";
      const keep = new Set([
        SHELL_CACHE,
        STATIC_CACHE,
        previousShell,
        previousStatic,
      ]);
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith(CACHE_PREFIX) && !keep.has(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (isAppShellNavigation(request)) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (isCacheableShell(response)) {
            try {
              const shellCache = await caches.open(SHELL_CACHE);
              await shellCache.put(ROOT_URL, response.clone());
            } catch (error) {
              console.warn("Could not update offline shell cache.", error);
            }
          }
          return response;
        } catch {
          const shellCache = await caches.open(SHELL_CACHE);
          return (
            (await shellCache.match(ROOT_URL)) ??
            new Response(
              "Offline app shell unavailable. Reconnect once, then reload.",
              {
                status: 503,
                headers: { "Content-Type": "text/plain; charset=utf-8" },
              },
            )
          );
        }
      })(),
    );
    return;
  }

  if (isCacheableAppAsset(request)) {
    event.respondWith(
      (async () => {
        const staticCache = await caches.open(STATIC_CACHE);
        const cached = await staticCache.match(request);
        if (cached) return cached;

        const response = await fetch(request);
        if (response.ok && response.type !== "opaque") {
          try {
            await staticCache.put(request, response.clone());
          } catch (error) {
            console.warn(
              "Could not cache an app asset for offline use.",
              error,
            );
          }
        }
        return response;
      })(),
    );
  }
});
