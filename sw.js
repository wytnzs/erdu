/* ============================================================
   sw.js 鈥?绂荤嚎缂撳瓨
   澶栧３锛氬畨瑁呮椂棰勭紦瀛?   vendor/cmaps銆乻tandard_fonts锛氱敤鍒版椂鍐嶇紦瀛?   ============================================================ */

const VERSION = 'erdu-v1.4.0';
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/db.js',
  './js/extract.js',
  './js/segment.js',
  './js/tts.js',
  './js/sample.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './vendor/mammoth.browser.min.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // 鍗曚釜鏂囦欢澶辫触涓嶅奖鍝嶆暣浣撳畨瑁?    await Promise.all(SHELL.map((url) => cache.add(url).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // 椤甸潰瀵艰埅锛氳仈缃戜紭鍏堬紝鏂綉鍥為€€鍒扮紦瀛樼殑棣栭〉
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(VERSION);
        cache.put('./index.html', fresh.clone());
        return fresh;
      } catch (_) {
        const cache = await caches.open(VERSION);
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }

  // 闈欐€佽祫婧愶細缂撳瓨浼樺厛 + 鍚庡彴鏇存柊
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req);
    if (hit) {
      if (!/\.(woff2?|ttf|otf)$/.test(url.pathname)) {
        fetch(req).then((res) => { if (res && res.ok) cache.put(req, res.clone()); }).catch(() => {});
      }
      return hit;
    }
    try {
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      return (await cache.match(req)) || Response.error();
    }
  })());
});

