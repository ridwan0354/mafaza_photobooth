import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import express from 'express';

import { initDatabase, db } from '../src/db/database.js';
import { apiRouter } from '../src/routes/api.js';

function createMockIdb(storedRecords = new Map(), cacheRecords = new Map()) {
  return {
    open() {
      const req = {};
      setTimeout(() => {
        const dbObj = {
          objectStoreNames: { contains: () => true },
          transaction(storeName) {
            const targetMap = storeName === 'offline_cache' ? cacheRecords : storedRecords;
            const tx = { oncomplete: null, onerror: null };
            const objStore = {
              get(id) {
                const r = {};
                setTimeout(() => {
                  r.result = targetMap.get(id) || null;
                  if (r.onsuccess) r.onsuccess();
                }, 0);
                return r;
              },
              getAll() {
                const r = {};
                setTimeout(() => {
                  r.result = Array.from(targetMap.values());
                  if (r.onsuccess) r.onsuccess();
                }, 0);
                return r;
              },
              put(rec) {
                const r = {};
                const key = storeName === 'offline_cache' ? rec.key : rec.id;
                targetMap.set(key, rec);
                setTimeout(() => {
                  if (r.onsuccess) r.onsuccess();
                  if (tx.oncomplete) tx.oncomplete();
                }, 0);
                return r;
              },
              delete(id) {
                const r = {};
                targetMap.delete(id);
                setTimeout(() => {
                  if (r.onsuccess) r.onsuccess();
                  if (tx.oncomplete) tx.oncomplete();
                }, 0);
                return r;
              }
            };
            tx.objectStore = () => objStore;
            return tx;
          }
        };
        req.result = dbObj;
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    }
  };
}

class MockFormData {
  constructor() { this.fields = []; }
  append(k, v, name) { this.fields.push({ k, v, name }); }
}

test('GET /api/health returns 200 ok with no-store headers', async () => {
  initDatabase();
  const app = express();
  app.use('/api', apiRouter);
  const server = http.createServer(app);
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.status, 'up');
    assert.equal(typeof data.ts, 'number');
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test('Service Worker bypasses /api/health, trips circuit breaker on 502, and marks uncached API fallbacks', async () => {
  const swSrc = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
  const listeners = {};
  const cacheStore = new Map([
    ['https://mafaza.galipatsistem.com/kiosk', { ok: true, status: 200, body: '<html>kiosk-cached</html>', clone() { return this; } }],
    ['https://mafaza.galipatsistem.com/js/kiosk.js', { ok: true, status: 200, body: '// kiosk-js-cached', clone() { return this; } }]
  ]);
  let fetchCalls = 0;

  const mockCaches = {
    async open() {
      return {
        async put(req, res) {
          const key = typeof req === 'string'
            ? (req.startsWith('http') ? req : `https://mafaza.galipatsistem.com${req}`)
            : req.url;
          cacheStore.set(key, res);
        },
        async match(req) {
          const key = typeof req === 'string'
            ? (req.startsWith('http') ? req : `https://mafaza.galipatsistem.com${req}`)
            : req.url;
          return cacheStore.get(key) || undefined;
        },
        async add() {}
      };
    },
    async match(req) {
      const key = typeof req === 'string'
        ? (req.startsWith('http') ? req : `https://mafaza.galipatsistem.com${req}`)
        : req.url;
      return cacheStore.get(key) || undefined;
    },
    async keys() { return []; },
    async delete() { return true; }
  };

  const swCtx = vm.createContext({
    self: {
      location: { origin: 'https://mafaza.galipatsistem.com' },
      skipWaiting() {},
      clients: { claim: async () => {} },
      addEventListener(name, fn) { listeners[name] = fn; }
    },
    navigator: { onLine: true },
    caches: mockCaches,
    URL,
    Response: globalThis.Response,
    fetch: async () => {
      fetchCalls++;
      return new Response('Bad Gateway', { status: 502 });
    },
    Promise, Date, Math, JSON, Array, Object, Error, String, Number, Boolean,
    setTimeout, clearTimeout, console
  });
  vm.runInContext(swSrc, swCtx);

  // 1. /api/health MUST NOT be intercepted by SW
  let interceptedHealth = false;
  listeners.fetch({
    request: { method: 'GET', url: 'https://mafaza.galipatsistem.com/api/health', mode: 'cors', destination: '' },
    respondWith() { interceptedHealth = true; }
  });
  assert.equal(interceptedHealth, false, '/api/health must bypass Service Worker');

  // 2. Navigation hitting HTTP 502 falls back to cached /kiosk AND trips circuit breaker
  let navRespPromise = null;
  listeners.fetch({
    request: { method: 'GET', url: 'https://mafaza.galipatsistem.com/kiosk?fullscreen=1', mode: 'navigate', destination: 'document' },
    respondWith(p) { navRespPromise = p; }
  });
  const navRes = await navRespPromise;
  assert.equal(navRes.body, '<html>kiosk-cached</html>');
  assert.equal(fetchCalls, 1);

  // 3. Immediately following JS request skips network (0ms fast-offline!) due to circuit breaker
  let jsRespPromise = null;
  listeners.fetch({
    request: { method: 'GET', url: 'https://mafaza.galipatsistem.com/js/kiosk.js?v=9.37', mode: 'no-cors', destination: 'script' },
    respondWith(p) { jsRespPromise = p; }
  });
  const jsRes = await jsRespPromise;
  assert.equal(jsRes.body, '// kiosk-js-cached');
  assert.equal(fetchCalls, 1, 'Circuit breaker prevented extra hanging network call for JS');

  // 4. Uncached /api/ fallback includes X-Mafaza-Offline-Fallback: 1 header
  let apiRespPromise = null;
  listeners.fetch({
    request: { method: 'GET', url: 'https://mafaza.galipatsistem.com/api/events/ev_123', mode: 'cors', destination: '' },
    respondWith(p) { apiRespPromise = p; }
  });
  const apiRes = await apiRespPromise;
  assert.equal(apiRes.headers.get('X-Mafaza-Offline-Fallback'), '1');
  const apiJson = await apiRes.json();
  assert.equal(apiJson._offlineFallback, true);
});

test('offline-store detects server-down vs internet-off, enters Auto Local Mode without locking manual mode, and recovers on /api/health', async () => {
  const offlineSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/offline-store.js'), 'utf8');
  const storedRecords = new Map([[
    'sess_pending_1',
    {
      id: 'sess_pending_1',
      eventId: 'ev_1',
      finalImage: 'data:image/jpeg;base64,QQ==',
      captures: [{ poseIndex: 1, dataUrl: 'data:image/jpeg;base64,QQ==' }],
      printRequested: true,
      completedLocally: true,
      synced: false,
      createdAt: Date.now()
    }
  ]]);
  const lsMap = new Map();
  const ssMap = new Map();
  let serverHealthy = false;
  let uploadCalls = 0;
  let healthCalls = 0;
  const toasts = [];
  const navState = { onLine: true };

  const ctx = vm.createContext({
    indexedDB: createMockIdb(storedRecords),
    window: {
      addEventListener() {},
      pbToast(msg, kind) { toasts.push({ msg, kind }); }
    },
    document: { addEventListener() {}, getElementById: () => null },
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => lsMap.set(k, String(v)),
      removeItem: (k) => lsMap.delete(k)
    },
    sessionStorage: {
      getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
      setItem: (k, v) => ssMap.set(k, String(v)),
      removeItem: (k) => ssMap.delete(k)
    },
    navigator: navState,
    FormData: MockFormData,
    fetch: async (url) => {
      if (String(url).startsWith('/api/health')) {
        healthCalls++;
        if (serverHealthy) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true, status: 'up' }) };
        }
        return { ok: false, status: 502, headers: new Headers(), json: async () => ({ error: 'Bad Gateway' }) };
      }
      uploadCalls++;
      if (!serverHealthy) {
        return { ok: false, status: 502, headers: new Headers(), json: async () => ({ error: 'Bad Gateway' }) };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ success: true }) };
    },
    Blob: globalThis.Blob,
    AbortController: globalThis.AbortController,
    Headers: globalThis.Headers,
    atob: globalThis.atob,
    Uint8Array, Promise, Math, Date, JSON, Array, Number, String, Boolean, Error,
    setTimeout, clearTimeout, setInterval: () => 1, console
  });
  vm.runInContext(offlineSrc, ctx);
  const store = ctx.window.pbOfflineStore;

  // Initially online & server reachable
  assert.equal(store.isAutoLocalMode(), false);
  assert.equal(store.isEffectiveLocalMode(), false);
  assert.equal(store.isEffectiveLocalPrintMode(), false);

  // 1. Server goes DOWN (HTTP 502 while WiFi/internet is still ON)
  const okDown = await store.checkServerHealth();
  assert.equal(okDown, false);
  assert.equal(store.isServerDown(), true);
  assert.equal(store.isAutoLocalMode(), true);
  assert.equal(store.isEffectiveLocalMode(), true);
  assert.equal(store.isEffectiveLocalPrintMode(), true);
  assert.equal(store.isLocalDirectMode(), false, 'Auto failover must NOT lock manual pb_kiosk_local_mode');
  assert.ok(toasts.some(t => /Mode Lokal/i.test(t.msg)));

  // Background auto-sync MUST NOT hammer dead server
  await store.syncAllPending();
  assert.equal(uploadCalls, 0);

  // 2. Internet goes OFF
  navState.onLine = false;
  assert.equal(store.isInternetOffline(), true);
  assert.equal(store.isAutoLocalMode(), true);
  assert.equal(store.isEffectiveLocalPrintMode(), true);

  // 3. Internet & Server RECOVER -> checkServerHealth exits Auto Local Mode and syncs queued sessions!
  navState.onLine = true;
  serverHealthy = true;
  const okUp = await store.checkServerHealth();
  assert.equal(okUp, true);
  assert.equal(store.isServerDown(), false);
  assert.equal(store.isAutoLocalMode(), false);
  assert.equal(store.isEffectiveLocalPrintMode(), false);
  assert.ok(healthCalls >= 2);

  await store.syncAllPending();
  assert.equal(uploadCalls, 1, 'Pending local session uploaded after server recovery');
  assert.equal(storedRecords.size, 0, 'Local queue cleared after successful sync');
});

test('Kiosk automatically enters local mode for photo flow & local print when internet is off OR server returns 502', async () => {
  const kioskSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/kiosk.js'), 'utf8');
  const offlineSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/offline-store.js'), 'utf8');
  const storedRecords = new Map();
  const cacheRecords = new Map([
    ['event_ev_live', { key: 'event_ev_live', value: { id: 'ev_live', name: 'Wedding Live', config: { qrRequirement: 'required', shotsCount: 3 } } }]
  ]);
  const lsMap = new Map([
    ['pb_guest_pass_pool_tenant_studiokeren_01_ev_live', JSON.stringify([
      { id: 'gp_pool_1', token: 'tok_pool_1', token_plain: 'tok_pool_1', galleryUrl: '/gallery/g/tok_pool_1', qrDataUrl: 'data:image/png;base64,AA==' }
    ])]
  ]);
  const navState = { onLine: true };
  let serverStatus = 502;
  const localAgentPrints = [];
  const screensShown = [];

  const mockCanvas = {
    width: 1200,
    height: 1800,
    toBlob(cb) { cb(new Blob(['jpgdata'], { type: 'image/jpeg' })); },
    toDataURL() { return 'data:image/png;base64,iVBORw0KGgo='; },
    getContext() { return { drawImage() {}, fillRect() {}, save() {}, restore() {} }; }
  };
  const elements = {
    finalCanvas: mockCanvas,
    btnPrintSession: { disabled: false, innerHTML: '' },
    printStatusBanner: { style: {}, innerText: '', innerHTML: '' },
    kioskPrintModalSubtitle: { innerText: '' },
    kioskPrintModalConfirmBtn: { innerText: '' },
    kioskPrint5rNoticeText: { innerHTML: '' },
    kioskPaperReadyRow: { style: {} },
    printCopiesSelect: { value: '2' }
  };

  const ctx = vm.createContext({
    indexedDB: createMockIdb(storedRecords, cacheRecords),
    URL, URLSearchParams, AbortController: globalThis.AbortController, Headers: globalThis.Headers,
    Blob: globalThis.Blob, FormData: MockFormData, FileReader: class {
      readAsDataURL() { setTimeout(() => { this.result = 'data:image/jpeg;base64,QQ=='; if (this.onloadend) this.onloadend(); }, 0); }
    },
    atob: globalThis.atob,
    Uint8Array, Promise, Math, Date, JSON, Set, Array, Number, String, Boolean, Error,
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => lsMap.set(k, String(v)),
      removeItem: (k) => lsMap.delete(k)
    },
    navigator: navState,
    document: {
      head: { appendChild() {} },
      body: { classList: { toggle() {} } },
      title: '',
      getElementById: (id) => elements[id] || null,
      querySelectorAll: () => [],
      createElement: () => ({ ...mockCanvas, style: {} })
    },
    window: {
      location: { origin: 'https://mafaza.galipatsistem.com', search: '' },
      addEventListener() {},
      pbToast() {},
      async pbTryLocalPrintAgent(payload) {
        localAgentPrints.push(payload);
        return { ok: true, printerName: 'Epson L8050 Local' };
      }
    },
    fetch: async () => ({
      ok: serverStatus >= 200 && serverStatus < 300,
      status: serverStatus,
      headers: new Headers(),
      json: async () => ({ error: 'Server Down' })
    }),
    setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout,
    requestAnimationFrame: (fn) => fn(), console
  });

  vm.runInContext(offlineSrc, ctx);
  ctx.pbOfflineStore = ctx.window.pbOfflineStore;
  vm.runInContext(kioskSrc.replace(/\n\/\/ Global kiosk instance[\s\S]*$/, '\n'), ctx);

  const kEng = vm.runInContext('Object.create(KioskEngine.prototype)', ctx);
  kEng.tenantId = 'tenant_studiokeren_01';
  kEng.eventId = 'ev_live';
  kEng.deviceId = 'dev_kiosk_1';
  kEng.eventData = { id: 'ev_live', name: 'Wedding Live', config: { qrRequirement: 'required' } };
  kEng.eventConfig = { qrRequirement: 'required' };
  kEng.selectedMode = 'single';
  kEng.selectedTemplate = { id: 'tpl_1', name: 'Classic 4R', orientation: 'portrait', qr_position: 'none' };
  kEng.templates = [kEng.selectedTemplate];
  kEng.posesCaptured = ['data:image/jpeg;base64,QQ=='];
  kEng.liveClips = [];
  kEng.sessionId = 'sess_live_001';
  kEng.guestPass = null;
  kEng.activePrinterName = 'Epson L8050';
  kEng.syncDefaultEventPhotoFilter = () => {};
  kEng.applyCameraImageAdjustToLiveVideo = () => {};
  kEng.stopQrScannerLoop = () => {};
  kEng.renderTemplateSelection = () => {};
  kEng.showScreen = (id) => { screensShown.push(id); };
  kEng.syncDeviceEventLockUI = () => {};
  kEng.applyKioskWelcomeText = () => {};
  kEng.applyKioskBackground = () => {};
  kEng.renderStepProgressBars = () => {};
  kEng.buildPrintableDataUrl = async () => 'data:image/png;base64,iVBORw0KGgo=';

  // Scenario A: Server unexpectedly returns HTTP 502 while clicking Print!
  await kEng.printCurrentSession(false, { copies: 2, paperSize: '4x6', paperLabel: '4R', paperConfirmed: true });
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(ctx.window.pbOfflineStore.isServerDown(), true, 'HTTP 502 tripped Server Down Auto Local Mode');
  assert.equal(localAgentPrints.length, 1, 'Kiosk automatically failed over to Local Print Agent!');
  assert.equal(localAgentPrints[0].copies, 2);
  assert.equal(localAgentPrints[0].paperSize, '4x6');
  const savedAfter502 = storedRecords.get('sess_live_001');
  assert.ok(savedAfter502, 'Photo session backed up locally in IndexedDB');
  assert.equal(savedAfter502.printRequested, true);
  assert.equal(savedAfter502.completedLocally, true, 'Marked completedLocally=true so sync never double-prints');

  // Verify Print Modal immediately reflects Auto Local Mode
  kEng.syncPrintOptionsModalLabels();
  assert.match(elements.kioskPrintModalConfirmBtn.innerText, /Mode Lokal Otomatis/i);

  // Verify next guest startSession() skips QR screen even though event had qrRequirement='required'
  await kEng.startSession();
  assert.equal(screensShown[screensShown.length - 1], 'screenTemplate', 'Skips QR screen automatically when server is down');

  // Scenario B: Internet is completely OFF (airplane mode) -> instant local print with 0 server calls
  navState.onLine = false;
  kEng.sessionId = 'sess_offline_002';
  await kEng.printCurrentSession(false, { copies: 1, paperSize: '5x7', paperLabel: '5R', paperConfirmed: true });
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(localAgentPrints.length, 2, 'Offline print went directly to Local Print Agent');
  assert.equal(localAgentPrints[1].paperSize, '5x7');
  const savedOffline = storedRecords.get('sess_offline_002');
  assert.ok(savedOffline);
  assert.equal(savedOffline.completedLocally, true);
  assert.equal(savedOffline.printPaperSize, '5x7');

  // Verify SW fallback response NEVER overwrites cached eventData in fetchEventConfig
  navState.onLine = true;
  ctx.window.pbOfflineStore.reportServerHealthy({ silent: true, triggerSync: false });
  ctx.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'X-Mafaza-Offline-Fallback': '1' }),
    json: async () => ({ offline: true, _offlineFallback: true })
  });
  await kEng.fetchEventConfig();
  assert.equal(kEng.eventData.id, 'ev_live', 'Cached eventData preserved and NOT overwritten by SW fallback');
});

test('Mingle automatically fails over to local printing on internet-off and server-down (HTTP 502)', async () => {
  const mingleSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/mingle.js'), 'utf8');
  const offlineSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/offline-store.js'), 'utf8');
  const storedRecords = new Map();
  const lsMap = new Map();
  const navState = { onLine: true };
  const localPrints = [];
  const toasts = [];

  const mockCanvas = {
    width: 1200,
    height: 1800,
    toBlob(cb) { cb(new Blob(['jpg'], { type: 'image/jpeg' })); },
    toDataURL() { return 'data:image/png;base64,iVBORw0KGgo='; }
  };

  const ctx = vm.createContext({
    indexedDB: createMockIdb(storedRecords),
    URL, URLSearchParams, AbortController: globalThis.AbortController, Headers: globalThis.Headers,
    Blob: globalThis.Blob, FormData: MockFormData, FileReader: class {
      readAsDataURL() { setTimeout(() => { this.result = 'data:image/jpeg;base64,QQ=='; if (this.onloadend) this.onloadend(); }, 0); }
    },
    atob: globalThis.atob,
    Uint8Array, Promise, Math, Date, JSON, Set, Array, Number, String, Boolean, Error,
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => lsMap.set(k, String(v)),
      removeItem: (k) => lsMap.delete(k)
    },
    navigator: navState,
    document: {
      head: { appendChild() {} },
      body: { classList: { toggle() {} } },
      getElementById: (id) => (id === 'mingleFinalCanvas' ? mockCanvas : null),
      querySelectorAll: () => [],
      createElement: () => ({ ...mockCanvas, style: {} })
    },
    window: {
      location: { origin: 'https://mafaza.galipatsistem.com', search: '' },
      addEventListener() {},
      pbToast() {},
      async pbTryLocalPrintAgent(payload) {
        localPrints.push(payload);
        return { ok: true, printerName: 'Epson Mingle Local' };
      }
    },
    fetch: async () => ({
      ok: false,
      status: 503,
      headers: new Headers(),
      json: async () => ({ error: 'Service Unavailable' })
    }),
    setInterval: () => 1, clearInterval: () => {}, setTimeout, clearTimeout,
    requestAnimationFrame: (fn) => fn(), console
  });

  vm.runInContext(offlineSrc, ctx);
  ctx.pbOfflineStore = ctx.window.pbOfflineStore;
  vm.runInContext(mingleSrc.replace(/\nwindow\.mingle\s*=\s*new MingleBoothEngine\(\);\s*$/, '\n'), ctx);

  const mEng = vm.runInContext('Object.create(MingleBoothEngine.prototype)', ctx);
  mEng.tenantId = 'tenant_studiokeren_01';
  mEng.eventId = 'ev_mingle';
  mEng.sessionId = 'sess_mgl_503';
  mEng.filesOnlyMode = false;
  mEng.capturedPhotos = [];
  mEng.selectedTemplate = { id: 'tpl_m1', name: 'Mingle 4R', orientation: 'portrait', qr_position: 'none' };
  mEng.modalPrintCopies = 1;
  mEng.modalPrintPaper = '4R';
  mEng.showToast = (msg) => toasts.push(msg);
  mEng.updateOfflineGalleryBadge = () => {};
  mEng.buildPrintableDataUrl = async () => 'data:image/png;base64,iVBORw0KGgo=';

  // 1. Server returns 503 during Mingle print -> trips Server Down AND prints locally automatically!
  await mEng.printResult({ copies: 1, paperSize: '4x6', paperLabel: '4R', paperConfirmed: true });
  assert.equal(ctx.window.pbOfflineStore.isServerDown(), true);
  assert.equal(localPrints.length, 1, 'Mingle failed over to Local Print Agent on HTTP 503');
  const rec = storedRecords.get('sess_mgl_503');
  assert.ok(rec);
  assert.equal(rec.completedLocally, true);

  // 2. Internet OFF -> immediately prints locally without calling server
  navState.onLine = false;
  mEng.sessionId = 'sess_mgl_offline';
  await mEng.printResult({ copies: 2, paperSize: '5x7', paperLabel: '5R', paperConfirmed: true });
  assert.equal(localPrints.length, 2);
  const recOff = storedRecords.get('sess_mgl_offline');
  assert.ok(recOff);
  assert.equal(recOff.completedLocally, true);
});

test('pbHardReloadApp refuses to wipe offline SW cache when internet is off or server is down', async () => {
  const notifySrc = fs.readFileSync(path.join(process.cwd(), 'public/js/notify.js'), 'utf8');
  let cachesDeleted = 0;
  let swUnregistered = 0;
  let reloaded = false;
  const toasts = [];

  const ctx = vm.createContext({
    window: {
      location: { href: 'https://mafaza.galipatsistem.com/kiosk', replace() { reloaded = true; }, reload() { reloaded = true; } },
      pbToast(msg) { toasts.push(msg); }
    },
    document: { head: { appendChild() {} }, body: { appendChild() {} }, getElementById: () => null },
    navigator: {
      onLine: true,
      serviceWorker: {
        async getRegistrations() { return [{ async unregister() { swUnregistered++; return true; } }]; }
      }
    },
    caches: {
      async keys() { return ['mafaza-offline-v4.65']; },
      async delete() { cachesDeleted++; return true; }
    },
    fetch: async () => ({ ok: false, status: 502, headers: new Headers() }),
    AbortController: globalThis.AbortController,
    Headers: globalThis.Headers,
    URL, Promise, Date, setTimeout, clearTimeout, console
  });
  vm.runInContext(notifySrc, ctx);

  await ctx.window.pbHardReloadApp();
  assert.equal(cachesDeleted, 0, 'Must NOT delete offline cache when server is down');
  assert.equal(swUnregistered, 0, 'Must NOT unregister SW when server is down');
  assert.equal(reloaded, false, 'Must NOT reload into broken offline page');
  assert.ok(toasts.some(t => /dibatalkan/i.test(t)));
});

test('Print Agent, Android Kiosk, and iOS Kiosk include offline & server-down resilience guards', () => {
  const agentSrc = fs.readFileSync(path.join(process.cwd(), 'print-agent/mafaza-print-agent.mjs'), 'utf8');
  const androidSrc = fs.readFileSync(path.join(process.cwd(), 'android-kiosk/src/com/mafaza/photobooth/kiosk/MainActivity.java'), 'utf8');
  const iosSrc = fs.readFileSync(path.join(process.cwd(), 'ios-kiosk/MafazaKioskApp.swift'), 'utf8');

  assert.match(agentSrc, /localReady:\s*true/);
  assert.match(agentSrc, /if\s*\(!printer\s*\|\|\s*printer\.status\s*===\s*'offline'\)/);
  assert.match(androidSrc, /onReceivedError\(/);
  assert.match(androidSrc, /onReceivedHttpError\(/);
  assert.match(androidSrc, /LOAD_CACHE_ELSE_NETWORK/);
  assert.match(iosSrc, /didFailProvisionalNavigation/);
  assert.match(iosSrc, /returnCacheDataElseLoad/);
  assert.doesNotMatch(iosSrc, /reloadIgnoringLocalCacheData/);
});

test('Mingle weak-WiFi anti-loss: Write-Ahead IndexedDB save before upload, Refresh triggers sync, wake-up listeners & idempotent localSessionId', async () => {
  const mingleSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/mingle.js'), 'utf8');
  const offlineSrc = fs.readFileSync(path.join(process.cwd(), 'public/js/offline-store.js'), 'utf8');
  const notifySrc = fs.readFileSync(path.join(process.cwd(), 'public/js/notify.js'), 'utf8');

  // 1. Write-ahead save MUST run in _runIssuePassCreateAndSync BEFORE /api/guest-passes/issue & /api/kiosk/sessions
  const syncFnStart = mingleSrc.indexOf('async _runIssuePassCreateAndSync()');
  assert.ok(syncFnStart > 0, '_runIssuePassCreateAndSync must exist');
  const syncFnBody = mingleSrc.slice(syncFnStart);
  const idxWriteAhead = syncFnBody.indexOf('WRITE-AHEAD SAFETY SAVE');
  const idxGuestPass = syncFnBody.indexOf('/api/guest-passes/issue');
  const idxSessionCreate = syncFnBody.indexOf("'/api/kiosk/sessions'");
  assert.ok(idxWriteAhead > 0, 'mingle.js must perform write-ahead save');
  assert.ok(idxWriteAhead < idxGuestPass, 'Write-ahead save must happen BEFORE guest-passes network call');
  assert.ok(idxWriteAhead < idxSessionCreate, 'Write-ahead save must happen BEFORE session create network call');

  // 2. fetchWithTimeout recovery must allow triggerSync: true (never suppress recovery sync!)
  assert.match(mingleSrc, /reportServerHealthy\(\{\s*silent:\s*true,\s*triggerSync:\s*true\s*\}\)/);

  // 3. refreshAll() must check server health, release stale holds & run syncAllPending({ manual: true })
  const refreshMatch = mingleSrc.match(/async refreshAll\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(refreshMatch, 'refreshAll method must exist');
  assert.match(refreshMatch[0], /releaseStaleWriteAheadHolds/);
  assert.match(refreshMatch[0], /checkServerHealth/);
  assert.match(refreshMatch[0], /syncAllPending\(null,\s*\{\s*manual:\s*true\s*\}\)/);

  // 4. offline-store.js must support holdSyncUntil, releaseStaleWriteAheadHolds, printerStation & visibility/focus wake-up sync
  assert.match(offlineSrc, /releaseStaleWriteAheadHolds/);
  assert.match(offlineSrc, /holdSyncUntil/);
  assert.match(offlineSrc, /printerStation/);
  assert.match(offlineSrc, /visibilitychange/);

  // 5. notify.js Hard Refresh must await _writeAheadSavePromise before reload
  assert.match(notifySrc, /_writeAheadSavePromise/);

  // 6. Backend POST /api/kiosk/sessions deduplicates cleanly by localSessionId
  const app = express();
  app.use((req, res, next) => { req.cookies = {}; next(); });
  app.use(express.json());
  app.use('/api', apiRouter);
  const srv = app.listen(0);
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const uniqueLocalId = `sess_mgl_test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  let createdSessionId = null;

  try {
    const tenantId = 'tenant_studiokeren_01';
    const evRow = db.prepare('SELECT id FROM events WHERE tenant_id = ? LIMIT 1').get(tenantId);
    assert.ok(evRow && evRow.id, 'Need at least 1 event in DB');

    const body = JSON.stringify({
      tenantId,
      eventId: evRow.id,
      mode: 'multi',
      localSessionId: uniqueLocalId
    });
    const r1 = await fetch(`${baseUrl}/api/kiosk/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    createdSessionId = d1.sessionId;
    assert.ok(createdSessionId);

    const r2 = await fetch(`${baseUrl}/api/kiosk/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.equal(d2.sessionId, createdSessionId, 'Repeated POST /api/kiosk/sessions with same localSessionId must return same sessionId without creating duplicates');
    assert.equal(d2.deduplicated, true);
  } finally {
    srv.close();
    if (createdSessionId) {
      db.prepare('DELETE FROM photo_sessions WHERE id = ?').run(createdSessionId);
    }
  }
});

test('Admin logout anti-reload-loop & Kiosk/Mingle sequential event-to-template refresh', () => {
  const root = process.cwd();
  const serverSrc = fs.readFileSync(path.join(root, 'src/server.js'), 'utf8');
  const swSrc = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  const adminJs = fs.readFileSync(path.join(root, 'public/js/admin.js'), 'utf8');
  const loginHtml = fs.readFileSync(path.join(root, 'public/admin-login.html'), 'utf8');
  const mingleJs = fs.readFileSync(path.join(root, 'public/js/mingle.js'), 'utf8');
  const kioskJs = fs.readFileSync(path.join(root, 'public/js/kiosk.js'), 'utf8');

  // 1. Admin logout & 401 redirect must go to /admin/login (never loop back to cached /admin)
  assert.match(serverSrc, /Cache-Control', 'no-store, no-cache, must-revalidate, private'/);
  assert.match(serverSrc, /logged_out === '1'/);
  assert.match(swSrc, /url\.pathname === '\/admin\/login'/);
  assert.match(swSrc, /MAFAZA_CLEAR_ADMIN_CACHE/);
  assert.match(swSrc, /pageType === 'admin-login'[\s\S]*cache\.delete\('\/admin'\)/);
  assert.match(adminJs, /clearAdminClientAuthAndCaches/);
  assert.match(adminJs, /window\.location\.replace\('\/admin\/login\?logged_out=1'\)/);
  assert.match(adminJs, /window\.location\.replace\('\/admin\/login\?expired=1'\)/);
  assert.match(loginHtml, /purgeStaleAdminCacheOnLoginPage/);

  // 2. Mingle init() & refreshAll() must await fetchEventConfig() BEFORE fetchTemplates() (no parallel race!)
  const initStart = mingleJs.indexOf('async init()');
  const initBody = mingleJs.slice(initStart, initStart + 1100);
  assert.doesNotMatch(initBody, /Promise\.allSettled\(\[\s*this\.fetchEventConfig\(\),\s*this\.fetchTemplates\(\)/);
  assert.ok(initBody.indexOf('await this.fetchEventConfig()') < initBody.indexOf('await this.fetchTemplates()'));

  const refreshStart = mingleJs.indexOf('async refreshAll()');
  const refreshBody = mingleJs.slice(refreshStart, refreshStart + 900);
  assert.ok(refreshBody.indexOf('await this.fetchEventConfig()') < refreshBody.indexOf('await this.fetchTemplates()'));

  // 3. Kiosk & Mingle clear stale templates on eventId change and guard against cross-event leakage
  assert.match(mingleJs, /prevEventId && this\.eventId && prevEventId !== this\.eventId/);
  assert.match(mingleJs, /!t\.event_id \|\| t\.event_id === reqEventId/);
  assert.match(kioskJs, /prevEventId && this\.eventId && prevEventId !== this\.eventId/);
  assert.match(kioskJs, /!t\.event_id \|\| t\.event_id === reqEventId/);
  assert.match(kioskJs, /openTemplateChooserDirectly[\s\S]*await this\.fetchEventConfig\(\)[\s\S]*await this\.fetchTemplates\(\)/);
});
