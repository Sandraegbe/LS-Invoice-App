// ITEM 19/23 — this MUST be the first import: it puts memory-only stores in place of localStorage
// and sessionStorage before any other module can read or write one.
import './lib/noBrowserStorage'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './theme.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

/**
 * ITEMS 24 and 18 — NO SERVICE WORKER, NO CACHED COPY OF THE APP, EVER.
 *
 * This used to register a worker that cached the built files, so an old deploy could sit on a phone
 * for a day. The worker is gone: `public/sw.js` is now a clean-up worker that old handsets still
 * holding it will load once, and nothing new is ever registered here.
 *
 * On every start the app does three things, best-effort and silent:
 *
 *   1. unregisters every service worker registration it can see, except the phone-alert worker,
 *   2. deletes every cache those workers made,
 *   3. leaves the page alone otherwise.
 *
 * `sw.js` itself reloads the open pages once, but only when it was an old worker being replaced — so
 * this file never reloads a page and a form is never interrupted.
 *
 * What is left in the browser afterwards: Firebase's own sign-in token, and nothing else.
 */
async function removeOldWorkersAndCaches(): Promise<void> {
  if (typeof navigator === 'undefined') return
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations()
      // The phone-alert worker (push-sw.js) caches nothing and is the one worker allowed to stay.
      const stale = registrations.filter(
        (registration) =>
          ![registration.active, registration.waiting, registration.installing].some((worker) =>
            Boolean(worker && worker.scriptURL.endsWith('/push-sw.js')),
          ),
      )
      await Promise.all(stale.map((registration) => registration.unregister().catch(() => false)))
    }
  } catch {
    /* a browser without workers, or a refused unregister: nothing to do */
  }
  try {
    if (typeof caches !== 'undefined') {
      const names = await caches.keys()
      await Promise.all(names.map((name) => caches.delete(name).catch(() => false)))
    }
  } catch {
    /* no Cache Storage, or a refused delete: nothing to do */
  }
}

if (typeof window !== 'undefined' && location.protocol.startsWith('http')) {
  void removeOldWorkersAndCaches()
}