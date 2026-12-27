// Forecheck service worker: opens instantly and works offline for the app itself.
// Scores, fantasy data and CBS calls always go to the network (never cached here).
const V = 'fc-v19';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icon-192.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== 'fc-img').map(k => caches.delete(k))).then(() => self.clients.claim()).then(() => {
  // versions up to 14 can't reload themselves when an update arrives, so do it for them once (newer ones do it in the page)
  if (ks.some(k => /^fc-v(\d|1[0-4])$/.test(k))) self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.navigate(c.url).catch(() => {}))).catch(() => {});
}))); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // CORS reads (logo measuring) must go to the network: a cached opaque copy would break them
  if (e.request.mode === 'cors' && u.hostname === 'a.espncdn.com') return;
  // fonts and team logos: cache first
  if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname) || (u.hostname === 'a.espncdn.com' && /teamlogos/.test(u.pathname))) {
    e.respondWith(caches.open('fc-img').then(async c => (await c.match(e.request)) || fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; })));
    return;
  }
  // the app itself: network first so updates arrive, cache when offline. 'no-cache' = always ask GitHub if there is a
  // newer copy (its files may otherwise be reused from the phone's own cache for 10 minutes)
  if (u.origin === location.origin) {
    e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(r => { if (r.ok) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
  }
});
