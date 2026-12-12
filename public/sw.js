/* LS Invoice — THE CLEAN-UP WORKER. IT REPLACES THE OLD CACHING WORKER.
 *
 * ITEM 24. This file is deliberately the OPPOSITE of what it used to be. The old worker cached the
 * app on the device so it stayed usable offline — which meant a phone could keep an old build for a
 * day, and "the live app behaves like an old build" was exactly what people saw.
 *
 * So this worker does one job, once, and then retires itself:
 *
 *   1. On install it takes over at once (`skipWaiting`) so it can never sit behind an old worker.
 *   2. On activate it deletes EVERY cache on the origin — the old worker's shell cache, the font
 *      cache, anything another worker left behind.
 *   3. It unregisters itself, so the next open paints straight from the network.
 *   4. It reloads each open page exactly ONCE so the page that was being served by the old worker
 *      immediately shows the new deploy.
 *   5. It never answers a fetch. There is no `fetch` handler at all: after this worker has gone, the
 *      browser talks to Firebase Hosting for everything, and a new deploy is what every user sees on
 *      their next open.
 *
 * The web app manifest is untouched, so "Add to home screen" still works.
 */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      /* 1. Every cache this origin ever made, gone. */
      try {
        const names = await caches.keys()
        await Promise.all(names.map((name) => caches.delete(name)))
      } catch {
        /* no Cache Storage: nothing to clean */
      }

      /* 2. Every open page reloads once, so the new deploy is what they see. */
      try {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        for (const client of windows) {
          try {
            client.navigate(client.url)
          } catch {
            /* a page that refuses to navigate just gets the new build on its next open */
          }
        }
      } catch {
        /* no clients API: the next open is enough */
      }

      /* 3. Retire: this worker unregisters itself so nothing is ever cached again. */
      try {
        await self.registration.unregister()
      } catch {
        /* already gone */
      }
    })(),
  )
})

/* No fetch handler on purpose — requests go straight to the network. */
