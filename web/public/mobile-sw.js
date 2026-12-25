// One service worker serves the phone app on both hosts: the desktop at
// /mobile and the published site at /. Cache the shell so the app opens with
// no connection; saved songs live in IndexedDB, not here.
const CACHE = 'myriddim-remote-v25'
const SCOPE = self.registration.scope
const APP_URL = SCOPE.endsWith('/mobile/') ? SCOPE.replace(/\/$/, '') : SCOPE
const SHELL = [APP_URL, new URL('mobile-manifest.webmanifest', SCOPE).href, new URL('mobile-icon.svg', SCOPE).href]

self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => {})))))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) caches.open(CACHE).then((cache) => cache.put(APP_URL, response.clone()))
        return response
      }).catch(() => caches.match(APP_URL).then((cached) => cached || caches.match(event.request)))
    )
    return
  }
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok) caches.open(CACHE).then((cache) => cache.put(event.request, response.clone()))
      return response
    }).catch(() => caches.match(event.request))
  )
})
