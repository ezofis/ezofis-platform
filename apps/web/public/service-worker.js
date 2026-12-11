/*
 * Removes the service worker Classic (V5) registered at /service-worker.js while it was hosted at app.ezofis.com.
 * When app.ezofis.com moves to V6, browsers that still have Classic's worker check this same address for an update,
 * get this file, and this worker clears Classic's caches, unregisters itself and reloads its open tabs, so they load
 * the V6 sign-in instead of a cached Classic page. V6 itself registers no service worker.
 */
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(names.map((name) => caches.delete(name)))
      await self.registration.unregister()
      const windows = await self.clients.matchAll({ type: 'window' })
      await Promise.all(
        windows.map((client) => client.navigate(client.url).catch(() => {})),
      )
    })(),
  )
})
