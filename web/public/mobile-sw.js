// One service worker serves the phone app on both hosts: the desktop at
// /mobile and the published site at /. Cache the shell so the app opens with
// no connection; saved songs live in IndexedDB, not here.
const CACHE = 'myriddim-remote-v27'
const SCOPE = self.registration.scope
const APP_URL = SCOPE.endsWith('/mobile/') ? SCOPE.replace(/\/$/, '') : SCOPE
const INDEX_URL = new URL('index.html', SCOPE).href
const SHELL = [
  APP_URL,
  INDEX_URL,
  new URL('mobile-manifest.webmanifest', SCOPE).href,
  new URL('mobile-icon.svg', SCOPE).href,
  new URL('jsQR.js', SCOPE).href,
]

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

async function shellFallback() {
  const cache = await caches.open(CACHE)
  return (await cache.match(APP_URL, { ignoreSearch: true }))
    || (await cache.match(INDEX_URL, { ignoreSearch: true }))
    || (await cache.match(APP_URL))
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => { cache.put(APP_URL, copy.clone()); cache.put(INDEX_URL, copy) })
        }
        return response
      }).catch(async () => (await shellFallback()) || Response.error())
    )
    return
  }
  // Icons, manifest and helper scripts: serve the cached copy first so the
  // shell has no holes offline, then refresh it in the background.
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const fresh = fetch(event.request).then((response) => {
        if (response.ok) caches.open(CACHE).then((cache) => cache.put(event.request, response.clone()))
        return response
      }).catch(() => cached)
      return cached || fresh
    })
  )
})
