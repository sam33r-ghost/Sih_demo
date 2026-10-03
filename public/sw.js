// App-shell cache so the check-in PWA opens on flaky hospital Wi-Fi.
// Network-first: always serve fresh files when online, fall back to cache when offline.
const CACHE = 'nidan-shell-v6';
const SHELL = [
  '/', '/index.html', '/patient.html', '/doctor.html', '/records.html', '/css/app.css', '/icons/icon.svg', '/manifest.webmanifest',
  '/js/core.js', '/js/patient.js', '/js/doctor.js', '/js/records.js', '/js/ai.js', '/js/questions.js', '/js/face.js', '/js/ayush.js', '/js/audio.js', '/js/fhir.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  const cacheable = url.origin === location.origin || url.hostname === 'cdn.jsdelivr.net';
  if (!cacheable) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
