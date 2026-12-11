/*
 * The phone-alert worker (goes in the public folder, as public\push-sw.js).
 * It caches nothing and never touches a page. It does two things only: show a notification when the
 * Worker rings this device, and open the app when the notification is tapped.
 */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('LS Invoice', {
      body: 'Something is waiting for you. Tap to open.',
      tag: 'ls-invoice-waiting',
      renotify: true,
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if ('focus' in client) return client.focus()
      }
      return self.clients.openWindow('/')
    }),
  )
})
