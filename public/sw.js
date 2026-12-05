/* Only cache public offline resources. Never cache Next HTML, RSC, API or credentials. */
const CACHE_NAME = 'ethan-trader-shell-0.4.3';
const ROOT = new URL('./', self.location.href);
const FILES = ['./offline.html', './manifest.webmanifest', './icons/brand.svg?v=3', './icons/icon-192.png?v=3', './icons/icon-512.png?v=3', './icons/maskable-512.png?v=3', './icons/apple-touch-icon.png?v=3'].map(path => new URL(path, ROOT).href);
const ALLOWED = new Set(FILES);
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(FILES))); });
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('ethan-trader-shell-') && k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', event => { if (event.data?.type === 'ACTIVATE_UPDATE') self.skipWaiting(); });
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== ROOT.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/_next/') || request.headers?.get('RSC') === '1' || url.searchParams.has('_rsc')) return;
  if (request.mode === 'navigate') { event.respondWith(fetch(request).catch(() => caches.match(new URL('./offline.html', ROOT).href))); return; }
  if (!ALLOWED.has(url.href)) return;
  event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
});
