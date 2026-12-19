// Haru 서비스 워커: 온라인이면 항상 최신 파일, 오프라인이면 마지막으로 받은 화면을 보여 준다.
const CACHE = 'haru-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const isDays = url.pathname === '/api/days';
  if ((url.pathname.startsWith('/api/') && !isDays) || url.pathname.startsWith('/ical/')) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (isDays) {
        // 공휴일·음력: 캐시를 바로 보여 주고, 뒤에서 새로 받아 둔다 (임시공휴일 추가 등 반영)
        const hit = await cache.match(req);
        const fresh = fetch(req)
          .then((res) => {
            if (res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => null);
        if (hit) {
          e.waitUntil(fresh);
          return hit;
        }
        const res = await fresh;
        if (res) return res;
      }
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch (err) {
        const hit = (await cache.match(req)) || (req.mode === 'navigate' ? await cache.match('/') : null);
        if (hit) return hit;
        throw err;
      }
    })(),
  );
});
