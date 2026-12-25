// Keeps the whole app, models included, on the device. Never touches any other site.
const CACHE = 'quietclear-__VERSION__', FILES = __FILES__;
self.addEventListener('install', (e) => e.waitUntil((async () => { const c = await caches.open(CACHE); for (const f of FILES) { const r = await fetch(new Request(f, { cache: 'no-cache' })); if (!r.ok) throw new Error(f); await c.put(f, r); } })()));
self.addEventListener('activate', (e) => e.waitUntil((async () => { for (const k of await caches.keys()) if (k.startsWith('quietclear-') && k !== CACHE) await caches.delete(k); await self.clients.claim(); })()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => { const c = await caches.open(CACHE), key = e.request.mode === 'navigate' ? './' : e.request; return (await c.match(key, { ignoreSearch: true, ignoreVary: true })) || fetch(e.request); })());
});
