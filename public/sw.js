const CACHE = 'ddl-shell-v4';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js',
  '/lib/dom.js','/lib/storage.js','/lib/store.js','/lib/model.js','/lib/settings.js',
  '/lib/time.js','/lib/editor.js','/lib/settings-ui.js','/lib/backup.js','/lib/materials.js','/lib/material-types.js'];
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('ddl-shell-') && key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/cdn-cgi/')) return;
  if (!SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // Navigation may be redirected by Access. Pass that redirect back to the
      // browser instead of treating an expired login as an offline connection.
      const result = await fetch(event.request, { redirect:event.request.mode === 'navigate' ? 'manual' : 'error' });
      if (result.ok && !result.redirected) await cache.put(event.request, result.clone());
      return result;
    } catch {
      return await cache.match(event.request) || new Response('离线缓存尚未准备好，请联网后重新打开。',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});
    }
  })());
});
