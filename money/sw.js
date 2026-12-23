// Offline cache for مالي. Bump VERSION when files change.
const PREFIX = 'mali-', VERSION = PREFIX + 'v2';
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
const fill = () => caches.open(VERSION).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))));
// تدفّق clears every other cache on this origin when it updates, so check on each
// visit that ours is complete and refill it while there is a connection.
const heal = () => caches.open(VERSION).then(c => c.keys()).then(k => (k.length < ASSETS.length ? fill() : null)).catch(() => {});

self.addEventListener('install', e => { e.waitUntil(fill().then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  // only this app's old caches: the other apps on this origin keep theirs
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    // network first so updates arrive at once, cache when offline
    e.respondWith(fetch(req, { cache: 'no-store' }).then(res => {
      if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(VERSION).then(c => c.put('./index.html', copy)).then(heal)); }
      return res;
    }).catch(() => caches.open(VERSION).then(c => c.match('./index.html')).then(r => r || Response.error())));
    return;
  }
  e.respondWith(caches.open(VERSION).then(c => c.match(req)).then(hit => hit || fetch(req)));
});
