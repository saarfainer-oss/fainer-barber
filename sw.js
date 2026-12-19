/* Fainer Barber — service worker: makes the app open instantly and work fully offline.
   When you change any file, bump VERSION so phones pick up the new files. */
const VERSION = 'fainer-barber-v1.0.0';
const ASSETS = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  "./fonts/frank-hebrew-500.woff2",
  "./fonts/frank-hebrew-700.woff2",
  "./fonts/frank-hebrew-900.woff2",
  "./fonts/frank-latin-500.woff2",
  "./fonts/frank-latin-700.woff2",
  "./fonts/frank-latin-900.woff2",
  "./fonts/heebo-hebrew-400.woff2",
  "./fonts/heebo-hebrew-500.woff2",
  "./fonts/heebo-hebrew-700.woff2",
  "./fonts/heebo-latin-400.woff2",
  "./fonts/heebo-latin-500.woff2",
  "./fonts/heebo-latin-700.woff2",
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // App navigation: always answer from the cache so it opens offline
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => cached || fetch(req))
    );
    return;
  }

  // Everything else: cache first, then network (and remember it)
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      });
    })
  );
});
