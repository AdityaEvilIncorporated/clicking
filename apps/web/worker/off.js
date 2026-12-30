/* Takes the place of app-files.js to switch it off for everyone (docs/DEPLOY.md). */
self.addEventListener('install', () => void self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('soma-app-')) await caches.delete(name);
      }
      await self.registration.unregister();
    })(),
  );
});
