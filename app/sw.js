const version = 'ryakugo-__VERSION__';
const assets = /* assets */[];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(assets)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('ryakugo-') && key !== version)
    .map(key => caches.delete(key)))));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  event.respondWith(caches.open(version).then(async cache => {
    if (request.mode === 'navigate') {
      try { return await fetch(request); } catch { return cache.match('./'); }
    }
    return (await cache.match(request)) ?? fetch(request);
  }));
});
