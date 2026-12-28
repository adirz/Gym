// `npm run build` fills in these two lines (see vite.config.ts).
const BUILD_ID = 'dev';
const BUILD_FILES = [];

const CACHE_NAME = `ironpulse-pwa-${BUILD_ID}`;

// Saves the whole app on the first visit, so it opens at the gym without the computer or a signal.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(BUILD_FILES.map((file) => new Request(file, { cache: 'reload' })))),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  // The saved copy comes first: a computer that is switched off can leave a request hanging for
  // minutes. The browser looks for a new build by itself, and it shows the next time the app opens.
  const saved = request.mode === 'navigate' ? '/index.html' : request;
  event.respondWith(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.match(saved))
      .then((hit) => hit ?? fetch(request)),
  );
});
