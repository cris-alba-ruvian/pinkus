/* Pinkus Service Worker: die Kasse startet auch ohne WLAN.
   - App-Seite und App-Code (js/): Netz zuerst (max. 3 s), sonst die gespeicherte Version. Online gibt es so immer
     die neueste App, und Seite und Code passen zueinander (kein alter Code zu neuer Seite).
   - Icons/Manifest/Web-Schriften: aus dem Cache, im Hintergrund nichts nachladen.
   Buchungsdaten liegen NICHT hier, sondern in IndexedDB (siehe pinkus.html). */
const CACHE = 'pinkus-shell-v7';
const SHELL = [
  './pinkus.html',
  './js/core.js',
  './js/qr.js',
  './js/tse.js',
  './js/report.js',
  './js/export.js',
  './js/guest.js',
  './js/ec.js',
  './bon.html',
  './gast.html',
  './manifest.webmanifest',
  './icons/pinkus-icon.svg',
  './icons/pinkus-icon-180.png',
  './icons/pinkus-icon-192.png',
  './icons/pinkus-icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('pinkus-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function timeout(ms){ return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }

async function networkFirst(req){
  const cache = await caches.open(CACHE);
  // no-cache: immer beim Server nachfragen (304 ist billig), sonst liefert der HTTP-Cache alte App-Versionen aus
  const net = fetch(req.url, {cache:'no-cache', credentials:'same-origin'}).then(res => {
    if(res && res.ok) cache.put(req, res.clone()); // auch nach dem Timeout: nächster Start ist aktuell
    return res;
  });
  try {
    return await Promise.race([net, timeout(3000)]);
  } catch(err){
    const hit = await cache.match(req, {ignoreSearch:true}) || (req.mode === 'navigate' ? await cache.match('./pinkus.html') : null);
    if(hit) return hit;
    return net; // nichts im Cache: auf das Netz warten
  }
}

async function cacheFirst(req){
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if(hit) return hit;
  const res = await fetch(req);
  if(res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if(req.method !== 'GET') return;
  const url = new URL(req.url);
  if(req.mode === 'navigate' || (url.origin === location.origin && (url.pathname.endsWith('.html') || url.pathname.endsWith('.js')) && !url.pathname.endsWith('/sw.js'))){
    e.respondWith(networkFirst(req));
    return;
  }
  // Später: Anfragen an den Sync-Server (Supabase) nie cachen
  if(url.origin === location.origin || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com'){
    e.respondWith(cacheFirst(req));
  }
});
