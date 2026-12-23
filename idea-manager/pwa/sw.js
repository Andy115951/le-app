const prefix = 'idea-manager-shell-'
const { version, files } = __IDEA_PRECACHE__
const shell = prefix + version

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(shell)
    .then((cache) => cache.addAll(files.map((path) => new Request(new URL(path, self.location.origin), { cache: 'reload' }))))
    .then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith(prefix) && key !== shell).map((key) => caches.delete(key)))),
    self.clients.claim(),
  ]))
})

async function share(request) {
  const form = await request.formData()
  const draft = {
    title: String(form.get('title') ?? '').slice(0, 160),
    text: String(form.get('text') ?? '').slice(0, 100_000),
    url: String(form.get('url') ?? '').slice(0, 4_096),
  }
  return Response.redirect(new URL('/#share=' + encodeURIComponent(JSON.stringify(draft)), self.location.origin), 303)
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname === '/share' && request.method === 'POST') {
    event.respondWith(share(request).catch(() => Response.redirect(new URL('/#mobile', self.location.origin), 303)))
    return
  }
  if (request.method !== 'GET' || !files.includes(url.pathname)) return
  if (url.pathname === '/') {
    event.respondWith(caches.open(shell).then(async (cache) => (await cache.match('/')) ?? fetch(request)))
  } else {
    event.respondWith(caches.open(shell).then(async (cache) => (await cache.match(request)) ?? fetch(request)))
  }
})
