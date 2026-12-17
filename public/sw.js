/* 铁道图志 · Rail Atlas — service worker (app shell + data + basemap cache) */
const VERSION = 'v7';
const SHELL_CACHE = `rail-atlas-shell-${VERSION}`;
const DATA_CACHE = `rail-atlas-data-${VERSION}`;
const BASEMAP_CACHE = `rail-atlas-basemap-${VERSION}`;
const TILE_CACHE = `rail-atlas-tiles-${VERSION}`;
const ALL_CACHES = [SHELL_CACHE, DATA_CACHE, BASEMAP_CACHE, TILE_CACHE];

const BASE = new URL('./', self.location.href).href;
const INDEX_URL = new URL('index.html', BASE).href;
const DATA_PATH = new URL('data/', BASE).pathname;
const MAX_TILES = 450;

const scopeUrl = (path) => new URL(path, BASE).href;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll([
        scopeUrl('./'),
        INDEX_URL,
        scopeUrl('manifest.webmanifest'),
        scopeUrl('icons/icon-192.png'),
        scopeUrl('icons/icon-512.png'),
        scopeUrl('icons/icon-maskable-512.png'),
        scopeUrl('icons/apple-touch-icon.png'),
      ]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set(ALL_CACHES);
      for (const key of await caches.keys()) {
        if (key.startsWith('rail-atlas-') && !keep.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

function canCache(res) {
  return Boolean(res && (res.ok || res.type === 'opaque'));
}

async function trimTiles(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_TILES) return;
  const extra = keys.length - MAX_TILES;
  for (let i = 0; i < extra; i += 1) await cache.delete(keys[i]);
}

async function handleNavigate(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.ok) await cache.put(INDEX_URL, fresh.clone());
    return fresh;
  } catch {
    const cached = (await cache.match(INDEX_URL)) || (await cache.match(BASE));
    return cached || Response.error();
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (canCache(res)) await cache.put(request, res.clone());
  return res;
}

async function cacheFirstTile(request) {
  const cache = await caches.open(TILE_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (canCache(res)) {
    await cache.put(request, res.clone());
    await trimTiles(cache);
  }
  return res;
}

function staleWhileRevalidate(event, request, cacheName) {
  const cachePromise = caches.open(cacheName);
  const networkPromise = (async () => {
    const cache = await cachePromise;
    const res = await fetch(request);
    if (canCache(res)) await cache.put(request, res.clone());
    return res;
  })();
  // Keep the worker alive for the background update even when serving a cached copy.
  event.waitUntil(networkPromise.catch(() => {}));
  return (async () => {
    const cache = await cachePromise;
    const cached = await cache.match(request);
    if (cached) return cached;
    return networkPromise;
  })();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // App navigation: network first, fall back to the cached app shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request));
    return;
  }

  // Same-origin static assets (hashed bundles, icons, manifest): cache first.
  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith(DATA_PATH)) {
      event.respondWith(staleWhileRevalidate(event, request, DATA_CACHE));
    } else {
      event.respondWith(cacheFirst(request, SHELL_CACHE));
    }
    return;
  }

  // OpenFreeMap basemap: style/fonts/sprites revalidate in background; tiles capped cache.
  if (url.origin === 'https://tiles.openfreemap.org') {
    if (url.pathname.includes('/planet/') && url.pathname.endsWith('.pbf')) {
      event.respondWith(cacheFirstTile(request));
    } else {
      event.respondWith(staleWhileRevalidate(event, request, BASEMAP_CACHE));
    }
  }
});
