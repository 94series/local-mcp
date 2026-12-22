const CACHE_NAME = "lmcp-ui-shell-v1";
const MEDIA_CACHE_NAME = "lmcp-media-cache-v1";
const MAX_CACHED_ENTRIES = 64;
const MAX_MEDIA_CACHE_ENTRIES = 2000;
const MEDIA_CACHE_SOFT_BYTES = 1024 * 1024 * 1024; // 1 GiB soft cap

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== MEDIA_CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event?.data?.type === "lmcp-clear-media-cache") {
    event.waitUntil(caches.delete(MEDIA_CACHE_NAME).catch(() => {}));
  }
});

function isCacheableStaticAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/api/") || url.pathname === "/mcp" || url.pathname.startsWith("/s/")) return false;
  if (url.pathname.startsWith("/assets/")) {
    if (url.pathname === "/assets/version.json") return false;
    return true;
  }
  return url.pathname === "/favicon.ico" || url.pathname === "/favicon.png" || url.pathname === "/apple-touch-icon.png";
}

async function trimCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length > MAX_CACHED_ENTRIES) {
      await Promise.all(keys.slice(0, keys.length - MAX_CACHED_ENTRIES).map((k) => cache.delete(k)));
    }
  } catch {}
}

function isCacheableMediaRequest(req, url) {
  if (url.origin !== self.location.origin) return false;
  if (req.headers.has("range")) return false;
  if (url.searchParams.get("download") === "1") return false;
  return url.pathname === "/api/ui/attachments/file" || url.pathname.startsWith("/api/ui/media/");
}

async function trimMediaCache(cache) {
  try {
    const keys = await cache.keys();
    let overBudget = keys.length > MAX_MEDIA_CACHE_ENTRIES;
    if (!overBudget && self.navigator?.storage?.estimate) {
      try {
        const est = await self.navigator.storage.estimate();
        const usage = Number(est?.usage || 0) || 0;
        const quota = Number(est?.quota || 0) || 0;
        if (usage > MEDIA_CACHE_SOFT_BYTES || (quota > 0 && usage / quota > 0.8)) {
          overBudget = true;
        }
      } catch {}
    }
    if (overBudget && keys.length > 0) {
      const dropCount = keys.length > MAX_MEDIA_CACHE_ENTRIES
        ? keys.length - MAX_MEDIA_CACHE_ENTRIES
        : Math.max(1, Math.floor(keys.length * 0.15));
      await Promise.all(keys.slice(0, dropCount).map((k) => cache.delete(k)));
    }
  } catch {}
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (isCacheableMediaRequest(req, url)) {
    event.respondWith(
      caches.open(MEDIA_CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res && res.status === 200 && res.ok && res.headers.get("x-lmcp-unauth") !== "1") {
          const ct = String(res.headers.get("content-type") || "");
          if (/^(?:image|audio)\//i.test(ct)) {
            cache.put(req, res.clone()).then(() => trimMediaCache(cache)).catch(() => {});
          }
        }
        return res;
      })
    );
    return;
  }

  if (isCacheableStaticAsset(url)) {
    const hasVersion = url.searchParams.has("v");
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        if (hasVersion) {
          const hit = await cache.match(req);
          if (hit) return hit;
          const res = await fetch(req);
          if (res && res.ok && res.type === "basic") {
            cache.put(req, res.clone()).then(() => trimCache(cache)).catch(() => {});
          }
          return res;
        }
        try {
          const res = await fetch(req);
          if (res && res.ok && res.type === "basic") {
            cache.put(req, res.clone()).then(() => trimCache(cache)).catch(() => {});
          }
          return res;
        } catch {
          const fallback = await cache.match(req);
          if (fallback) return fallback;
          throw new Error("offline");
        }
      })
    );
    return;
  }

  if (req.mode === "navigate" && (url.pathname === "/remote/chat" || url.pathname.startsWith("/remote/chat/"))) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const res = await fetch(req);
          if (res && res.ok && res.type === "basic") {
            const ct = String(res.headers.get("content-type") || "");
            if (ct.includes("text/html") && res.headers.get("x-lmcp-unauth") !== "1") {
              cache.put("/remote/chat", res.clone()).catch(() => {});
            }
          }
          return res;
        } catch {
          const cachedShell = await cache.match("/remote/chat");
          if (cachedShell) return cachedShell;
          throw new Error("offline");
        }
      })
    );
  }
});
