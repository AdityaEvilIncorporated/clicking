/*
 * The service worker of an approved computer (T-170). It keeps the app's own built files and
 * nothing else: /api/* is never touched, so no answer about a patient can end up in a cache.
 * vite.config.ts fills in the two constants and writes it as /sw.js.
 */
const VERSION = '__VERSION__';
const FILES = __FILES__;
const PREFIX = 'soma-app-';
const CACHE = PREFIX + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        FILES.map(async (path) => {
          const res = await fetch(path, { cache: path === '/' ? 'reload' : 'default' });
          // The host sends the page itself for a file that is not there (yet).
          const page = (res.headers.get('content-type') || '').includes('text/html');
          if (!res.ok || res.redirected || page !== (path === '/')) throw new Error('not ready');
          await cache.put(path, res);
        }),
      );
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // The version before this one stays, for tabs that still show it.
      const mine = (await caches.keys()).filter((name) => name.startsWith(PREFIX));
      const others = mine.filter((name) => name !== CACHE);
      await Promise.all(others.slice(0, -1).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'take-over') void self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    // An address with a file's name is not a page of the app.
    if (/\.[a-z0-9]+$/i.test(url.pathname)) return;
    event.respondWith(
      caches
        .open(CACHE)
        .then((cache) => cache.match('/'))
        .then((page) => page || fetch(request)),
    );
    return;
  }
  if (!url.pathname.startsWith('/assets/')) return;
  event.respondWith(caches.match(request.url).then((file) => file || fetch(request)));
});
