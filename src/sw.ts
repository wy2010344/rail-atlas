/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst, StaleWhileRevalidate } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

declare const self: ServiceWorkerGlobalScope;

// Injected by vite-plugin-pwa at build time. Hashed app-shell files are
// precached; the large data/ GeoJSON + JSON files are intentionally not.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Drop caches created by the old hand-written service worker (v1..vN).
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => /^rail-atlas-.*-v\d+$/.test(key))
          .map((key) => caches.delete(key)),
      ),
    ),
  );
});

const BASE_PATH = new URL('./', self.location.href).pathname;
const DATA_PATH = new URL('data/', self.location.href).pathname;
const BASEMAP_ORIGIN = 'https://tiles.openfreemap.org';

// Navigation: fresh HTML first, cached shell when offline.
registerRoute(
  new NavigationRoute(
    new NetworkFirst({
      cacheName: 'rail-atlas-navigation',
      networkTimeoutSeconds: 5,
    }),
  ),
);

// Data snapshots: show what we have, refresh in the background.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith(DATA_PATH),
  new StaleWhileRevalidate({ cacheName: 'rail-atlas-data' }),
);

// Other same-origin assets are already precached with hashes; cover any
// extra same-origin GET (e.g. icons) with a simple cache-first fallback.
registerRoute(
  ({ url, request }) => url.origin === self.location.origin && request.mode !== 'navigate',
  new CacheFirst({ cacheName: 'rail-atlas-assets' }),
);

// Vector tiles: cache-first with an LRU cap, matching the offline basemap budget.
registerRoute(
  ({ url }) => url.origin === BASEMAP_ORIGIN && /\/planet\/.*\.pbf$/.test(url.pathname),
  new CacheFirst({
    cacheName: 'rail-atlas-tiles',
    plugins: [new ExpirationPlugin({ maxEntries: 450, purgeOnQuotaError: true })],
  }),
);

// Basemap style / sprites / fonts: revalidate in the background.
registerRoute(
  ({ url }) => url.origin === BASEMAP_ORIGIN,
  new StaleWhileRevalidate({ cacheName: 'rail-atlas-basemap' }),
);

export {};
