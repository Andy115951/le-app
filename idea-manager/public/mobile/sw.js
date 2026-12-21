const CACHE = 'shinian-mobile-v1'
const pages = ['/mobile/', '/mobile/capture.css', '/mobile/capture.js']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(pages)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith('shinian-mobile-') && key !== CACHE).map((key) => caches.delete(key)),
  )).then(() => self.clients.claim()))
})
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !pages.includes(url.pathname)) return
  event.respondWith(fetch(event.request).catch(() => caches.match(url.pathname)))
})
