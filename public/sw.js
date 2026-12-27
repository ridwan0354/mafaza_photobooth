/**
 * MAFAZA PHOTOBOOTH - UNIVERSAL PWA SERVICE WORKER
 * ---------------------------------------------------------------------------
 * Menjamin halaman https://mafaza.galipatsistem.com/kiosk dan /admin
 * dapat diakses 100% saat MODE PESAWAT (tanpa internet sama sekali),
 * dan tetap bisa dibuka kembali saat di-refresh (F5 / reload).
 */

const CACHE_NAME = 'mafaza-offline-v4.76';

// Circuit breaker in-memory: begitu server terdeteksi down/5xx/timeout, SW langsung melayani dari cache (0ms)
// tanpa membuat setiap file JS/CSS/API menunggu timeout berulang kali.
let serverUnreachableUntil = 0;

function isFastOffline() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return Date.now() < serverUnreachableUntil;
}

function markServerUnreachable(ms = 12000) {
  serverUnreachableUntil = Math.max(serverUnreachableUntil, Date.now() + ms);
}

function markServerReachable() {
  serverUnreachableUntil = 0;
}

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'MAFAZA_SERVER_STATUS') {
    if (data.reachable === false) markServerUnreachable(data.ttlMs || 15000);
    else if (data.reachable === true) markServerReachable();
  } else if (data.type === 'MAFAZA_CLEAR_ADMIN_CACHE') {
    event.waitUntil(
      caches.open(CACHE_NAME).then(async (cache) => {
        const keys = await cache.keys();
        for (const req of keys) {
          try {
            const u = new URL(req.url);
            if (u.pathname === '/admin' || u.pathname === '/admin.html' || u.pathname.startsWith('/admin/')) {
              await cache.delete(req);
            }
          } catch (e) {}
        }
      }).catch(() => {})
    );
  } else if (data.type === 'MAFAZA_PRECACHE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil(
      caches.open(CACHE_NAME).then(async (cache) => {
        for (const rawUrl of data.urls) {
          try {
            if (!rawUrl || typeof rawUrl !== 'string') continue;
            const resolved = new URL(rawUrl, self.location.origin);
            if (resolved.origin !== self.location.origin) continue;
            const existing = await cache.match(resolved.href);
            if (existing) continue;
            const res = await fetch(resolved.href);
            if (res && res.ok) {
              await cache.put(resolved.href, res.clone());
            }
          } catch (e) {}
        }
      })
    );
  }
});

const PRECACHE_ASSETS = [
  '/',
  '/kiosk',
  '/kiosk.html',
  '/mingle',
  '/mingle.html',
  '/admin',
  '/admin.html',
  '/admin-login.html',
  '/gallery.html',
  '/manifest.json',
  '/manifest-kiosk.json',
  '/js/kiosk.js',
  '/js/mingle.js',
  '/js/mingle-running.js',
  '/js/strava-stickers.js',
  '/js/admin.js',
  '/js/admin-running.js',
  '/js/admin-manual-upload.js',
  '/js/notify.js',
  '/js/print-client.js',
  '/js/offline-store.js',
  '/js/event-gallery-viewer.js',
  '/js/photo-filters.js',
  '/js/ar-living-print.js',
  '/js/gallery-frame-editor.js',
  '/js/landing.js',
  '/css/styles.css',
  '/css/landing.css',
  '/assets/icons/icon.svg',
  '/assets/icons/logo-mafaza.png',
  '/assets/logo-mafaza.jpg',
  '/assets/templates/single-green-template.svg',
  '/assets/templates/strip-green-template.svg'
];

// Fallback JSON ketika offline agar API call tidak melempar uncaught network error
const API_FALLBACKS = {
  '/api/camera/status': {
    cameraSystemStatus: { detectedCameras: [], activeDevice: null },
    config: { cameraMode: 'virtual', cameraBrand: 'generic' }
  },
  '/api/printers/profile': {
    name: 'Printer Foto Perangkat',
    settings: { maxCopies: 4, mode: 'prompt' }
  },
  '/api/events/active/current': {
    activeEventId: 'event_wedding_dimas_sarah'
  },
  '/api/templates': []
};

// 1. Install Event: Pre-cache seluruh App Shell & Asset Utama
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      console.log('📦 [ServiceWorker] Pre-caching App Shell untuk Kiosk & Admin Offline...');
      // Pre-cache satu per satu agar jika salah satu asset 404, asset lain tetap tersimpan sempurna
      for (const url of PRECACHE_ASSETS) {
        try {
          await cache.add(url);
        } catch (err) {
          console.warn(`Gagal pre-cache ${url}:`, err.message);
        }
      }
    })
  );
});

// 2. Activate Event: Bersihkan cache versi lama & claim clients
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('🧹 [ServiceWorker] Membersihkan cache lama:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// 3. Fetch Event: Intercept semua request saat online maupun offline
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Hanya proses method GET, skema HTTP/HTTPS, dan origin aplikasi sendiri.
  // Permintaan ke USB Camera Bridge lokal (127.0.0.1:19898 / 19899 / 5513) atau origin lain
  // TIDAK boleh di-intercept atau disimpan di cache (mencegah foto lama muncul lagi saat seq=1 berulang).
  if (req.method !== 'GET' || !url.protocol.startsWith('http')) return;
  if (url.origin !== self.location.origin) return;
  if (
    url.hostname === '127.0.0.1' ||
    (url.hostname === 'localhost' && ['19898', '19899', '5513'].includes(url.port)) ||
    url.pathname === '/physical_capture.jpg' ||
    url.pathname === '/captured_pose.jpg' ||
    url.pathname === '/frame.jpg'
  ) {
    return;
  }

  // Installer APK, thumbnail galeri immutable, lembar cetak (/sheet), health probe (/api/health), halaman login admin, dan rute Event Lari realtime ditangani langsung ke jaringan tanpa cache SW.
  if (
    url.pathname.endsWith('.apk') ||
    url.pathname.startsWith('/api/photos/thumb/') ||
    (url.pathname.startsWith('/api/photos/') && url.pathname.endsWith('/sheet')) ||
    url.pathname === '/api/health' ||
    url.pathname === '/admin/login' ||
    url.pathname.startsWith('/api/running/') ||
    url.pathname === '/run' ||
    url.pathname.startsWith('/run/') ||
    url.pathname === '/crew-run' ||
    url.pathname.startsWith('/crew-run/')
  ) {
    return;
  }

  // A. NAVIGASI HALAMAN HTML (Kiosk, Mingle, Admin, Gallery)
  // Saat internet mati atau server sedang down (circuit breaker aktif), langsung kembalikan HTML dari cache (0ms).
  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith(
      (async () => {
        const isAdminNav = url.pathname === '/admin' || url.pathname === '/admin.html' || url.pathname.startsWith('/admin/');
        if (isAdminNav || !isFastOffline()) {
          try {
            // Untuk /admin beri timeout lebih longgar (5s) + cache: 'no-store' agar status login/logout selalu segar dari server
            const navTimeoutMs = isAdminNav ? 5000 : 2200;
            const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), navTimeoutMs));
            const netRes = await Promise.race([
              isAdminNav ? fetch(req, { cache: 'no-store' }) : fetch(req),
              timeoutPromise
            ]);
            if (netRes && netRes.ok) {
              markServerReachable();
              const cache = await caches.open(CACHE_NAME);
              const pageType = netRes.headers ? netRes.headers.get('X-Mafaza-Page') : null;
              if (pageType === 'admin') {
                cache.put(req, netRes.clone());
                cache.put('/admin', netRes.clone());
              } else if (pageType === 'admin-login') {
                // Hapus cache /admin lama yang masih terautentikasi agar logout tidak pernah memicu loop refresh!
                cache.delete('/admin').catch(() => {});
                cache.delete('/admin.html').catch(() => {});
                cache.delete(req).catch(() => {});
              } else {
                cache.put(req, netRes.clone());
                if (url.pathname === '/kiosk' || url.pathname === '/mingle') {
                  cache.put(url.pathname, netRes.clone());
                }
              }
              return netRes;
            }
            if (netRes && netRes.status >= 500) {
              markServerUnreachable(12000);
            }
          } catch (netErr) {
            markServerUnreachable(12000);
          }
        }

        // Ambil dari Cache
        const cached = await caches.match(req);
        if (cached) return cached;

        // Fallback navigasi rute khusus
        if (url.pathname.startsWith('/admin')) {
          const adm = await caches.match('/admin') || await caches.match('/admin.html');
          if (adm) return adm;
        }

        if (url.pathname.startsWith('/kiosk')) {
          const ksk = await caches.match('/kiosk') || await caches.match('/kiosk.html');
          if (ksk) return ksk;
        }

        if (url.pathname.startsWith('/mingle')) {
          const mgl = await caches.match('/mingle') || await caches.match('/mingle.html');
          if (mgl) return mgl;
        }

        if (url.pathname.startsWith('/gallery')) {
          const gal = await caches.match('/gallery.html');
          if (gal) return gal;
        }

        return (await caches.match('/')) || new Response('Offline - Silakan buka halaman saat online terlebih dahulu.', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      })()
    );
    return;
  }

  // B. ENDPOINT API GET (saat server down / offline langsung pakai cache tanpa menunggu timeout berulang)
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      (async () => {
        if (!isFastOffline()) {
          try {
            const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('API timeout')), 4500));
            const netRes = await Promise.race([fetch(req, { cache: 'no-store' }), timeoutPromise]);
            if (netRes && netRes.ok) {
              markServerReachable();
              // Cache respon API sukses untuk cadangan saat offline
              const cache = await caches.open(CACHE_NAME);
              cache.put(req, netRes.clone());
              return netRes;
            }
            if (netRes && netRes.status >= 500) {
              markServerUnreachable(12000);
            } else if (netRes) {
              // 4xx (mis. 401/404) berarti server hidup, kembalikan langsung ke aplikasi
              markServerReachable();
              return netRes;
            }
          } catch (netErr) {
            markServerUnreachable(12000);
          }
        }

        // Jika offline / server down, cari di cache terlebih dahulu
        const cached = await caches.match(req);
        if (cached) return cached;

        // Fallback graceful JSON jika belum pernah tercache (ditandai X-Mafaza-Offline-Fallback agar tidak menimpa IndexedDB/localStorage)
        for (const [route, fallbackData] of Object.entries(API_FALLBACKS)) {
          if (url.pathname.startsWith(route)) {
            const payload = Array.isArray(fallbackData)
              ? fallbackData
              : { ...fallbackData, _offlineFallback: true };
            return new Response(JSON.stringify(payload), {
              headers: {
                'Content-Type': 'application/json',
                'X-Mafaza-Offline-Fallback': '1'
              }
            });
          }
        }

        return new Response(JSON.stringify({ offline: true, _offlineFallback: true, error: 'Offline mode active' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Mafaza-Offline-Fallback': '1'
          }
        });
      })()
    );
    return;
  }

  // C. ASSET STATIK (JS & CSS: instan dari cache saat offline/server down; Network-First cepat saat online)
  if (url.pathname.endsWith('.js') || url.pathname.endsWith('.css')) {
    event.respondWith(
      (async () => {
        if (isFastOffline()) {
          const cachedFast = await caches.match(req) || await caches.match(url.pathname);
          if (cachedFast) return cachedFast;
        }
        try {
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), 3000));
          const netRes = await Promise.race([fetch(req, { cache: 'no-store' }), timeoutPromise]);
          if (netRes && netRes.ok && req.url.startsWith('http')) {
            markServerReachable();
            const cache = await caches.open(CACHE_NAME);
            cache.put(req, netRes.clone());
            cache.put(url.pathname, netRes.clone());
            return netRes;
          }
          if (netRes && netRes.status >= 500) {
            markServerUnreachable(12000);
          }
        } catch (err) {
          markServerUnreachable(12000);
        }
        const cached = await caches.match(req) || await caches.match(url.pathname);
        return cached || new Response('', { status: 504 });
      })()
    );
    return;
  }

  // File /uploads/ bersifat immutable (nama file unik) -> Cache-First agar tidak memicu background re-fetch tiap kali dibuka
  if (url.pathname.startsWith('/uploads/')) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(req) || await caches.match(url.pathname);
        if (cached) return cached;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          return new Response('', { status: 404 });
        }
        try {
          const netRes = await fetch(req);
          if (netRes && netRes.ok && req.url.startsWith('http')) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(req, netRes.clone());
          }
          return netRes;
        } catch (err) {
          return cached || new Response('', { status: 404 });
        }
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(req);
      const fetchPromise = fetch(req)
        .then(async (netRes) => {
          if (netRes && netRes.ok && req.url.startsWith('http')) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(req, netRes.clone());
          }
          return netRes;
        })
        .catch(() => cached);

      return cached || fetchPromise;
    })()
  );
});
