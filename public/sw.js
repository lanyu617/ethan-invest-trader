/* Only cache public offline resources. Never cache Next HTML, RSC, API or credentials. */
const CACHE_NAME = 'ethan-trader-shell-1.2.1';
const ROOT = new URL('./', self.location.href);
const FILES = ['./offline.html', './manifest.webmanifest', './favicon.ico?v=5', './icons/brand.svg?v=5', './icons/icon-192.png?v=5', './icons/icon-512.png?v=5', './icons/maskable-512.png?v=5', './icons/apple-touch-icon.png?v=5'].map(path => new URL(path, ROOT).href);
const ALLOWED = new Set(FILES);
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(FILES))); });
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('ethan-trader-shell-') && k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', event => { if (event.data?.type === 'ACTIVATE_UPDATE') self.skipWaiting(); });
self.addEventListener('push', event => {
  let payload;
  try { payload = event.data?.json(); } catch { /* Fall back to a generic notification. */ }
  const title = typeof payload?.title === 'string' && payload.title.trim() ? payload.title : 'ETHAN Trader';
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof payload?.body === 'string' ? payload.body : '查看今日交易计划',
    tag: typeof payload?.tag === 'string' ? payload.tag : 'market-reminder',
    icon: new URL('./icons/icon-192.png?v=5', ROOT).href,
  }));
});
self.addEventListener('notificationclick', event => {
  const auth = event.notification.tag === 'schwab-authorization';
  const id = event.notification.tag;
  const alert = /^(watch-\d{1,12}|tqqq-(minute-)?\d{4}-\d{2}-\d{2}-\d{4,12})$/.test(id);
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' });
    const app = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === ROOT.origin && url.pathname === ROOT.pathname;
    });
    if (app) {
      try {
        await app.focus();
        app.postMessage(alert ? { type: 'OPEN_ALERTS', eventId: id } : { type: auth ? 'OPEN_SETTINGS' : 'OPEN_ANALYSIS' });
        return;
      } catch { /* The window may have closed since matchAll(). */ }
    }
    await self.clients.openWindow(new URL(alert ? './?view=alerts#event-' + id : auth ? './?view=settings' : './?view=analysis', ROOT).href);
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== ROOT.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/_next/') || request.headers?.get('RSC') === '1' || url.searchParams.has('_rsc')) return;
  if (request.mode === 'navigate') { event.respondWith(fetch(request).catch(() => caches.match(new URL('./offline.html', ROOT).href))); return; }
  if (!ALLOWED.has(url.href)) return;
  event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
});
