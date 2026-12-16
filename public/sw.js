// Bump CACHE on every deploy that changes files in public/, or installed copies keep the old build.
const CACHE = 'textdrop-v1';
const SHELL = ['./', 'index.html', 'app.js', 'style.css', 'manifest.json',
               'vendor/peerjs.min.js',
               'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
});

self.addEventListener('activate', e =>
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))));

// Cache-first for our own files only. The PeerJS broker (another origin) always goes to the network.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
