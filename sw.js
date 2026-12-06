const CACHE_NAME = 'family-budget-v7';
const CDN_CACHE_NAME = 'family-budget-cdn-v2';

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './js/app.js',
  './js/state.js',
  './js/media-db.js',
  './js/crypto.js',
  './js/mqtt.js',
  './js/firebase-sync.js',
  './js/image-prep.js',
  './js/ocr.js',
  './js/receipt-parser.js',
  './js/receipt-suggester.js',
  './js/ui-budgets.js',
  './js/ui-receipts.js',
  './js/ui-plan.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== CDN_CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isOcrCdnRequest(url) {
  return (
    url.hostname === 'cdn.jsdelivr.net' ||
    url.hostname.endsWith('.jsdelivr.net') ||
    url.pathname.includes('tessdata') ||
    url.pathname.includes('tesseract')
  );
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Cache-first for Tesseract.js CDN scripts, WASM, and language models
  if (isOcrCdnRequest(url)) {
    event.respondWith(
      caches.open(CDN_CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((response) => {
            if (response && (response.status === 200 || response.type === 'opaque')) {
              cache.put(event.request, response.clone());
            }
            return response;
          });
        })
      )
    );
    return;
  }

  // Only intercept same-origin app shell & module requests
  if (url.origin !== self.location.origin) return;

  // Network-first so app updates arrive immediately, falling back to cache offline
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          return (await caches.match('./index.html')) || (await caches.match('./'));
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
  );
});
