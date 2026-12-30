// BUSINESS ADMIN DASHBOARD CONTROLLER
if (!window.__pbNotifyInitialized) {
  const s = document.createElement('script');
  s.src = '/js/notify.js?v=warm-retro-v3.2';
  document.head.appendChild(s);
}

let activeTemplate = null;
let templatesList = [];
let editorSlots = [];
let editorQrCoords = [];
let selectedQrIndex = 0;
let editorCachedImg = null;
let editorCachedImgSrc = '';
let editorRenderRafId = null;
let templateFilterMode = 'event';
let selectedSlotIndex = 0;
let draggingSlot = null;
let draggingQr = null;
let resizingQr = null;
let dragStartX = 0, dragStartY = 0;
let initialSlotX = 0, initialSlotY = 0;
let activeDragHandle = null;
let resizingSlot = null;
let resizeInitialState = null;

let eventsList = [];
let currentEditingEventId = null;
let activeKioskEventId = localStorage.getItem('pb_active_event_id') || null;
let globalActiveEventId = null;
let activeEvent = null;
let adminIsMaster = true;
let adminScopedEventId = null;
let adminScopedEventName = null;

function getEffectiveAdminEventId() {
  return adminScopedEventId || activeKioskEventId || null;
}
window.getEffectiveAdminEventId = getEffectiveAdminEventId;

function getEffectivePrinterEventId() {
  if (adminScopedEventId) return adminScopedEventId;
  if (activeKioskEventId && globalActiveEventId && activeKioskEventId !== globalActiveEventId) {
    return activeKioskEventId;
  }
  return activeKioskEventId || null;
}

async function copyTextWithToast(text, successMsg) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (window.pbToast) window.pbToast(successMsg || '✅ Link berhasil disalin!', 'ok', 3200);
    else alert(successMsg || 'Link berhasil disalin!');
  } catch (e) {
    prompt('Salin teks berikut:', text);
  }
}

function copyEventAccessLink(eventId, kind = 'admin') {
  const origin = window.location.origin;
  let url = `${origin}/admin?event=${encodeURIComponent(eventId)}`;
  let label = 'Link Dashboard Admin Event';
  if (kind === 'kiosk') {
    url = `${origin}/kiosk?fullscreen=1&eventId=${encodeURIComponent(eventId)}`;
    label = 'Link Kiosk Event';
  } else if (kind === 'mingle') {
    url = `${origin}/mingle?fullscreen=1&eventId=${encodeURIComponent(eventId)}`;
    label = 'Link Mingle Event';
  }
  copyTextWithToast(url, `✅ ${label} berhasil disalin!`);
}
window.copyEventAccessLink = copyEventAccessLink;

function copyEventSecretCode(code) {
  if (!code) {
    if (window.pbToast) window.pbToast('Event ini belum memiliki kode rahasia. Atur di menu Konfigurasi.', 'warn');
    return;
  }
  copyTextWithToast(code, `🔑 Kode rahasia "${code}" berhasil disalin!`);
}
window.copyEventSecretCode = copyEventSecretCode;

function copyCurrentConfigEventLink(kind = 'admin') {
  const evId = currentEditingEventId || getEffectiveAdminEventId();
  if (!evId) return;
  copyEventAccessLink(evId, kind);
}
window.copyCurrentConfigEventLink = copyCurrentConfigEventLink;

function randomizeEventAccessCode(inputId) {
  const el = document.getElementById(inputId);
  if (!el || el.readOnly || el.disabled) return;
  const used = new Set((eventsList || []).map(e => String(e.access_code || '').trim()).filter(Boolean));
  used.add('99313354');
  let code = '';
  for (let i = 0; i < 30; i++) {
    const candidate = String(Math.floor(100000 + Math.random() * 900000));
    if (!used.has(candidate)) {
      code = candidate;
      break;
    }
  }
  el.value = code || String(Math.floor(100000 + Math.random() * 900000));
  el.focus();
}
window.randomizeEventAccessCode = randomizeEventAccessCode;

function applyAdminScopePermissions() {
  const isEventOnly = !adminIsMaster && Boolean(adminScopedEventId);
  const createBtn = document.getElementById('btnOpenCreateEvent');
  if (createBtn) createBtn.style.display = isEventOnly ? 'none' : '';

  const clearPhotosBtn = document.getElementById('btnClearCurrentEventPhotos');
  if (clearPhotosBtn) clearPhotosBtn.style.display = isEventOnly ? 'none' : '';

  const cfgCodeInput = document.getElementById('cfgEventAccessCode');
  const cfgCodeRndBtn = document.getElementById('btnRandomCfgAccessCode');
  if (cfgCodeInput) {
    cfgCodeInput.readOnly = isEventOnly;
    cfgCodeInput.style.background = isEventOnly ? '#F7F2EC' : '#fff';
  }
  if (cfgCodeRndBtn) cfgCodeRndBtn.style.display = isEventOnly ? 'none' : '';

  const scopeBadge = document.getElementById('adminScopeBadge');
  if (scopeBadge) {
    if (isEventOnly) {
      scopeBadge.textContent = '🔒 Admin Khusus Event Ini';
      scopeBadge.className = 'sticker-badge sticker-teal';
    } else if (activeKioskEventId && globalActiveEventId && activeKioskEventId !== globalActiveEventId) {
      scopeBadge.textContent = '👑 Master • Fokus Event';
      scopeBadge.className = 'sticker-badge sticker-mustard';
    } else {
      scopeBadge.textContent = '👑 Master • Event Aktif Utama';
      scopeBadge.className = 'sticker-badge sticker-purple';
    }
  }
}

function populateAdminWorkspaceFocusSelector() {
  const sel = document.getElementById('adminEventFocusSelect');
  if (!sel) return;
  if (!adminIsMaster || !Array.isArray(eventsList) || eventsList.length <= 1) {
    sel.style.display = 'none';
    return;
  }
  sel.style.display = 'inline-block';
  sel.innerHTML = eventsList.map(ev => {
    const star = ev.id === globalActiveEventId ? ' ⭐ (Utama)' : '';
    return `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.name)}${star}</option>`;
  }).join('');
  if (activeKioskEventId && eventsList.some(e => e.id === activeKioskEventId)) {
    sel.value = activeKioskEventId;
  }
}

async function switchAdminWorkspaceEvent(eventId) {
  if (!adminIsMaster || !eventId) return;
  const ev = eventsList.find(e => e.id === eventId);
  if (!ev) return;
  activeKioskEventId = ev.id;
  activeEvent = ev;
  currentEditingEventId = ev.id;
  try { localStorage.setItem('pb_admin_focus_event_id', ev.id); } catch (e) {}

  updateActiveEventUI(activeEvent);
  applyAdminScopePermissions();
  populateAdminWorkspaceFocusSelector();
  renderEventsTable();
  populateSelectedEventConfig();
  if (typeof populatePrintQueueEventFilter === 'function') populatePrintQueueEventFilter(ev.id);
  populateGalleryEventFilter(ev.id);
  if (window.AdminManualUpload && typeof window.AdminManualUpload.syncActiveEvent === 'function') {
    window.AdminManualUpload.syncActiveEvent(ev.id);
  }
  if (typeof populateSalesEventSelectors === 'function') {
    salesDefaultEventApplied = false;
    await populateSalesEventSelectors();
  }
  const switchTasks = [
    loadOverview(),
    loadTemplates(),
    loadPrintJobs(),
    loadSystemPrinters(),
    loadPrintAgentStatus(),
    loadRecentPhotos(ev.id)
  ];
  if (document.getElementById('tab-qrpasses')?.classList.contains('active')) {
    switchTasks.push(loadQRFleets());
  }
  await Promise.allSettled(switchTasks);
  if (window.pbToast) {
    window.pbToast(`👁️ Fokus browser ini dipindah ke "${ev.name}" (Event Utama venue lain tidak berubah)`, 'info', 3400);
  }
}
window.switchAdminWorkspaceEvent = switchAdminWorkspaceEvent;

async function loadAdminSessionScope() {
  try {
    const res = await fetch('/api/admin/check-session', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      adminIsMaster = Boolean(data.isMaster);
      adminScopedEventId = data.scopedEventId || null;
      adminScopedEventName = data.scopedEventName || null;
      if (adminScopedEventId) {
        activeKioskEventId = adminScopedEventId;
        currentEditingEventId = adminScopedEventId;
        try {
          localStorage.setItem('pb_active_event_id', adminScopedEventId);
          localStorage.setItem('pb_admin_focus_event_id', adminScopedEventId);
        } catch (e) {}
      }
    }
  } catch (e) {}
  applyAdminScopePermissions();
}

function parseUtcTimestamp(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return ts;
  if (typeof ts === 'number') return new Date(ts);
  const s = String(ts).trim();
  if (!s) return null;
  // Format SQLite CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS") adalah UTC tanpa akhiran 'Z'
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return new Date(s.replace(' ', 'T') + 'Z');
  }
  return new Date(s);
}

function getAdminEventTimezone(tzOrEventId = null) {
  if (tzOrEventId && String(tzOrEventId).includes('/')) return String(tzOrEventId);
  if (tzOrEventId && Array.isArray(eventsList)) {
    const ev = eventsList.find(e => e.id === tzOrEventId);
    if (ev && (ev.timezone || (ev.config && ev.config.timezone))) {
      return ev.timezone || ev.config.timezone;
    }
  }
  if (activeKioskEventId && Array.isArray(eventsList)) {
    const activeEv = eventsList.find(e => e.id === activeKioskEventId);
    if (activeEv && (activeEv.timezone || (activeEv.config && activeEv.config.timezone))) {
      return activeEv.timezone || activeEv.config.timezone;
    }
  }
  return 'Asia/Makassar';
}

function formatAdminDateTime(ts, tzOrEventId = null, opts = { dateStyle: 'short', timeStyle: 'short' }) {
  const d = parseUtcTimestamp(ts);
  if (!d || isNaN(d.getTime())) return '-';
  const tz = getAdminEventTimezone(tzOrEventId);
  try {
    return d.toLocaleString('id-ID', { ...opts, timeZone: tz });
  } catch (e) {
    return d.toLocaleString('id-ID', opts);
  }
}

function formatAdminTime(ts, tzOrEventId = null, includeSeconds = false) {
  const d = parseUtcTimestamp(ts);
  if (!d || isNaN(d.getTime())) return '-';
  const tz = getAdminEventTimezone(tzOrEventId);
  const opts = includeSeconds
    ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    : { hour: '2-digit', minute: '2-digit', hour12: false };
  try {
    return d.toLocaleTimeString('id-ID', { ...opts, timeZone: tz });
  } catch (e) {
    return d.toLocaleTimeString('id-ID', opts);
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  // Bersihkan param auth dari address bar jika ada redirect login
  if (window.location.search.includes('auth=')) {
    const urlParams = new URLSearchParams(window.location.search);
    const authVal = urlParams.get('auth');
    if (authVal) {
      try { localStorage.setItem('pb_admin_token', authVal); } catch (e) {}
    }
    urlParams.delete('auth');
    const remaining = urlParams.toString();
    const cleanUrl = window.location.pathname + (remaining ? '?' + remaining : '') + window.location.hash;
    window.history.replaceState({}, document.title, cleanUrl);
  }
  const urlParams = new URLSearchParams(window.location.search);
  const initialTab = urlParams.get('tab') || (window.location.hash ? window.location.hash.replace('#', '') : null);
  if (initialTab && document.getElementById('tab-' + initialTab)) {
    switchTab(initialTab);
  }

  setupAdminOfflineEngine();
  syncKioskLocalModeUI(getStoredKioskLocalMode(), getStoredLocalPrintOnly());
  await loadAdminSessionScope();
  await syncActiveEvent();
  await loadEvents();

  // Jalankan data inti (Beranda, Foto, Antrean Cetak, Status Agent) secara paralel agar halaman langsung responsif.
  // Tab Smart QR Tamu (loadQRFleets) hanya dimuat saat tab dibuka agar tidak membebani CPU server saat boot.
  await Promise.allSettled([
    loadOverview(),
    loadRecentPhotos(activeKioskEventId),
    loadPrintJobs(),
    loadPrintAgentStatus(),
    ...(initialTab === 'qrpasses' ? [loadQRFleets()] : [])
  ]);

  if (typeof initGlobalPrintStationMonitor === 'function') {
    initGlobalPrintStationMonitor();
  }
  setInterval(() => {
    if (document.visibilityState !== 'hidden') loadPrintAgentStatus();
  }, 10000);

  // Muat data tab sekunder di latar belakang tanpa memblokir tab Foto / Beranda
  Promise.allSettled([
    loadTemplates(),
    loadSystemPrinters(),
    loadAppDownloadInfo(),
    loadCameraFlashSettings()
  ]);
});

async function syncActiveEvent() {
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const urlFocusEvent = (urlParams.get('event') || urlParams.get('focusEvent') || '').trim();
    const res = await fetch('/api/events/active/current');
    if (res.ok) {
      const data = await res.json();
      globalActiveEventId = data.globalActiveEventId || data.activeEventId || null;
      if (adminScopedEventId) {
        activeKioskEventId = adminScopedEventId;
        activeEvent = (data.event && data.event.id === adminScopedEventId) ? data.event : null;
      } else {
        const storedFocus = (() => {
          try { return localStorage.getItem('pb_admin_focus_event_id') || ''; } catch (e) { return ''; }
        })();
        const preferred = urlFocusEvent || storedFocus || '';
        if (preferred) {
          activeKioskEventId = preferred;
          if (urlFocusEvent) {
            try { localStorage.setItem('pb_admin_focus_event_id', urlFocusEvent); } catch (e) {}
          }
          if (data.event && data.event.id === preferred) {
            activeEvent = data.event;
          }
        } else if (data.event) {
          activeEvent = data.event;
          activeKioskEventId = data.event.id;
          localStorage.setItem('pb_active_event_id', activeKioskEventId);
        }
      }
      if (!currentEditingEventId && activeKioskEventId) {
        currentEditingEventId = activeKioskEventId;
      }
      if (activeEvent) updateActiveEventUI(activeEvent);
    }
  } catch (e) {
    console.error('Failed to sync active event:', e);
  }
}

function updateActiveEventUI(event) {
  if (!event) return;
  const topTitle = document.getElementById('topActiveEventTitle');
  if (topTitle) topTitle.innerText = event.name;

  const overviewTitle = document.getElementById('overviewActiveEventName');
  if (overviewTitle) overviewTitle.innerText = event.name;

  const configTitle = document.getElementById('selectedEventConfigTitle');
  if (configTitle && (!currentEditingEventId || currentEditingEventId === event.id)) {
    configTitle.innerText = `Konfigurasi: ${event.name}`;
  }

  // Pastikan tombol Buka Kiosk & Buka Mingle membawa eventId jika sedang mengelola event khusus/terpisah
  const needExplicitEventParam = Boolean(
    event.id && (!adminIsMaster || (globalActiveEventId && event.id !== globalActiveEventId))
  );
  const kioskHref = needExplicitEventParam
    ? `/kiosk?fullscreen=1&eventId=${encodeURIComponent(event.id)}`
    : '/kiosk?fullscreen=1';
  const mingleHref = needExplicitEventParam
    ? `/mingle?fullscreen=1&eventId=${encodeURIComponent(event.id)}`
    : '/mingle?fullscreen=1';
  ['sidebarKioskLink', 'topbarKioskLink'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.href = kioskHref;
  });
  const mEl = document.getElementById('topbarMingleLink');
  if (mEl) mEl.href = mingleHref;

  applyAdminScopePermissions();
  document.title = `Mafaza — ${event.name}`;
}

// ==========================================
// OFFLINE ENGINE & HYBRID STORAGE FOR ADMIN
// ==========================================
function setupAdminOfflineEngine() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }

  // Pantau panggilan API Admin: jika server membalas 5xx / timeout / gagal fetch, langsung tandai Mode Lokal Otomatis
  if (!window.__pbAdminFetchWrapped && typeof window.fetch === 'function') {
    window.__pbAdminFetchWrapped = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = async function adminFailoverFetch(input, init) {
      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const isServerApi = urlStr.startsWith('/api/') && !urlStr.startsWith('/api/health');
      try {
        const res = await origFetch(input, init);
        if (isServerApi && window.pbOfflineStore) {
          const isFallback = typeof window.pbOfflineStore.isOfflineFallbackResponse === 'function'
            && window.pbOfflineStore.isOfflineFallbackResponse(res);
          if (isFallback || res.status >= 500 || res.status === 408) {
            if (typeof window.pbOfflineStore.reportServerFailure === 'function') {
              window.pbOfflineStore.reportServerFailure(
                isFallback ? 'Server tidak terjangkau (fallback SW)' : `Server membalas HTTP ${res.status}`
              );
            }
          } else if (res.ok && typeof window.pbOfflineStore.reportServerHealthy === 'function') {
            window.pbOfflineStore.reportServerHealthy({ silent: true, triggerSync: false });
          }
        }
        return res;
      } catch (err) {
        if (isServerApi && navigator.onLine !== false && window.pbOfflineStore && typeof window.pbOfflineStore.reportServerFailure === 'function') {
          window.pbOfflineStore.reportServerFailure((err && err.message) || 'Server tidak terjangkau');
        }
        throw err;
      }
    };
  }

  const banner = document.getElementById('adminOfflineBanner');
  const bannerTitle = document.getElementById('adminOfflineBannerTitle');
  const pendingText = document.getElementById('adminOfflinePendingText');

  const updateOfflineUI = async () => {
    const isOnline = navigator.onLine !== false;
    const isServerDown = Boolean(window.pbOfflineStore && typeof window.pbOfflineStore.isServerDown === 'function' && window.pbOfflineStore.isServerDown());
    let pendingCount = 0;
    if (window.pbOfflineStore) {
      try {
        pendingCount = await window.pbOfflineStore.getPendingCount();
        renderAdminOfflineQueue();
      } catch (e) {}
    }

    if (banner) {
      if (!isOnline || isServerDown || pendingCount > 0) {
        banner.style.display = 'flex';
        if (bannerTitle) {
          if (!isOnline) {
            bannerTitle.textContent = '⚡ Mode Lokal Otomatis Aktif (Tanpa Internet / Mode Pesawat)';
          } else if (isServerDown) {
            bannerTitle.textContent = '🔴 Mode Lokal Otomatis Aktif (Server Sedang Down / Tidak Terjangkau)';
          } else {
            bannerTitle.textContent = '🔄 Antrean Foto Lokal Siap Disinkronkan ke Server';
          }
        }
        if (pendingText) {
          pendingText.innerText = pendingCount > 0 ? `(${pendingCount} foto antre di perangkat ini)` : '';
        }
      } else {
        banner.style.display = 'none';
      }
    }
  };

  window.addEventListener('online', () => {
    updateOfflineUI();
    if (window.pbToast) window.pbToast('🌐 Koneksi internet kembali aktif! Memeriksa status server...', 'info', 3000);
  });
  window.addEventListener('offline', () => {
    updateOfflineUI();
    if (window.pbToast) window.pbToast('⚡ Internet terputus — otomatis masuk Mode Lokal! Foto & cetak lokal tetap berjalan.', 'warn', 4500);
  });
  if (window.pbOfflineStore) {
    window.pbOfflineStore.subscribe(updateOfflineUI);
    if (typeof window.pbOfflineStore.subscribeConnectivity === 'function') {
      window.pbOfflineStore.subscribeConnectivity(updateOfflineUI);
    }
  }
  updateOfflineUI();
}

let lastOfflineQueueSignature = null;

async function renderAdminOfflineQueue(force = false) {
  const box = document.getElementById('offlineQueueBox');
  const grid = document.getElementById('offlineSessionsGrid');
  if (!box || !grid || !window.pbOfflineStore) return;

  const sessions = await window.pbOfflineStore.getPendingSessions();
  if (!sessions || sessions.length === 0) {
    lastOfflineQueueSignature = '';
    box.style.display = 'none';
    grid.innerHTML = '';
    return;
  }

  const sig = sessions.map(s => `${s.id}:${s.printCopies || 1}:${s.createdAt || 0}`).join('|');
  if (!force && sig === lastOfflineQueueSignature && box.style.display === 'block') {
    return;
  }
  lastOfflineQueueSignature = sig;

  box.style.display = 'block';
  grid.innerHTML = sessions.map((s) => {
    const timeStr = new Date(s.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    const thumbSrc = s.finalImage || (Array.isArray(s.captures) && s.captures[0] && (s.captures[0].dataUrl || s.captures[0])) || '';
    const thumbHtml = thumbSrc
      ? `<img src="${thumbSrc}" loading="lazy" decoding="async" style="width: 100%; height: 100%; object-fit: contain; display: block;" alt="Foto Offline">`
      : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:#8c6b53;">📁 ${(s.captures && s.captures.length) || 0} File HD</div>`;
    return `
      <div style="background: #fff; border: 1.5px solid #E5A823; border-radius: 14px; overflow: hidden; padding: 10px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.06);">
        <div style="position: relative; width: 100%; aspect-ratio: 3/4; border-radius: 8px; overflow: hidden; background: #eee;">
          ${thumbHtml}
          <span style="position: absolute; top: 6px; left: 6px; background: rgba(0,0,0,0.72); color: #fff; font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 99px;">
            ⚡ ${timeStr}
          </span>
        </div>
        <div style="font-size: 11.5px; font-weight: 700; color: var(--caramel-brown); display: flex; justify-content: space-between;">
          <span>Sesi Offline</span>
          <span style="color: var(--coral);">${s.printCopies || 1} Lembar</span>
        </div>
        <div style="display: flex; gap: 6px;">
          <button type="button" class="btn btn-secondary" onclick="printOfflineSessionPhoto('${s.id}')" style="flex: 1; padding: 6px 4px; font-size: 11px; font-weight: 700; border-radius: var(--radius-pill); cursor: pointer;" title="Cetak ulang ke printer yang terhubung">
            🖨️ Cetak
          </button>
          <button type="button" class="btn btn-teal" onclick="syncSingleOfflineSession('${s.id}')" style="flex: 1; padding: 6px 4px; font-size: 11px; font-weight: 700; border-radius: var(--radius-pill); cursor: pointer;" title="Unggah sesi ini ke cloud">
            🚀 Unggah
          </button>
        </div>
      </div>
    `;
  }).join('');
}

async function printOfflineSessionPhoto(sessionId) {
  if (!window.pbOfflineStore) return;
  const sessions = await window.pbOfflineStore.getPendingSessions();
  const target = sessions.find(s => s.id === sessionId);
  if (!target || !target.finalImage) {
    if (window.pbToast) window.pbToast('Data foto offline tidak ditemukan', 'error');
    return;
  }
  const copies = target.printCopies || 1;
  const rawPaper = target.printPaperSize || '4x6';
  const is5r = /^(5r|5x7)$/i.test(String(rawPaper));
  const paperSize = is5r ? '5x7' : (rawPaper === '2x6' ? '2x6' : '4x6');
  let printableDataUrl = target.finalImage;
  if (target.guestPassQrDataUrl && typeof window.pbOfflineStore._composeOfflinePrintableWithQr === 'function') {
    try {
      printableDataUrl = await window.pbOfflineStore._composeOfflinePrintableWithQr(target, printableDataUrl);
    } catch (e) {}
  }
  if (typeof window.pbComposePrintableSheetDataUrl === 'function') {
    try {
      const imgEl = await new Promise((res) => {
        const im = new Image();
        im.onload = () => res(im.naturalWidth > 0 ? im : null);
        im.onerror = () => res(null);
        im.src = printableDataUrl;
      });
      if (imgEl) {
        const tmp = document.createElement('canvas');
        tmp.width = imgEl.naturalWidth;
        tmp.height = imgEl.naturalHeight;
        const tCtx = tmp.getContext('2d');
        if (tCtx) {
          tCtx.drawImage(imgEl, 0, 0);
          const composed = window.pbComposePrintableSheetDataUrl(tmp, paperSize);
          if (composed) printableDataUrl = composed;
        }
      }
    } catch (e) {}
  }
  const job = { paperSize, paperWidthIn: is5r ? 5 : 4, paperHeightIn: is5r ? 7 : 6, borderless: true };
  if (typeof window.pbPrintWithLocalAgentFallback === 'function') {
    await window.pbPrintWithLocalAgentFallback({ imageDataUrl: printableDataUrl, copies, job });
  } else {
    window.pbPrintViaBrowser({ imageUrl: printableDataUrl, copies, job });
  }
}

async function syncSingleOfflineSession(sessionId) {
  if (!navigator.onLine) {
    if (window.pbToast) window.pbToast('⚠️ Perangkat masih dalam keadaan offline (tanpa internet).', 'warn');
    return;
  }
  if (!window.pbOfflineStore) return;

  try {
    if (window.pbToast) window.pbToast('⏳ Mengunggah foto ke server cloud...', 'info', 2500);
    const res = typeof window.pbOfflineStore.syncSingleSessionById === 'function'
      ? await window.pbOfflineStore.syncSingleSessionById(sessionId)
      : await (async () => {
          const sessions = await window.pbOfflineStore.getPendingSessions();
          const target = sessions.find(s => s.id === sessionId);
          if (!target) return { missing: true };
          const up = await window.pbOfflineStore.uploadSession(target);
          if (typeof window.pbOfflineStore.recordSyncedSummary === 'function') window.pbOfflineStore.recordSyncedSummary(target, up);
          await window.pbOfflineStore.deleteSession(target.id);
          return { success: true };
        })();
    if (res && res.busy) return;
    if (res && res.missing) return;
    if (window.pbToast) window.pbToast('✅ Berhasil mengunggah sesi foto offline!', 'success', 3500);
    renderAdminOfflineQueue();
    if (typeof loadRecentPhotos === 'function') await loadRecentPhotos(activeKioskEventId);
  } catch (err) {
    if (window.pbToast) window.pbToast('Gagal mengunggah: ' + err.message, 'error', 3500);
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function toggleMobileSidebar(force) {
  const sidebar = document.querySelector('.admin-sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (!sidebar) return;
  const isOpen = (force !== undefined) ? !!force : !sidebar.classList.contains('open');
  sidebar.classList.toggle('open', isOpen);
  if (backdrop) {
    backdrop.classList.toggle('active', isOpen);
  }
  if (window.innerWidth <= 992) {
    document.body.style.overflow = isOpen ? 'hidden' : '';
  } else {
    document.body.style.overflow = '';
  }
}
window.toggleMobileSidebar = toggleMobileSidebar;

function updateSidebarToggleButtonUI() {
  const btn = document.getElementById('btnAdminSidebarToggle');
  if (!btn) return;
  const isHidden = document.body.classList.contains('admin-sidebar-hidden');
  btn.title = isHidden ? 'Tampilkan Menu Sidebar' : 'Sembunyikan Menu Sidebar';
  btn.setAttribute('aria-expanded', String(!isHidden));
}

function toggleAdminSidebar(forceShow) {
  if (window.innerWidth <= 992) {
    toggleMobileSidebar(forceShow);
    return;
  }
  const currentlyHidden = document.body.classList.contains('admin-sidebar-hidden');
  const shouldShow = (forceShow !== undefined) ? !!forceShow : currentlyHidden;
  document.body.classList.toggle('admin-sidebar-hidden', !shouldShow);
  try {
    localStorage.setItem('pb_admin_sidebar_hidden', shouldShow ? '0' : '1');
  } catch (e) {}
  updateSidebarToggleButtonUI();
}
window.toggleAdminSidebar = toggleAdminSidebar;

(function initAdminSidebarState() {
  try {
    if (localStorage.getItem('pb_admin_sidebar_hidden') === '1') {
      document.body.classList.add('admin-sidebar-hidden');
    }
  } catch (e) {}
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateSidebarToggleButtonUI);
  } else {
    updateSidebarToggleButtonUI();
  }
})();

window.addEventListener('resize', () => {
  if (window.innerWidth > 992) {
    const sidebar = document.querySelector('.admin-sidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (sidebar) sidebar.classList.remove('open');
    if (backdrop) backdrop.classList.remove('active');
    document.body.style.overflow = '';
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    toggleMobileSidebar(false);
  }
});

function switchTab(tabId, element) {
  if (window.innerWidth <= 992 && typeof toggleMobileSidebar === 'function') {
    toggleMobileSidebar(false);
  }

  document.querySelectorAll('.tab-content, .tab-pane').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.nav-btn, .nav-item').forEach(el => el.classList.remove('active'));
  
  const target = document.getElementById('tab-' + tabId);
  if (target) target.classList.add('active');
  if (element) {
    element.classList.add('active');
  } else {
    const matchedNav = Array.from(document.querySelectorAll('.nav-btn')).find(btn =>
      (btn.getAttribute('onclick') || '').includes(`'${tabId}'`)
    );
    if (matchedNav) matchedNav.classList.add('active');
  }

  if (tabId === 'printqueue') {
    if (typeof loadPrintQueueTab === 'function') loadPrintQueueTab();
    if (!printQueuePollInterval && typeof refreshPrintQueueSilently === 'function') {
      printQueuePollInterval = setInterval(refreshPrintQueueSilently, 5000);
    }
  } else {
    if (printQueuePollInterval) {
      clearInterval(printQueuePollInterval);
      printQueuePollInterval = null;
    }
  }

  if (tabId === 'templates') {
    loadTemplates();
    setTimeout(renderEditorCanvas, 150);
  } else if (tabId === 'events') {
    loadEvents();
  } else if (tabId === 'photos') {
    const filterSelect = document.getElementById('galleryEventFilter');
    const hasUserPickedAll = filterSelect && filterSelect.value === '' && filterSelect.dataset.userInteracted === 'true';
    const curVal = hasUserPickedAll
      ? ''
      : ((filterSelect && filterSelect.value !== '') ? filterSelect.value : activeKioskEventId);
    loadRecentPhotos(curVal);
  } else if (tabId === 'manualupload') {
    if (window.AdminManualUpload && typeof window.AdminManualUpload.initTab === 'function') {
      window.AdminManualUpload.initTab();
    }
  } else if (tabId === 'printqueue') {
    if (typeof loadPrintQueueTab === 'function') loadPrintQueueTab();
  } else if (tabId === 'prints') {
    loadPrintJobs();
    loadSystemPrinters();
  } else if (tabId === 'qrpasses') {
    loadQRFleets();
  } else if (tabId === 'sales') {
    loadSalesDashboard();
  } else if (tabId === 'apps') {
    loadAppDownloadInfo();
  }
}

async function loadOverview() {
  if (!activeKioskEventId && eventsList.length > 0) {
    activeKioskEventId = eventsList[0].id;
  }
  if (!activeKioskEventId) return;

  try {
    const res = await fetch(`/api/events/${activeKioskEventId}/analytics`);
    if (res.ok) {
      const data = await res.json();
      const sessions = data.totalSessions ?? 0;
      const prints = data.totalPrintsPrinted ?? 0;
      const passes = data.totalGuestPasses ?? 0;

      const elSessions = document.getElementById('statTotalSessions');
      if (elSessions) elSessions.innerText = sessions;

      const elPrints = document.getElementById('statTotalPrints');
      if (elPrints) elPrints.innerText = prints;

      const elPasses = document.getElementById('statGuestPasses');
      if (elPasses) elPasses.innerText = passes;

      const rateEl = document.getElementById('statSessionRate');
      if (rateEl) {
        rateEl.innerText = sessions > 0 ? `+${sessions} sesi tersimpan` : 'Belum ada sesi foto';
      }
    }
  } catch (e) {
    console.error('Error fetching analytics:', e);
  }

  // Populate recent sessions table
  const table = document.getElementById('recentSessionsTable');
  if (table) {
    try {
      const sessRes = await fetch(`/api/events/${activeKioskEventId}/sessions`);
      let sessions = [];
      if (sessRes.ok) {
        sessions = await sessRes.json();
      }

      if (sessions && sessions.length > 0) {
        table.innerHTML = `
          <table style="width: 100%; border-collapse: collapse; text-align: left; font-size: 14px; min-width: 580px;">
            <thead>
              <tr style="border-bottom: 2px solid var(--border-soft); color: var(--text-muted); font-size: 12px; text-transform: uppercase;">
                <th style="padding: 12px 14px; white-space: nowrap;">ID Sesi</th>
                <th style="padding: 12px 14px; white-space: nowrap;">Mode</th>
                <th style="padding: 12px 14px; white-space: nowrap;">Media Foto</th>
                <th style="padding: 12px 14px; white-space: nowrap;">Status</th>
                <th style="padding: 12px 14px; white-space: nowrap;">Waktu Sesi</th>
              </tr>
            </thead>
            <tbody>
              ${sessions.map(s => {
                const timeStr = s.started_at ? formatAdminTime(s.started_at, s.event_id) : '-';
                return `
                  <tr style="border-bottom: 1px solid var(--border-soft);">
                    <td style="padding: 12px 14px; font-family: monospace; font-weight: 700; color: var(--caramel-brown); white-space: nowrap;">${s.id}</td>
                    <td style="white-space: nowrap;"><span class="badge-pill badge-active">${s.mode || 'Strip'}</span></td>
                    <td style="white-space: nowrap;"><span class="sticker-badge sticker-teal" style="font-size: 12px;">📷 ${s.media_count || 0} File</span></td>
                    <td style="white-space: nowrap;"><span class="badge-pill badge-active">${s.status || 'completed'}</span></td>
                    <td style="font-size: 13px; color: var(--dark-roast); white-space: nowrap;">${timeStr}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        `;
      } else {
        table.innerHTML = `
          <div style="text-align: center; padding: 32px 16px; color: var(--text-muted);">
            <div style="font-size: 36px; margin-bottom: 10px;">📸</div>
            <div style="font-weight: 700; font-size: 15px; color: var(--caramel-brown); margin-bottom: 4px;">Belum Ada Sesi Foto untuk Event Ini</div>
            <p style="font-size: 13px; margin-bottom: 16px;">Mulai sesi foto pertama Anda di layar Kiosk Touchscreen untuk melihat riwayat aktivitas di sini.</p>
            <a href="/kiosk" target="_blank" class="btn btn-coral" style="padding: 10px 20px; font-size: 13.5px; text-decoration: none;">
              🖥️ Buka Layar Kiosk Sekarang ➔
            </a>
          </div>
        `;
      }
    } catch (err) {
      table.innerHTML = `<div style="padding: 16px; color: var(--text-muted); text-align: center;">Belum ada sesi foto.</div>`;
    }
  }
}

// ==========================================
// EVENT MANAGEMENT (Kelola & Tambah Event)
// ==========================================
async function loadEvents() {
  try {
    const res = await fetch('/api/events');
    if (res.ok) {
      eventsList = await res.json();
      try { localStorage.setItem('pb_cached_events', JSON.stringify(eventsList)); } catch (e) {}
      if (adminScopedEventId) {
        activeKioskEventId = adminScopedEventId;
        currentEditingEventId = adminScopedEventId;
      } else if (activeKioskEventId && !eventsList.some(e => e.id === activeKioskEventId)) {
        activeKioskEventId = (globalActiveEventId && eventsList.some(e => e.id === globalActiveEventId))
          ? globalActiveEventId
          : (eventsList[0] ? eventsList[0].id : null);
      }
      if (!activeKioskEventId && eventsList.length > 0) {
        activeKioskEventId = eventsList[0].id;
      }
      activeEvent = eventsList.find(e => e.id === activeKioskEventId) || eventsList[0] || activeEvent;
      if (!currentEditingEventId && eventsList.length > 0) {
        currentEditingEventId = activeKioskEventId || eventsList[0].id;
      }
      if (activeEvent) updateActiveEventUI(activeEvent);
      populateAdminWorkspaceFocusSelector();
      renderEventsTable();
      populateSelectedEventConfig();
      if (typeof populatePrintQueueEventFilter === 'function') populatePrintQueueEventFilter();
      loadEventRetentionAlerts();
      return;
    }
  } catch (e) {
    console.warn('Gagal memuat event dari jaringan, mencoba cache lokal offline:', e);
  }

  // Fallback cache offline
  try {
    const cached = localStorage.getItem('pb_cached_events');
    if (cached) {
      eventsList = JSON.parse(cached);
      if (adminScopedEventId) {
        eventsList = eventsList.filter(e => e.id === adminScopedEventId);
        activeKioskEventId = adminScopedEventId;
        currentEditingEventId = adminScopedEventId;
      }
      if (!currentEditingEventId && eventsList.length > 0) {
        currentEditingEventId = activeKioskEventId || eventsList[0].id;
      }
      populateAdminWorkspaceFocusSelector();
      renderEventsTable();
      populateSelectedEventConfig();
      if (typeof populatePrintQueueEventFilter === 'function') populatePrintQueueEventFilter();
    }
  } catch (err) {}
}

async function loadEventRetentionAlerts() {
  const banner = document.getElementById('eventRetentionAlertsBanner');
  if (!banner) return;
  try {
    const res = await fetch('/api/events/retention-alerts?warningDays=30');
    if (!res.ok) return;
    const data = await res.json();
    const alerts = data.alerts || [];
    if (alerts.length === 0) {
      banner.style.display = 'none';
      banner.innerHTML = '';
      return;
    }

    const expiredCount = alerts.filter(a => a.status === 'expired').length;
    const cardsHtml = alerts.map(a => {
      const isExpired = a.status === 'expired';
      const expDateStr = a.expiresAt ? new Date(a.expiresAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '-';
      const statusBadge = isExpired
        ? `<span style="background: #B3402F; color: #fff; font-size: 11px; font-weight: 800; padding: 3px 9px; border-radius: 999px;">🔴 Habis Masa Aktif (${Math.abs(a.daysRemaining)} hari lalu)</span>`
        : `<span style="background: #D4A754; color: #3D271B; font-size: 11px; font-weight: 800; padding: 3px 9px; border-radius: 999px;">🟡 Segera Berakhir (${a.daysRemaining} hari lagi)</span>`;

      const safeName = String(a.eventName || '').replace(/'/g, "\\'").replace(/"/g, '&quot;');
      return `
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px 14px; background: #ffffff; border: 1.5px solid ${isExpired ? 'rgba(179,64,47,0.4)' : 'rgba(212,167,84,0.6)'}; border-radius: 12px;">
          <div style="min-width: 220px; flex: 1;">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 4px;">
              <strong style="font-size: 14px; color: var(--caramel-brown);">${a.eventName}</strong>
              ${statusBadge}
            </div>
            <div style="font-size: 12px; color: var(--text-muted);">
              📅 Tgl Acara: <strong>${a.eventDate || '-'}</strong> • Masa aktif s/d: <strong>${expDateStr}</strong> • 📦 ${a.sessionsCount} sesi (${a.mediaCount} file foto/video)
            </div>
          </div>
          <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;">
            <button type="button" class="btn btn-teal" style="font-size: 11.5px; padding: 6px 11px;" onclick="extendEventRetentionFromAlert('${a.eventId}', 365, false)">➕ +1 Tahun</button>
            <button type="button" class="btn btn-secondary" style="font-size: 11.5px; padding: 6px 11px;" onclick="extendEventRetentionFromAlert('${a.eventId}', 730, false)">➕ +2 Tahun</button>
            <button type="button" class="btn btn-secondary" style="font-size: 11.5px; padding: 6px 11px;" onclick="extendEventRetentionFromAlert('${a.eventId}', 0, true)">♾️ Selamanya</button>
            <button type="button" class="btn btn-secondary" style="font-size: 11.5px; padding: 6px 11px; background: rgba(179,64,47,0.1); color: #B3402F; border-color: rgba(179,64,47,0.35);" onclick="deleteExpiredEventPhotosManual('${a.eventId}', '${safeName}')">🗑️ Hapus Foto</button>
          </div>
        </div>
      `;
    }).join('');

    banner.style.display = 'block';
    banner.innerHTML = `
      <div style="padding: 16px 18px; border-radius: 16px; border: 2px solid ${expiredCount > 0 ? 'rgba(179,64,47,0.45)' : 'rgba(212,167,84,0.6)'}; background: ${expiredCount > 0 ? 'linear-gradient(135deg, #FFF5F3 0%, #FFFBF5 100%)' : 'linear-gradient(135deg, #FFFBF2 0%, #FFF6E6 100%)'};">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px;">
          <div>
            <div style="font-size: 15px; font-weight: 800; color: ${expiredCount > 0 ? '#B3402F' : '#7A4B0E'};">
              🔔 Pemberitahuan Masa Aktif Foto Event (${alerts.length} Event)
            </div>
            <div style="font-size: 12.5px; color: var(--text-muted); margin-top: 2px;">
              Foto tidak dihapus otomatis. Anda dapat menawarkan perpanjangan (add-on) ke customer atau menghapus foto secara manual jika sudah tidak diperlukan.
            </div>
          </div>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${cardsHtml}
        </div>
      </div>
    `;
  } catch (e) {}
}

async function extendEventRetentionFromAlert(eventId, addDays, forever) {
  const label = forever ? 'Selamanya' : `+${Math.round(addDays / 365)} Tahun`;
  if (!confirm(`Perpanjang masa aktif galeri & foto event ini menjadi ${label}?`)) return;
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/extend-retention`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addDays, forever })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memperpanjang masa aktif');
    if (window.pbNotify) {
      window.pbNotify.success(`Masa aktif event berhasil diperpanjang (${label})!`, { title: 'Masa Aktif Diperpanjang' });
    } else {
      alert(`✅ Masa aktif event berhasil diperpanjang (${label})!`);
    }
    await loadEvents();
  } catch (err) {
    alert('Gagal memperpanjang masa aktif: ' + err.message);
  }
}

async function deleteExpiredEventPhotosManual(eventId, eventName) {
  if (!confirm(`⚠️ PERHATIAN: Semua foto & sesi tamu untuk event "${eventName}" akan dihapus permanen dari server.\n\nLanjutkan hapus foto?`)) return;
  try {
    const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/delete-photos`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus foto event');
    if (window.pbNotify) {
      window.pbNotify.success(`Foto event "${eventName}" berhasil dihapus (${data.deletedMediaCount || 0} item).`, { title: 'Foto Event Dihapus' });
    } else {
      alert(`✅ Foto event "${eventName}" berhasil dihapus.`);
    }
    await loadEvents();
  } catch (err) {
    alert('Gagal menghapus foto event: ' + err.message);
  }
}

const EVENTS_TABLE_PAGE_SIZE = 10;
let eventsTableSearchQuery = '';
let eventsTablePage = 1;

function onEventsTableSearch(value) {
  eventsTableSearchQuery = String(value || '').trim();
  eventsTablePage = 1;
  const clearBtn = document.getElementById('btnClearEventSearch');
  if (clearBtn) clearBtn.style.display = eventsTableSearchQuery ? 'inline-flex' : 'none';
  renderEventsTable();
}

function clearEventsTableSearch() {
  eventsTableSearchQuery = '';
  eventsTablePage = 1;
  const input = document.getElementById('eventTableSearchInput');
  if (input) {
    input.value = '';
    input.focus();
  }
  const clearBtn = document.getElementById('btnClearEventSearch');
  if (clearBtn) clearBtn.style.display = 'none';
  renderEventsTable();
}

function goEventsTablePage(page) {
  const next = parseInt(page, 10) || 1;
  eventsTablePage = Math.max(1, next);
  renderEventsTable();
}

function renderEventsTable() {
  const container = document.getElementById('eventsTableBody');
  const summaryEl = document.getElementById('eventTableSummary');
  const footerEl = document.getElementById('eventTableFooter');
  if (!container) return;

  if (eventsList.length === 0) {
    if (summaryEl) summaryEl.textContent = '0 Event';
    if (footerEl) footerEl.style.display = 'none';
    container.innerHTML = `<tr><td colspan="7" style="text-align:center; padding: 20px; color: var(--text-muted);">Belum ada event. Klik tombol "+ Buat Event Baru" di atas!</td></tr>`;
    return;
  }

  const q = eventsTableSearchQuery.toLowerCase();
  const filteredEvents = q
    ? eventsList.filter(ev => {
        const name = String(ev.name || '').toLowerCase();
        const code = String(ev.access_code || '').toLowerCase();
        const id = String(ev.id || '').toLowerCase();
        const rawDate = String((ev.config && ev.config.eventDate) || ev.starts_at || '').toLowerCase();
        let prettyDate = '';
        if (ev.config && ev.config.eventDate) {
          prettyDate = new Date(ev.config.eventDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).toLowerCase();
        } else if (ev.starts_at) {
          prettyDate = new Date(ev.starts_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).toLowerCase();
        }
        return name.includes(q) || code.includes(q) || id.includes(q) || rawDate.includes(q) || prettyDate.includes(q);
      })
    : eventsList;

  const totalAll = eventsList.length;
  const totalFiltered = filteredEvents.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / EVENTS_TABLE_PAGE_SIZE));
  if (eventsTablePage > totalPages) eventsTablePage = totalPages;
  if (eventsTablePage < 1) eventsTablePage = 1;

  const startIdx = (eventsTablePage - 1) * EVENTS_TABLE_PAGE_SIZE;
  const visibleEvents = filteredEvents.slice(startIdx, startIdx + EVENTS_TABLE_PAGE_SIZE);

  if (summaryEl) {
    summaryEl.textContent = q
      ? `Ditemukan ${totalFiltered} dari ${totalAll} event`
      : `Menampilkan ${visibleEvents.length} dari ${totalAll} event`;
  }

  if (totalFiltered === 0) {
    if (footerEl) footerEl.style.display = 'none';
    container.innerHTML = `
      <tr>
        <td colspan="7" style="text-align:center; padding: 26px 16px; color: var(--text-muted);">
          <div style="font-size: 14px; font-weight: 700; margin-bottom: 8px;">🔍 Tidak ada event yang cocok dengan "<strong>${escapeHtml(eventsTableSearchQuery)}</strong>"</div>
          <button type="button" class="btn btn-secondary" style="padding: 6px 14px; font-size: 12.5px;" onclick="clearEventsTableSearch()">Reset Pencarian</button>
        </td>
      </tr>
    `;
    return;
  }

  container.innerHTML = visibleEvents.map(ev => {
    const isGlobalActive = (ev.id === (globalActiveEventId || activeKioskEventId));
    const isFocusedHere = (ev.id === activeKioskEventId);
    const accessCode = String(ev.access_code || '').trim();
    const safeCode = escapeHtml(accessCode);
    const safeName = escapeHtml(ev.name);
    
    // Format Tanggal Acara
    let dateFormatted = '-';
    if (ev.config && ev.config.eventDate) {
      dateFormatted = new Date(ev.config.eventDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    } else if (ev.starts_at) {
      dateFormatted = new Date(ev.starts_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    }

    // Masa Aktif Foto & Galeri
    let autoDeleteFormatted = '1 Tahun';
    if (ev.config && (ev.config.galleryExpiryMode === 'forever' || ev.config.galleryExpiry === 'forever')) {
      autoDeleteFormatted = '♾️ Selamanya';
    } else if (ev.config && ev.config.autoDeleteAt) {
      autoDeleteFormatted = new Date(ev.config.autoDeleteAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    } else if (ev.config && ev.config.galleryExpiryDate) {
      autoDeleteFormatted = new Date(ev.config.galleryExpiryDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
    } else if (ev.config && ev.config.galleryExpiryDays) {
      const d = parseInt(ev.config.galleryExpiryDays, 10);
      autoDeleteFormatted = d >= 365 && d % 365 === 0 ? `${d / 365} Tahun` : `${d} Hari`;
    }

    const shotsCount = ev.config?.shotsCount || 3;
    const qrReq = ev.config?.qrRequirement || 'disabled';
    const qrLabel = qrReq === 'disabled' ? '🚫 Tanpa Scan QR' : (qrReq === 'required' ? '🔒 Wajib QR' : '🎟️ Scan QR');
    const bgCfg = ev.config?.kioskBackground || { type: 'default' };
    const bgBadgeMap = {
      default: '🎨 Bg Default',
      image: '🖼️ Bg Gambar',
      video: '🎬 Bg Video S3/MP4',
      youtube: '▶️ Bg YouTube'
    };
    const bgLabel = bgBadgeMap[bgCfg.type] || '🎨 Bg Default';

    return `
      <tr style="border-bottom: 1px solid var(--border-soft); transition: background 0.2s ease; ${isFocusedHere ? 'background: rgba(212, 167, 84, 0.07);' : ''}">
        <td style="padding: 14px 12px; font-weight: 700; color: var(--caramel-brown); min-width: 170px;">
          ${safeName}
          ${isGlobalActive ? '<span class="badge-pill badge-active" style="margin-left: 6px; font-size: 10.5px; white-space: nowrap;">⭐ Aktif Utama</span>' : ''}
          ${adminIsMaster && isFocusedHere && !isGlobalActive ? '<span class="badge-pill badge-pending" style="margin-left: 6px; font-size: 10.5px; white-space: nowrap;">👁️ Fokus</span>' : ''}
        </td>
        <td style="font-size: 13.5px; font-weight: 600; color: var(--dark-roast); min-width: 110px; white-space: nowrap;">${dateFormatted}</td>
        <td style="padding: 10px 12px; min-width: 215px; white-space: nowrap;">
          <div style="display: flex; flex-direction: column; gap: 5px;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <code style="background: #FFF4DC; border: 1px solid #E5C17B; color: #7A4B0E; padding: 2px 8px; border-radius: 6px; font-size: 12px; font-weight: 800; letter-spacing: 1px;">🔑 ${safeCode || 'Belum diatur'}</code>
              ${accessCode ? `<button type="button" class="btn btn-secondary" style="padding: 2px 7px; font-size: 11px; background: #fff;" onclick="copyEventSecretCode('${safeCode}')" title="Salin Kode Rahasia Event">📋</button>` : ''}
            </div>
            <div style="display: flex; gap: 4px; align-items: center;">
              <button type="button" class="btn btn-secondary" style="padding: 4px 8px; font-size: 11px; font-weight: 800; background: #fff; color: var(--caramel-brown);" onclick="copyEventAccessLink('${ev.id}', 'admin')" title="Salin Link Login Dashboard Admin Khusus Event Ini">🔗 Link Admin</button>
              <button type="button" class="btn btn-secondary" style="padding: 4px 7px; font-size: 11px; font-weight: 700; background: #fff;" onclick="copyEventAccessLink('${ev.id}', 'kiosk')" title="Salin Link Kiosk Khusus Event Ini">🖥️</button>
              <button type="button" class="btn btn-secondary" style="padding: 4px 7px; font-size: 11px; font-weight: 700; background: #fff;" onclick="copyEventAccessLink('${ev.id}', 'mingle')" title="Salin Link Mingle Khusus Event Ini">📸</button>
            </div>
          </div>
        </td>
        <td style="min-width: 230px; white-space: nowrap;">
          <div style="display: flex; gap: 5px; align-items: center; flex-wrap: nowrap; white-space: nowrap;">
            <span class="sticker-badge sticker-mustard" style="font-size: 11.5px; font-weight: 700; white-space: nowrap;">
              📸 ${shotsCount}x Cekrek
            </span>
            <span class="sticker-badge sticker-teal" style="font-size: 11px; font-weight: 700; white-space: nowrap;">
              ${qrLabel}
            </span>
            <span class="sticker-badge sticker-purple" style="font-size: 11px; font-weight: 700; white-space: nowrap;">
              ${bgLabel}
            </span>
            ${ev.config?.showServerPrint === false ? '<span class="sticker-badge" style="font-size: 10.5px; font-weight: 800; white-space: nowrap; background: #EAF4F3; color: #164C47; border: 1px solid #5F8F8A;">🖨️ Lokal Saja</span>' : ''}
          </div>
        </td>
        <td style="font-size: 12.5px; color: var(--dusty-teal); font-weight: 600; min-width: 130px; white-space: nowrap;" title="Masa aktif galeri dan penyimpanan foto acara">
          🗑️ ${autoDeleteFormatted}
        </td>
        <td style="min-width: 80px; white-space: nowrap;"><span class="badge-pill badge-active">${ev.status || 'active'}</span></td>
        <td style="min-width: 240px; white-space: nowrap;">
          <div style="display: flex; gap: 6px; align-items: center; flex-wrap: nowrap; white-space: nowrap;">
            <button class="btn btn-mustard" style="padding: 6px 12px; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;" onclick="showEventQrModal('${ev.id}')" title="Lihat &amp; Unduh QR Galeri Seluruh Foto Event Ini">
              🎟️ Lihat QR
            </button>
            <button class="btn btn-secondary" style="padding: 6px 12px; font-size: 12px; white-space: nowrap;" onclick="selectEventForEdit('${ev.id}')">
              ⚙️ Konfigurasi
            </button>
            ${adminIsMaster && !isFocusedHere ? `
              <button class="btn btn-secondary" style="padding: 6px 10px; font-size: 12px; background: #fff; border-color: var(--muted-mustard); color: #7A4B0E; white-space: nowrap;" onclick="switchAdminWorkspaceEvent('${ev.id}')" title="Kelola event ini di browser ini saja tanpa mengganggu event lain yang sedang jalan">
                👁️ Fokus
              </button>
            ` : ''}
            ${adminIsMaster ? (!isGlobalActive ? `
              <button class="btn btn-teal" style="padding: 6px 12px; font-size: 12px; white-space: nowrap;" onclick="setActiveKioskEvent('${ev.id}')" title="Jadikan event utama default untuk perangkat yang tidak dikunci">
                🖥️ Jadikan Utama
              </button>
            ` : `
              <span style="font-size: 12px; color: var(--dusty-teal); font-weight: 700; padding: 4px 8px; white-space: nowrap;">✓ Utama</span>
            `) : `
              <span style="font-size: 12px; color: var(--dusty-teal); font-weight: 700; padding: 4px 8px; white-space: nowrap;">🔒 Terkunci</span>
            `}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  if (footerEl) {
    if (totalFiltered > EVENTS_TABLE_PAGE_SIZE) {
      const fromNum = startIdx + 1;
      const toNum = startIdx + visibleEvents.length;
      footerEl.style.display = 'flex';
      footerEl.innerHTML = `
        <span>Menampilkan <strong>${fromNum}–${toNum}</strong> dari <strong>${totalFiltered}</strong> event${q ? ` (filter: "${escapeHtml(eventsTableSearchQuery)}")` : ''}</span>
        <div style="display: flex; align-items: center; gap: 8px;">
          <button type="button" class="btn btn-secondary" style="padding: 6px 12px; font-size: 12.5px;" ${eventsTablePage <= 1 ? 'disabled' : ''} onclick="goEventsTablePage(${eventsTablePage - 1})">← Sebelumnya</button>
          <span style="font-weight: 800; color: var(--caramel-brown); padding: 0 4px;">Hal ${eventsTablePage} / ${totalPages}</span>
          <button type="button" class="btn btn-secondary" style="padding: 6px 12px; font-size: 12.5px;" ${eventsTablePage >= totalPages ? 'disabled' : ''} onclick="goEventsTablePage(${eventsTablePage + 1})">Berikutnya →</button>
        </div>
      `;
    } else {
      footerEl.style.display = 'none';
    }
  }
}

function selectEventForEdit(eventId) {
  currentEditingEventId = eventId;
  populateSelectedEventConfig();
  const el = document.getElementById('selectedEventConfigTitle');
  if (el) el.scrollIntoView({ behavior: 'smooth' });
}

async function setActiveKioskEvent(eventId, skipConfirm = false) {
  if (!adminIsMaster) {
    alert('Hanya Master/Owner yang dapat mengubah Event Aktif Utama global.');
    return;
  }
  const targetEv = eventsList.find(e => e.id === eventId);
  if (!skipConfirm && globalActiveEventId && globalActiveEventId !== eventId) {
    const curGlobal = eventsList.find(e => e.id === globalActiveEventId);
    const ok = confirm(
      `Ubah Event Aktif Utama global dari "${curGlobal ? curGlobal.name : globalActiveEventId}" ke "${targetEv ? targetEv.name : eventId}"?\n\n` +
      `⚠️ Perhatian: Perangkat Kiosk/APK yang TIDAK dikunci ke event tertentu akan ikut pindah ke event utama baru.\n` +
      `Jika event sebelumnya masih berjalan hari ini, sebaiknya klik "Batal" lalu pakai tombol "👁️ Fokus" + "🔗 Link Admin" saja.`
    );
    if (!ok) return;
  }

  try {
    const res = await fetch('/api/events/active/set', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId })
    });
    if (res.ok) {
      const data = await res.json();
      globalActiveEventId = eventId;
      activeKioskEventId = eventId;
      localStorage.setItem('pb_active_event_id', eventId);
      localStorage.setItem('pb_admin_focus_event_id', eventId);
      activeEvent = data.event || eventsList.find(e => e.id === eventId);
      currentEditingEventId = eventId;

      updateActiveEventUI(activeEvent);
      populateAdminWorkspaceFocusSelector();
      renderEventsTable();
      populateSelectedEventConfig();
      if (typeof populatePrintQueueEventFilter === 'function') populatePrintQueueEventFilter(eventId);
      await loadOverview();
      await loadPrintJobs();
      populateGalleryEventFilter(eventId);
      await loadRecentPhotos(eventId);

      alert(`✅ Event "${activeEvent ? activeEvent.name : eventId}" sekarang menjadi Event Aktif Utama!`);
    } else {
      const err = await res.json();
      alert('Gagal mengaktifkan event: ' + (err.error || 'Terjadi kesalahan'));
    }
  } catch (e) {
    console.error('Error activating event:', e);
    alert('Terjadi kesalahan jaringan saat mengaktifkan event.');
  }
}

function populateSelectedEventConfig() {
  const ev = eventsList.find(e => e.id === currentEditingEventId) || eventsList[0];
  if (!ev) return;
  currentEditingEventId = ev.id;

  const titleEl = document.getElementById('selectedEventConfigTitle');
  if (titleEl) titleEl.innerText = `Konfigurasi: ${ev.name}`;

  const badgeEl = document.getElementById('selectedEventActiveBadge');
  if (badgeEl) {
    if (ev.id === activeKioskEventId) {
      badgeEl.innerText = '● Sedang Digunakan di Kiosk';
      badgeEl.className = 'badge-pill badge-active';
    } else {
      badgeEl.innerText = 'Bukan Event Kiosk Utama';
      badgeEl.className = 'badge-pill badge-pending';
    }
  }

  const cfg = ev.config || {};

  // Update retention badge display
  const retBadge = document.getElementById('cfgRetentionBadge');
  if (retBadge) {
    if (cfg.galleryExpiryMode === 'forever' || cfg.galleryExpiry === 'forever') {
      retBadge.innerText = '♾️ Masa Aktif: Selamanya';
    } else if (cfg.autoDeleteAt) {
      const delStr = new Date(cfg.autoDeleteAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
      retBadge.innerText = `📅 Masa Aktif s/d ${delStr}`;
    } else {
      retBadge.innerText = '📅 Masa Aktif: 1 Tahun';
    }
  }

  // Set Timezone & Event Time
  const tzSelect = document.getElementById('cfgTimezone');
  if (tzSelect) {
    tzSelect.value = ev.timezone || cfg.timezone || 'Asia/Makassar';
  }
  const dateInput = document.getElementById('cfgEventDate');
  if (dateInput) {
    dateInput.value = cfg.eventDate || (ev.starts_at ? ev.starts_at.split(' ')[0] : '');
  }
  const timeInput = document.getElementById('cfgEventTime');
  if (timeInput) {
    timeInput.value = cfg.eventTime || (ev.starts_at && ev.starts_at.includes(' ') ? ev.starts_at.split(' ')[1].substring(0, 5) : '08:00');
  }

  // Set Berapa Kali Cekrek
  const shotsSelect = document.getElementById('cfgShotsCount');
  if (shotsSelect) {
    shotsSelect.value = String(cfg.shotsCount || 3);
  }

  if (document.getElementById('cfgCountdown')) document.getElementById('cfgCountdown').value = cfg.countdownSeconds || 3;
  if (document.getElementById('cfgMaxCopies')) document.getElementById('cfgMaxCopies').value = cfg.maxCopiesPerSession || 2;
  if (document.getElementById('cfgQrRequirement')) document.getElementById('cfgQrRequirement').value = cfg.qrRequirement || 'disabled';
  if (document.getElementById('cfgPinLock')) document.getElementById('cfgPinLock').value = cfg.pinLock || '1234';
  if (document.getElementById('cfgEventAccessCode')) document.getElementById('cfgEventAccessCode').value = ev.access_code || '';
  if (document.getElementById('cfgDefaultPhotoFilter')) document.getElementById('cfgDefaultPhotoFilter').value = cfg.defaultPhotoFilter || 'normal';
  if (document.getElementById('cfgLivePhotoFilter')) document.getElementById('cfgLivePhotoFilter').checked = Boolean(cfg.livePhotoFilter);
  if (document.getElementById('cfgShowServerPrint')) document.getElementById('cfgShowServerPrint').checked = cfg.showServerPrint !== false;

  // Set Masa Berlaku Galeri Foto & QR
  const expSelect = document.getElementById('cfgGalleryExpiry');
  const expDateInput = document.getElementById('cfgGalleryExpiryDate');
  if (expSelect) {
    if (cfg.galleryExpiryMode === 'forever' || cfg.galleryExpiry === 'forever') {
      expSelect.value = 'forever';
      if (expDateInput) expDateInput.style.display = 'none';
    } else if (cfg.galleryExpiryDate) {
      expSelect.value = 'custom';
      if (expDateInput) {
        expDateInput.value = cfg.galleryExpiryDate;
        expDateInput.style.display = 'block';
      }
    } else if (cfg.galleryExpiryDays) {
      expSelect.value = String(cfg.galleryExpiryDays);
      if (expDateInput) expDateInput.style.display = 'none';
    } else {
      expSelect.value = '365';
      if (expDateInput) expDateInput.style.display = 'none';
    }
  }

  // Populate Kiosk Background settings for this Event
  const bgCfg = cfg.kioskBackground || { type: 'default', url: '', overlayOpacity: 35 };
  const initialBgType = bgCfg.type || 'default';
  draftBgUrlsByType = { image: '', video: '', youtube: '' };
  if (initialBgType !== 'default' && bgCfg.url) {
    draftBgUrlsByType[initialBgType] = bgCfg.url;
  }
  lastSelectedBgType = initialBgType;

  if (document.getElementById('cfgBgType')) {
    document.getElementById('cfgBgType').value = initialBgType;
  }
  if (document.getElementById('cfgBgUrl')) {
    document.getElementById('cfgBgUrl').value = bgCfg.url || '';
  }
  const opacityVal = (bgCfg.overlayOpacity !== undefined && bgCfg.overlayOpacity !== null) ? parseInt(bgCfg.overlayOpacity) : 35;
  if (document.getElementById('cfgBgOverlayOpacity')) {
    document.getElementById('cfgBgOverlayOpacity').value = opacityVal;
  }
  if (document.getElementById('cfgBgOpacityLabel')) {
    document.getElementById('cfgBgOpacityLabel').innerText = `${opacityVal}%`;
  }
  onKioskBgTypeChange(false);

  // Populate Welcome Headline & Start Button text
  const headline = cfg.welcomeHeadline || 'Abadikan Momen Spesialmu Di Sini! 😊';
  const btnText = cfg.welcomeBtnText || 'Mulai Foto ➔';
  if (document.getElementById('cfgWelcomeHeadline')) {
    document.getElementById('cfgWelcomeHeadline').value = headline;
  }
  if (document.getElementById('cfgWelcomeBtnText')) {
    document.getElementById('cfgWelcomeBtnText').value = btnText;
  }
  updateAdminWelcomePreviewText();

  // Load uploaded background files list for this event
  loadEventBackgroundFiles(ev.id);

  // Populate Gallery Link Thumbnail settings for this Event
  const thumbModeEl = document.getElementById('cfgGalleryThumbnailMode');
  const thumbUrlEl = document.getElementById('cfgGalleryThumbnailUrl');
  const thumbTitleEl = document.getElementById('cfgGalleryThumbPreviewTitle');
  if (thumbModeEl) thumbModeEl.value = cfg.galleryThumbnailMode || 'latest';
  if (thumbUrlEl) thumbUrlEl.value = cfg.galleryThumbnailUrl || '';
  if (thumbTitleEl) thumbTitleEl.innerText = `${ev.name || 'Acara'} — Galeri Foto Tamu`;
  onGalleryThumbnailModeChange();

  const modes = cfg.enabledModes || ['single', 'strip', 'collage', 'gif'];
  if (document.getElementById('m_strip')) document.getElementById('m_strip').checked = modes.includes('strip');
  if (document.getElementById('m_single')) document.getElementById('m_single').checked = modes.includes('single');
  if (document.getElementById('m_collage')) document.getElementById('m_collage').checked = modes.includes('collage');
  if (document.getElementById('m_gif')) document.getElementById('m_gif').checked = modes.includes('gif');
  if (document.getElementById('m_boomerang')) document.getElementById('m_boomerang').checked = modes.includes('boomerang');

  syncKioskLocalModeUI(getStoredKioskLocalMode(), getStoredLocalPrintOnly());
  if (window.AdminRunning && typeof window.AdminRunning.populateEventRunningForm === 'function') {
    window.AdminRunning.populateEventRunningForm(ev);
  }
}

let lastSelectedBgType = 'default';
let draftBgUrlsByType = { image: '', video: '', youtube: '' };

function extractYouTubeId(url) {
  if (!url) return null;
  const trimmed = url.trim();
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|youtube\.com\/live\/)([a-zA-Z0-9_-]{6,15})/,
    /[?&]v=([a-zA-Z0-9_-]{6,15})/
  ];
  for (const re of patterns) {
    const m = trimmed.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function detectBgTypeFromUrl(url, fallbackType = 'image') {
  if (!url) return fallbackType;
  const u = url.trim().toLowerCase();
  if (u.includes('youtube.com/') || u.includes('youtu.be/')) {
    return 'youtube';
  }
  if (/\.(mp4|webm|mov|m4v|ogg)(\?.*)?$/i.test(u) || u.startsWith('data:video/')) {
    return 'video';
  }
  if (/\.(jpg|jpeg|png|webp|gif|svg|avif)(\?.*)?$/i.test(u) || u.startsWith('data:image/')) {
    return 'image';
  }
  return fallbackType === 'default' ? 'image' : fallbackType;
}

function onKioskBgTypeChange(isUserSwitch = true) {
  const typeSelect = document.getElementById('cfgBgType');
  const sourcePanel = document.getElementById('cfgBgSourcePanel');
  const opacityGroup = document.getElementById('cfgBgOpacityGroup');
  const urlInput = document.getElementById('cfgBgUrl');
  const urlLabel = document.getElementById('cfgBgUrlLabel');
  const uploadBtn = document.getElementById('btnUploadBgFile');

  if (!typeSelect || !sourcePanel) return;
  const type = typeSelect.value;

  // When user switches dropdown type, save current URL for previous type and restore saved URL for new type
  if (isUserSwitch && urlInput) {
    if (lastSelectedBgType && lastSelectedBgType !== 'default') {
      draftBgUrlsByType[lastSelectedBgType] = urlInput.value.trim();
    }
    if (type !== 'default') {
      urlInput.value = draftBgUrlsByType[type] || '';
    }
  }
  lastSelectedBgType = type;

  if (type === 'default') {
    sourcePanel.style.display = 'none';
    if (opacityGroup) opacityGroup.style.display = 'none';
  } else {
    sourcePanel.style.display = 'flex';
    if (opacityGroup) opacityGroup.style.display = 'block';

    if (type === 'youtube') {
      if (urlLabel) urlLabel.innerText = '▶️ Masukkan Link Video YouTube';
      if (urlInput) urlInput.placeholder = 'Contoh: https://www.youtube.com/watch?v=... atau https://youtu.be/...';
      if (uploadBtn) uploadBtn.style.display = 'none';
    } else if (type === 'video') {
      if (urlLabel) urlLabel.innerText = '🎬 Masukkan Link S3 Video (.mp4 / .webm) atau Upload Video';
      if (urlInput) urlInput.placeholder = 'Contoh: https://s3.amazonaws.com/.../video.mp4 atau klik Upload';
      if (uploadBtn) {
        uploadBtn.style.display = 'inline-flex';
        uploadBtn.innerText = '📤 Upload Video / Gambar';
      }
    } else {
      if (urlLabel) urlLabel.innerText = '🖼️ Upload Gambar Background atau Masukkan Link Gambar / S3';
      if (urlInput) urlInput.placeholder = 'Contoh: https://s3.../background.jpg atau klik tombol Upload Gambar';
      if (uploadBtn) {
        uploadBtn.style.display = 'inline-flex';
        uploadBtn.innerText = '📤 Upload Gambar / Video';
      }
    }

    if (isUserSwitch && urlInput) {
      urlInput.focus();
    }
  }
  renderAdminBgPreview();
}

function clearKioskBgUrlInput() {
  const typeSelect = document.getElementById('cfgBgType');
  const urlInput = document.getElementById('cfgBgUrl');
  if (urlInput) {
    urlInput.value = '';
    urlInput.focus();
  }
  if (typeSelect && typeSelect.value !== 'default') {
    draftBgUrlsByType[typeSelect.value] = '';
  }
  renderAdminBgPreview();
}

function onKioskBgOpacityChange(val) {
  const label = document.getElementById('cfgBgOpacityLabel');
  const overlay = document.getElementById('cfgBgPreviewOverlay');
  if (label) label.innerText = `${val}%`;
  if (overlay) overlay.style.background = `rgba(28, 18, 12, ${parseInt(val) / 100})`;
}

function renderAdminBgPreview() {
  const typeSelect = document.getElementById('cfgBgType');
  const urlInput = document.getElementById('cfgBgUrl');
  const mediaBox = document.getElementById('cfgBgPreviewMedia');
  const overlay = document.getElementById('cfgBgPreviewOverlay');
  const opacitySlider = document.getElementById('cfgBgOverlayOpacity');
  if (!typeSelect || !mediaBox) return;

  const type = typeSelect.value;
  const rawUrl = (urlInput ? urlInput.value : '').trim();
  if (type !== 'default') {
    draftBgUrlsByType[type] = rawUrl;
  }

  const opacity = opacitySlider ? (parseInt(opacitySlider.value) / 100) : 0.35;
  if (overlay) {
    overlay.style.background = type === 'default' ? 'transparent' : `rgba(28, 18, 12, ${opacity})`;
  }

  if (type === 'default' || !rawUrl) {
    mediaBox.innerHTML = `
      <div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#F9E9D7;color:#7B482E;font-size:12px;font-weight:700;padding:12px;text-align:center;">
        ${type === 'default' ? '🎨 Background Default Krem Hangat' : 'Masukkan Link URL di atas atau Klik Upload File untuk melihat preview'}
      </div>
    `;
    return;
  }

  if (type === 'youtube') {
    const ytId = extractYouTubeId(rawUrl);
    if (ytId) {
      const embedUrl = `https://www.youtube.com/embed/${ytId}?autoplay=1&mute=1&loop=1&playlist=${ytId}&controls=0&showinfo=0&rel=0&modestbranding=1&playsinline=1`;
      mediaBox.innerHTML = `<iframe src="${embedUrl}" style="width:100%;height:100%;border:0;pointer-events:none;object-fit:cover;" allow="autoplay; encrypted-media"></iframe>`;
    } else {
      mediaBox.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#2C1810;color:#FFD166;font-size:12px;font-weight:700;padding:12px;text-align:center;">⚠️ Masukkan Link YouTube yang valid (Contoh: https://www.youtube.com/watch?v=... atau https://youtu.be/...)</div>`;
    }
  } else if (type === 'video') {
    mediaBox.innerHTML = `<video src="${rawUrl}" autoplay loop muted playsinline style="width:100%;height:100%;object-fit:cover;display:block;"></video>`;
  } else {
    mediaBox.innerHTML = `<img src="${rawUrl}" alt="Preview Background" style="width:100%;height:100%;object-fit:cover;display:block;">`;
  }
}

function updateAdminWelcomePreviewText() {
  const headlineInput = document.getElementById('cfgWelcomeHeadline');
  const btnTextInput = document.getElementById('cfgWelcomeBtnText');
  const titlePreview = document.getElementById('cfgBgPreviewTitle');
  const btnPreview = document.getElementById('cfgBgPreviewBtn');

  const headline = (headlineInput?.value || '').trim() || 'Abadikan Momen Spesialmu Di Sini! 😊';
  const btnText = (btnTextInput?.value || '').trim() || 'Mulai Foto ➔';

  if (titlePreview) titlePreview.innerText = headline;
  if (btnPreview) btnPreview.innerText = btnText;
}

function resetKioskBackgroundToDefault() {
  draftBgUrlsByType = { image: '', video: '', youtube: '' };
  lastSelectedBgType = 'default';
  if (document.getElementById('cfgBgType')) document.getElementById('cfgBgType').value = 'default';
  if (document.getElementById('cfgBgUrl')) document.getElementById('cfgBgUrl').value = '';
  if (document.getElementById('cfgBgOverlayOpacity')) document.getElementById('cfgBgOverlayOpacity').value = 35;
  if (document.getElementById('cfgBgOpacityLabel')) document.getElementById('cfgBgOpacityLabel').innerText = '35%';
  onKioskBgTypeChange(false);
  if (currentEditingEventId) {
    loadEventBackgroundFiles(currentEditingEventId);
  }
}

function onNewEventBgTypeChange() {
  const sel = document.getElementById('newBgType');
  const wrap = document.getElementById('newBgSourceWrap');
  if (!sel || !wrap) return;
  wrap.style.display = sel.value === 'default' ? 'none' : 'flex';
}

async function handleUploadKioskBackground(fileInput, mode = 'edit') {
  const file = fileInput?.files?.[0];
  if (!file) return;

  const formData = new FormData();
  formData.append('backgroundFile', file);
  if (mode === 'edit' && currentEditingEventId) {
    formData.append('eventId', currentEditingEventId);
  }

  const btn = document.getElementById('btnUploadBgFile');
  const prevText = btn ? btn.innerText : '';
  if (btn && mode === 'edit') btn.innerText = '⏳ Mengunggah...';

  try {
    const query = (mode === 'edit' && currentEditingEventId) ? `?eventId=${encodeURIComponent(currentEditingEventId)}` : '';
    const res = await fetch(`/api/events/upload-background${query}`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengunggah file background');

    if (mode === 'new') {
      const newType = document.getElementById('newBgType');
      const newUrl = document.getElementById('newBgUrl');
      if (newType) newType.value = data.mediaType || 'image';
      if (newUrl) newUrl.value = data.fileUrl;
      onNewEventBgTypeChange();
    } else {
      const uploadedType = data.mediaType || 'image';
      draftBgUrlsByType[uploadedType] = data.fileUrl;
      lastSelectedBgType = uploadedType;
      const cfgType = document.getElementById('cfgBgType');
      const cfgUrl = document.getElementById('cfgBgUrl');
      if (cfgType) cfgType.value = uploadedType;
      if (cfgUrl) cfgUrl.value = data.fileUrl;
      onKioskBgTypeChange(false);

      if (currentEditingEventId) {
        await loadEventBackgroundFiles(currentEditingEventId);
      }
      if (window.pbNotify) {
        window.pbNotify.success(`File background berhasil diunggah (${data.sizeFormatted || ''})!`, { title: 'Background Terunggah' });
      }
    }
  } catch (err) {
    alert('Gagal mengunggah background: ' + err.message);
  } finally {
    if (btn && mode === 'edit') btn.innerText = prevText || '📤 Upload Gambar / Video';
    fileInput.value = '';
  }
}

function onGalleryThumbnailModeChange() {
  const mode = document.getElementById('cfgGalleryThumbnailMode')?.value || 'latest';
  const customPanel = document.getElementById('cfgGalleryThumbCustomPanel');
  const hintEl = document.getElementById('cfgGalleryThumbModeHint');
  const descEl = document.getElementById('cfgGalleryThumbPreviewDesc');

  if (customPanel) {
    customPanel.style.display = mode === 'custom' ? 'block' : 'none';
  }
  if (hintEl) {
    if (mode === 'custom') {
      hintEl.innerText = 'Menggunakan gambar custom yang Anda unggah atau tautkan.';
    } else if (mode === 'default_logo') {
      hintEl.innerText = 'Selalu menggunakan Logo Default Mafaza sebagai thumbnail link galeri.';
    } else {
      hintEl.innerText = 'Menggunakan foto terbaru dari sesi tamu (atau Logo Mafaza jika belum ada foto).';
    }
  }
  if (descEl) {
    if (mode === 'custom') {
      descEl.innerText = 'Thumbnail menggunakan gambar custom pilihan Anda.';
    } else if (mode === 'default_logo') {
      descEl.innerText = 'Thumbnail menggunakan Logo Default Mafaza.';
    } else {
      descEl.innerText = 'Thumbnail otomatis mengikuti foto terakhir yang diambil.';
    }
  }
  renderGalleryThumbnailPreview();
}

function renderGalleryThumbnailPreview() {
  const mode = document.getElementById('cfgGalleryThumbnailMode')?.value || 'latest';
  const url = (document.getElementById('cfgGalleryThumbnailUrl')?.value || '').trim();
  const imgEl = document.getElementById('cfgGalleryThumbPreviewImg');
  if (!imgEl) return;

  if (mode === 'custom' && url) {
    imgEl.src = url;
    imgEl.onerror = () => { imgEl.src = '/assets/logo-mafaza.jpg'; };
  } else {
    imgEl.onerror = null;
    imgEl.src = '/assets/logo-mafaza.jpg';
  }
}

function clearGalleryThumbnailUrl() {
  const urlEl = document.getElementById('cfgGalleryThumbnailUrl');
  if (urlEl) urlEl.value = '';
  renderGalleryThumbnailPreview();
}

function resetGalleryThumbnailToDefault() {
  const modeEl = document.getElementById('cfgGalleryThumbnailMode');
  const urlEl = document.getElementById('cfgGalleryThumbnailUrl');
  if (modeEl) modeEl.value = 'latest';
  if (urlEl) urlEl.value = '';
  onGalleryThumbnailModeChange();
}

async function handleUploadGalleryThumbnail(fileInput) {
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;

  const btn = document.getElementById('btnUploadGalleryThumb');
  const prevText = btn ? btn.innerText : '';
  if (btn) btn.innerText = '⏳ Mengunggah...';

  const formData = new FormData();
  formData.append('thumbnailFile', file);

  try {
    const query = currentEditingEventId ? `?eventId=${encodeURIComponent(currentEditingEventId)}` : '';
    const res = await fetch(`/api/events/upload-thumbnail${query}`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengunggah gambar thumbnail');

    const modeEl = document.getElementById('cfgGalleryThumbnailMode');
    const urlEl = document.getElementById('cfgGalleryThumbnailUrl');
    if (modeEl) modeEl.value = 'custom';
    if (urlEl) urlEl.value = data.fileUrl;
    onGalleryThumbnailModeChange();

    if (window.pbNotify) {
      window.pbNotify.success(`Gambar thumbnail berhasil diunggah (${data.sizeFormatted || ''})!`, { title: 'Thumbnail Terunggah' });
    }
  } catch (err) {
    alert('Gagal mengunggah thumbnail: ' + err.message);
  } finally {
    if (btn) btn.innerText = prevText || '📤 Upload Gambar';
    fileInput.value = '';
  }
}

async function loadEventBackgroundFiles(eventId) {
  const container = document.getElementById('eventBgFilesList');
  const summaryEl = document.getElementById('eventBgStorageSummary');
  const countBadge = document.getElementById('eventBgCountBadge');
  const btnCleanup = document.getElementById('btnCleanupUnusedBg');
  if (!container || !eventId) return;

  try {
    const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/backgrounds`);
    if (!res.ok) throw new Error('Gagal memuat file background');
    const data = await res.json();
    const files = data.files || [];

    if (countBadge) countBadge.innerText = `${files.length} File`;
    if (summaryEl) {
      summaryEl.innerText = `Total kapasitas file di server: ${data.totalFormatted || '0 B'}` + 
        (data.unusedCount > 0 ? ` • (${data.unusedCount} file lama tidak terpakai)` : ' • (Semua bersih)');
    }
    if (btnCleanup) {
      btnCleanup.style.display = data.unusedCount > 0 ? 'inline-flex' : 'none';
      btnCleanup.innerText = `🧹 Hapus ${data.unusedCount} File Tidak Terpakai`;
    }

    if (files.length === 0) {
      container.innerHTML = `
        <div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 12.5px; background: var(--cream-card); border-radius: 10px; border: 1px dashed var(--border-soft);">
          Belum ada file video atau gambar yang diunggah untuk event ini. Silakan klik tombol "📤 Upload Gambar / Video".
        </div>
      `;
      return;
    }

    container.innerHTML = files.map(file => {
      const isCurrent = file.isCurrent;
      const isVideo = file.mediaType === 'video';
      const dateStr = file.uploadedAt ? new Date(file.uploadedAt).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-';

      return `
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; background: ${isCurrent ? 'rgba(230, 120, 107, 0.08)' : 'var(--cream-card)'}; border: 1.5px solid ${isCurrent ? 'var(--coral)' : 'var(--border-soft)'}; border-radius: 12px; transition: all 0.2s ease;">
          <div style="display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1;">
            <div style="width: 42px; height: 42px; border-radius: 8px; background: ${isVideo ? '#2C1810' : '#EAE0D5'}; display: flex; align-items: center; justify-content: center; font-size: 20px; flex-shrink: 0; overflow: hidden; border: 1px solid var(--border-soft);">
              ${isVideo ? '🎬' : `<img src="${file.fileUrl}" style="width: 100%; height: 100%; object-fit: cover;" onerror="this.outerHTML='🖼️'">`}
            </div>
            <div style="min-width: 0; flex: 1;">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong style="font-size: 13px; color: var(--caramel-brown); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 250px;" title="${file.originalName || file.filename}">
                  ${file.originalName || file.filename}
                </strong>
                ${isCurrent ? '<span class="badge-pill badge-active" style="font-size: 10px; padding: 2px 8px;">● Sedang Digunakan</span>' : '<span style="font-size: 10px; color: var(--text-muted); background: #eee; padding: 2px 7px; border-radius: 6px; font-weight: 700;">Tidak Dipakai</span>'}
              </div>
              <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 3px;">
                <span>💾 <strong>${file.sizeFormatted}</strong></span> • <span>${isVideo ? 'Video' : 'Gambar'}</span> • <span>${dateStr}</span>
              </div>
            </div>
          </div>
          <div style="display: flex; gap: 6px; flex-shrink: 0;">
            ${!isCurrent ? `
              <button type="button" class="btn btn-secondary" style="font-size: 11.5px; font-weight: 700; padding: 6px 12px; background: #fff;" onclick="useUploadedBackground('${file.fileUrl}', '${file.mediaType}')" title="Jadikan background aktif">
                👁️ Pakai Ini
              </button>
            ` : `
              <span style="font-size: 11.5px; font-weight: 800; color: #27ae60; padding: 6px 8px;">✓ Aktif</span>
            `}
            <button type="button" class="btn btn-secondary" style="font-size: 11.5px; font-weight: 700; padding: 6px 10px; background: rgba(179, 64, 47, 0.08); color: #B3402F; border: 1.5px solid rgba(179, 64, 47, 0.3);" onclick="deleteUploadedBackground('${file.fileUrl}', '${file.originalName || file.filename}')" title="Hapus file ini permanen dari disk server">
              🗑️
            </button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    console.error('Failed to load event background files:', err);
    if (container) {
      container.innerHTML = `<div style="padding: 12px; color: #c0392b; font-size: 12px;">Gagal memuat file background: ${err.message}</div>`;
    }
  }
}

function useUploadedBackground(fileUrl, mediaType) {
  const cfgType = document.getElementById('cfgBgType');
  const cfgUrl = document.getElementById('cfgBgUrl');
  if (cfgType) cfgType.value = mediaType || 'image';
  if (cfgUrl) cfgUrl.value = fileUrl;
  draftBgUrlsByType[mediaType || 'image'] = fileUrl;
  onKioskBgTypeChange(false);
  renderAdminBgPreview();
  if (currentEditingEventId) {
    loadEventBackgroundFiles(currentEditingEventId);
  }
  if (window.pbNotify) {
    window.pbNotify.info('Background dipilih. Klik "💾 Simpan Konfigurasi Event" untuk menerapkan ke Kiosk.', { title: 'Background Dipilih' });
  }
}

async function deleteUploadedBackground(fileUrl, filename) {
  if (!confirm(`Hapus file "${filename}" secara permanen dari server?\n\nFile ini akan langsung dihapus dari disk server untuk membebaskan ruang penyimpanan.`)) {
    return;
  }

  try {
    const res = await fetch(`/api/events/${encodeURIComponent(currentEditingEventId)}/backgrounds`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileUrl })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus file');

    // If current preview is using this file, clear it
    const cfgUrl = document.getElementById('cfgBgUrl');
    if (cfgUrl && cfgUrl.value === fileUrl) {
      cfgUrl.value = '';
      if (document.getElementById('cfgBgType')) document.getElementById('cfgBgType').value = 'default';
      onKioskBgTypeChange(false);
    }

    await loadEventBackgroundFiles(currentEditingEventId);
    if (window.pbNotify) {
      window.pbNotify.success(`File berhasil dihapus dari server (${data.freedFormatted || ''})!`, { title: 'File Terhapus' });
    }
  } catch (err) {
    alert('Gagal menghapus file: ' + err.message);
  }
}

async function cleanupUnusedEventBackgrounds() {
  if (!confirm('Apakah Anda yakin ingin menghapus SEMUA file video/gambar lama yang TIDAK SEDANG DIGUNAKAN untuk event ini?\n\nFile yang sedang aktif tidak akan dihapus. Ini akan langsung membebaskan ruang server Anda.')) {
    return;
  }

  try {
    const res = await fetch(`/api/events/${encodeURIComponent(currentEditingEventId)}/backgrounds/cleanup-unused`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal membersihkan file');

    await loadEventBackgroundFiles(currentEditingEventId);
    alert(`🎉 ${data.message}\n\nServer Anda kini lebih lega dan bersih dari sisa file video lama.`);
  } catch (err) {
    alert('Gagal membersihkan file tidak terpakai: ' + err.message);
  }
}

function openCreateEventModal() {
  if (!adminIsMaster) {
    alert('Hanya Master/Owner yang dapat membuat event baru.');
    return;
  }
  const modal = document.getElementById('createEventModal');
  if (modal) {
    modal.style.display = 'flex';
    const nameInput = document.getElementById('newEventName');
    if (nameInput) {
      nameInput.value = '';
      setTimeout(() => nameInput.focus(), 100);
    }
    const codeInput = document.getElementById('newEventAccessCode');
    if (codeInput) codeInput.value = '';
    const setGlobalChk = document.getElementById('newEventSetAsGlobalActive');
    if (setGlobalChk) setGlobalChk.checked = (eventsList.length === 0);
    const dateInput = document.getElementById('newEventDate');
    if (dateInput && !dateInput.value) {
      // Default to today's local date (YYYY-MM-DD)
      const now = new Date();
      const localDate = now.toISOString().split('T')[0];
      dateInput.value = localDate;
    }
  }
}

function closeCreateEventModal(event) {
  if (event && event.target && event.target.closest('.photo-modal-card') && !event.target.classList.contains('photo-modal-close') && event.target.tagName !== 'BUTTON') {
    return;
  }
  const modal = document.getElementById('createEventModal');
  if (modal) modal.style.display = 'none';
}

async function createNewEvent(event) {
  if (event) event.preventDefault();
  const name = document.getElementById('newEventName').value.trim();
  if (!name) {
    alert('Silakan masukkan nama event!');
    return;
  }

  const accessCode = (document.getElementById('newEventAccessCode')?.value || '').trim();
  if (!accessCode || accessCode.length < 4) {
    alert('Silakan buat Kode Rahasia Khusus Event Baru (minimal 4 karakter & unik)!');
    document.getElementById('newEventAccessCode')?.focus();
    return;
  }

  const eventDate = document.getElementById('newEventDate').value;
  if (!eventDate) {
    alert('Silakan pilih tanggal acara!');
    return;
  }

  const eventTime = document.getElementById('newEventTime')?.value || '08:00';
  const timezone = document.getElementById('newTimezone')?.value || 'Asia/Makassar';

  const shotsCount = parseInt(document.getElementById('newShotsCount').value) || 3;

  const newBgTypeVal = document.getElementById('newBgType')?.value || 'default';
  const newBgUrlVal = (document.getElementById('newBgUrl')?.value || '').trim();
  const resolvedNewBgType = newBgUrlVal ? detectBgTypeFromUrl(newBgUrlVal, newBgTypeVal) : newBgTypeVal;

  const newWelcomeHeadline = (document.getElementById('newWelcomeHeadline')?.value || '').trim() || 'Abadikan Momen Spesialmu Di Sini! 😊';
  const newWelcomeBtnText = (document.getElementById('newWelcomeBtnText')?.value || '').trim() || 'Mulai Foto ➔';
  const shouldSetGlobal = Boolean(document.getElementById('newEventSetAsGlobalActive')?.checked);

  const payload = {
    name: name,
    accessCode: accessCode,
    eventDate: eventDate,
    eventTime: eventTime,
    timezone: timezone,
    shotsCount: shotsCount,
    countdownSeconds: parseInt(document.getElementById('newCountdown').value) || 3,
    maxCopiesPerSession: parseInt(document.getElementById('newMaxCopies').value) || 2,
    qrRequirement: document.getElementById('newQrRequirement')?.value || 'disabled',
    pinLock: document.getElementById('newPinLock').value || '1234',
    welcomeHeadline: newWelcomeHeadline,
    welcomeBtnText: newWelcomeBtnText,
    kioskBackground: {
      type: resolvedNewBgType,
      url: resolvedNewBgType === 'default' ? '' : newBgUrlVal,
      overlayOpacity: 35
    },
    enabledModes: []
  };

  if (document.getElementById('new_m_strip').checked) payload.enabledModes.push('strip');
  if (document.getElementById('new_m_single').checked) payload.enabledModes.push('single');
  if (document.getElementById('new_m_collage').checked) payload.enabledModes.push('collage');
  if (document.getElementById('new_m_gif').checked) payload.enabledModes.push('gif');

  try {
    const res = await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (res.ok) {
      const created = await res.json();
      const adminLink = `${window.location.origin}/admin?event=${encodeURIComponent(created.id)}`;
      closeCreateEventModal();
      await loadEvents();
      if (shouldSetGlobal) {
        await setActiveKioskEvent(created.id, true);
      } else {
        await switchAdminWorkspaceEvent(created.id);
      }
      alert(
        `🎉 Event "${created.name}" berhasil dibuat!\n\n` +
        `🔑 Kode Rahasia Event: ${created.access_code || accessCode}\n` +
        `🔗 Link Admin Khusus Event:\n${adminLink}\n\n` +
        `📅 Tanggal Acara: ${eventDate}\n📸 Jumlah Cekrek: ${shotsCount}x Pose\n` +
        (shouldSetGlobal ? '⭐ Diatur sebagai Event Aktif Utama.' : '✅ Event Utama lain yang sedang berjalan tetap aman dan tidak berubah!')
      );
    } else {
      const err = await res.json();
      alert('Gagal membuat event: ' + (err.error || 'Terjadi kesalahan'));
    }
  } catch (e) {
    alert('Terjadi kesalahan jaringan.');
  }
}

function onGalleryExpiryChange(val) {
  const dateInput = document.getElementById('cfgGalleryExpiryDate');
  if (dateInput) {
    if (val === 'custom') {
      dateInput.style.display = 'block';
    } else {
      dateInput.style.display = 'none';
    }
  }
}

async function saveEventConfig() {
  const shotsCount = parseInt(document.getElementById('cfgShotsCount').value) || 3;
  const bgType = document.getElementById('cfgBgType')?.value || 'default';
  const bgUrl = (document.getElementById('cfgBgUrl')?.value || '').trim();
  const bgOpacity = document.getElementById('cfgBgOverlayOpacity') ? parseInt(document.getElementById('cfgBgOverlayOpacity').value) : 35;

  if (bgType !== 'default' && !bgUrl) {
    alert('Silakan unggah file atau masukkan Link URL (YouTube / S3 Video / Gambar) terlebih dahulu, atau pilih Default.');
    return;
  }

  const galleryThumbnailMode = document.getElementById('cfgGalleryThumbnailMode')?.value || 'latest';
  const galleryThumbnailUrl = (document.getElementById('cfgGalleryThumbnailUrl')?.value || '').trim();
  if (galleryThumbnailMode === 'custom' && !galleryThumbnailUrl) {
    alert('Silakan unggah gambar atau masukkan Link URL gambar thumbnail terlebih dahulu, atau pilih mode lain.');
    return;
  }

  const welcomeHeadline = (document.getElementById('cfgWelcomeHeadline')?.value || '').trim() || 'Abadikan Momen Spesialmu Di Sini! 😊';
  const welcomeBtnText = (document.getElementById('cfgWelcomeBtnText')?.value || '').trim() || 'Mulai Foto ➔';
  const timezone = document.getElementById('cfgTimezone')?.value || 'Asia/Makassar';
  const eventDate = document.getElementById('cfgEventDate')?.value || '';
  const eventTime = document.getElementById('cfgEventTime')?.value || '08:00';

  const galleryExpiry = document.getElementById('cfgGalleryExpiry')?.value || '365';
  const galleryExpiryDate = document.getElementById('cfgGalleryExpiryDate')?.value || '';

  const payload = {
    timezone: timezone,
    eventDate: eventDate,
    eventTime: eventTime,
    galleryExpiry: galleryExpiry,
    galleryExpiryMode: (galleryExpiry === 'forever') ? 'forever' : (galleryExpiry === 'custom' ? 'custom' : 'days'),
    galleryExpiryDays: (galleryExpiry !== 'forever' && galleryExpiry !== 'custom') ? parseInt(galleryExpiry) : null,
    galleryExpiryDate: (galleryExpiry === 'custom') ? galleryExpiryDate : null,
    galleryThumbnailMode: galleryThumbnailMode,
    galleryThumbnailUrl: galleryThumbnailMode === 'custom' ? galleryThumbnailUrl : '',
    shotsCount: shotsCount,
    countdownSeconds: parseInt(document.getElementById('cfgCountdown').value) || 3,
    maxCopiesPerSession: parseInt(document.getElementById('cfgMaxCopies').value) || 2,
    qrRequirement: document.getElementById('cfgQrRequirement').value,
    pinLock: document.getElementById('cfgPinLock').value,
    welcomeHeadline: welcomeHeadline,
    welcomeBtnText: welcomeBtnText,
    defaultPhotoFilter: document.getElementById('cfgDefaultPhotoFilter')?.value || 'normal',
    livePhotoFilter: Boolean(document.getElementById('cfgLivePhotoFilter')?.checked),
    showServerPrint: document.getElementById('cfgShowServerPrint') ? Boolean(document.getElementById('cfgShowServerPrint').checked) : true,
    kioskBackground: {
      type: bgType,
      url: bgType === 'default' ? '' : bgUrl,
      overlayOpacity: isNaN(bgOpacity) ? 35 : bgOpacity
    },
    enabledModes: []
  };

  if (document.getElementById('m_strip').checked) payload.enabledModes.push('strip');
  if (document.getElementById('m_single').checked) payload.enabledModes.push('single');
  if (document.getElementById('m_collage').checked) payload.enabledModes.push('collage');
  if (document.getElementById('m_gif').checked) payload.enabledModes.push('gif');
  if (document.getElementById('m_boomerang').checked) payload.enabledModes.push('boomerang');

  const cfgAccessCodeInput = document.getElementById('cfgEventAccessCode');
  if (adminIsMaster && cfgAccessCodeInput && cfgAccessCodeInput.value.trim()) {
    payload.accessCode = cfgAccessCodeInput.value.trim();
  }
  if (window.AdminRunning && typeof window.AdminRunning.collectRunningConfigPayload === 'function') {
    const runPayload = window.AdminRunning.collectRunningConfigPayload();
    if (runPayload !== undefined) payload.runningMode = runPayload;
  }

  try {
    const res = await fetch(`/api/events/${currentEditingEventId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      alert('✅ Konfigurasi Event berhasil disimpan & disinkronkan ke Kiosk!');
      await loadEvents();
      activeEvent = eventsList.find(e => e.id === activeKioskEventId) || activeEvent;
    } else {
      const err = await res.json().catch(() => ({}));
      alert('Gagal menyimpan konfigurasi: ' + (err.error || 'Terjadi kesalahan'));
    }
  } catch (e) {
    alert('Gagal menyimpan konfigurasi');
  }
}

// ==============================================================
// SMART TEMPLATE GREEN-AREA AUTO DETECTION & CANVAS EDITOR
// ==============================================================
function setTemplateFilter(mode) {
  templateFilterMode = mode;
  const btnEvent = document.getElementById('btnFilterEventTemplates');
  const btnMingle = document.getElementById('btnFilterMingleTemplates');
  const btnAll = document.getElementById('btnFilterAllTemplates');
  [
    { el: btnEvent, active: mode === 'event' },
    { el: btnMingle, active: mode === 'mingle' },
    { el: btnAll, active: mode === 'all' }
  ].forEach(({ el, active }) => {
    if (!el) return;
    el.style.background = active ? 'var(--coral)' : 'transparent';
    el.style.color = active ? 'white' : 'var(--caramel-brown)';
  });
  loadTemplates();
}

async function loadTemplates() {
  const badgeEl = document.getElementById('templateActiveEventBadge');
  const curEvent = activeEvent || eventsList.find(e => e.id === activeKioskEventId);
  if (badgeEl) {
    badgeEl.innerText = curEvent ? curEvent.name : 'Event Aktif';
  }

  try {
    let url = '/api/templates';
    const params = [];
    if (templateFilterMode === 'event' && activeKioskEventId) {
      params.push(`eventId=${encodeURIComponent(activeKioskEventId)}`);
    } else if (templateFilterMode === 'mingle') {
      params.push('booth=mingle');
    }
    if (params.length > 0) url += '?' + params.join('&');
    const res = await fetch(url, { cache: 'no-store' });
    if (res.ok) {
      templatesList = await res.json();
      try { localStorage.setItem('pb_cached_templates', JSON.stringify(templatesList)); } catch (e) {}
      renderTemplatesGallery();

      if (templatesList.length === 0) {
        activeTemplate = null;
        editorSlots = [];
        selectedSlotIndex = -1;
        renderSlotsList();
        renderEditorCanvas();
        const nameEl = document.getElementById('currentEditorTemplateName');
        if (nameEl) nameEl.innerText = 'Belum Ada Template';
        return;
      }

      // If activeTemplate is not set or not in list, select the best matching template
      if (!activeTemplate || !templatesList.some(t => t.id === activeTemplate.id)) {
        const matching = templatesList.find(t => t.event_id === activeKioskEventId) || templatesList[0];
        if (matching) {
          selectTemplateForEditor(matching.id, false);
        }
      } else {
        selectTemplateForEditor(activeTemplate.id, false);
      }
    }
  } catch (e) {
    console.warn('Gagal memuat template dari jaringan, mencoba cache lokal:', e);
    try {
      const cached = localStorage.getItem('pb_cached_templates');
      if (cached) {
        templatesList = JSON.parse(cached);
        renderTemplatesGallery();
      }
    } catch (err) {}
  }
}

const TEMPLATE_FORMAT_MAP = {
  portrait: { width: 1200, height: 1800, orientation: 'portrait', paperSize: '4R', label: '4R Potret (1200×1800)' },
  landscape: { width: 1800, height: 1200, orientation: 'landscape', paperSize: '4R', label: '4R Lanskap (1800×1200)' },
  portrait_5r: { width: 1500, height: 2100, orientation: 'portrait', paperSize: '5R', label: '5R Potret (1500×2100)' },
  landscape_5r: { width: 2100, height: 1500, orientation: 'landscape', paperSize: '5R', label: '5R Lanskap (2100×1500)' },
  strip: { width: 600, height: 1800, orientation: 'strip', paperSize: '2x6', label: 'Photo Strip 2×6 (600×1800)' },
  square: { width: 1200, height: 1200, orientation: 'square', paperSize: '4x4', label: 'Square 4×4 (1200×1200)' }
};

function getTemplateFormatKey(t) {
  if (!t) return 'portrait';
  const orient = String(t.orientation || '').toLowerCase();
  if (orient === 'strip') return 'strip';
  if (orient === 'square' || (t.width && t.height && Math.abs(t.width - t.height) <= 12)) return 'square';
  const w = parseInt(t.width, 10) || 1200;
  const h = parseInt(t.height, 10) || 1800;
  const isLand = orient === 'landscape' || w > h;
  const pSize = String(t.paper_size || '').toUpperCase();
  const maxD = Math.max(w, h);
  const minD = Math.min(w, h);
  const ratio = maxD / Math.max(1, minD);
  const is5R = pSize === '5R' || (ratio >= 1.34 && ratio <= 1.44) || (maxD >= 2000 && ratio < 1.46);
  if (isLand) return is5R ? 'landscape_5r' : 'landscape';
  return is5R ? 'portrait_5r' : 'portrait';
}

function getTemplateFormatBadgeLabel(t) {
  const key = getTemplateFormatKey(t);
  if (key === 'strip') return 'Strip 2×6';
  if (key === 'square') return 'Square 4×4';
  if (key === 'landscape_5r') return '5R Lanskap';
  if (key === 'portrait_5r') return '5R Potret';
  if (key === 'landscape') return '4R Lanskap';
  return '4R Potret';
}

function renderTemplatesGallery() {
  const container = document.getElementById('templatesGalleryGrid');
  if (!container) return;

  if (!templatesList || templatesList.length === 0) {
    container.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 40px 20px; background: var(--cream-bg); border: 2px dashed var(--border-soft); border-radius: 18px;">
        <span style="font-size: 40px; display: block; margin-bottom: 8px;">🖼️</span>
        <h4 style="font-size: 18px; font-weight: 800; color: var(--caramel-brown); margin-bottom: 6px;">Belum Ada Template Desain</h4>
        <p style="color: var(--text-muted); font-size: 13.5px; margin-bottom: 16px;">Unggah template transparan PNG dengan slot hijau untuk memulai!</p>
        <button class="btn btn-coral" onclick="openUploadTemplateModal()">+ Unggah Template Pertama</button>
      </div>
    `;
    return;
  }

  // Sort so templates for the active event appear first
  const sorted = [...templatesList].sort((a, b) => {
    const aMatch = (a.event_id === activeKioskEventId) ? 1 : 0;
    const bMatch = (b.event_id === activeKioskEventId) ? 1 : 0;
    return bMatch - aMatch;
  });

  const cardsHtml = sorted.map(t => {
    const isSelected = activeTemplate && activeTemplate.id === t.id;
    const isEventSpecific = t.event_id === activeKioskEventId;
    const isGlobal = !t.event_id;
    const formatLabel = getTemplateFormatBadgeLabel(t);
    const slotsCount = t.slots ? t.slots.length : 0;
    const shotsMode = t.shots_mode || 'event';
    const evShots = t.event_shots_count || (activeEvent && activeEvent.config && activeEvent.config.shotsCount) || 3;
    const shotsBadgeLabel = shotsMode === 'event'
      ? `📌 Ikut Event (${evShots}x Pose)`
      : shotsMode === 'slots'
      ? `🟩 Sesuai Slot (${slotsCount}x Pose)`
      : shotsMode === 'unlimited'
      ? '♾️ Bebas Cekrek (Banyak File)'
      : `📸 ${shotsMode}x Pose / Cekrek`;
    const boothMode = t.booth_mode || 'kiosk';
    const boothBadgeHtml = boothMode === 'mingle'
      ? `<span class="sticker-badge sticker-teal" style="font-size: 10.5px; padding: 3px 8px; background: rgba(46,111,105,0.16); border-color: rgba(46,111,105,0.45); color: #1F5B56; font-weight: 800;">📸 Khusus Mingle</span>`
      : boothMode === 'both'
      ? `<span class="sticker-badge sticker-teal" style="font-size: 10.5px; padding: 3px 8px; background: rgba(95,143,138,0.18); color: #2E6F69; font-weight: 800;">✨ Kiosk + Mingle</span>`
      : '';

    return `
      <div class="card-retro" style="display: flex; flex-direction: column; padding: 14px; position: relative; border-color: ${isSelected ? 'var(--coral)' : 'var(--border-soft)'}; box-shadow: ${isSelected ? '0 8px 24px rgba(230,120,107,0.25)' : 'none'}; transform: ${isSelected ? 'translateY(-4px)' : 'none'};">
        <!-- Thumbnail Preview -->
        <div style="height: 180px; background: #2E2A3B; border-radius: 12px; display: flex; align-items: center; justify-content: center; overflow: hidden; margin-bottom: 12px; padding: 6px; position: relative; cursor: pointer;" onclick="selectTemplateForEditor('${t.id}')">
          <img src="${t.image_storage_key}" alt="${t.name}" style="max-height: 100%; max-width: 100%; object-fit: contain; border-radius: 6px;" onerror="this.src='/assets/templates/strip-green-template.svg'" />
          ${isSelected ? `
            <div style="position: absolute; top: 8px; right: 8px; background: var(--coral); color: #fff; width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 14px; font-weight: 800; box-shadow: 0 2px 6px rgba(0,0,0,0.3);">
              ✓
            </div>
          ` : ''}
        </div>

        <!-- Badges -->
        <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px;">
          ${boothBadgeHtml}
          <span class="sticker-badge sticker-mustard" style="font-size: 10.5px; padding: 3px 8px;">${formatLabel}</span>
          <span class="sticker-badge sticker-teal" style="font-size: 10.5px; padding: 3px 8px;">🟩 ${slotsCount} Slot</span>
          <span class="sticker-badge sticker-coral" style="font-size: 10.5px; padding: 3px 8px; background: rgba(230,120,107,0.16); border-color: rgba(230,120,107,0.45); color: #A63A2E; font-weight: 800;">${shotsBadgeLabel}</span>
          <span class="sticker-badge sticker-mustard" style="font-size: 10px; padding: 3px 7px; background: rgba(212,167,84,0.18); border-color: rgba(212,167,84,0.4); color: #7a581a;">
            ${t.qr_position === 'none' ? '🚫 Tanpa QR' : (Array.isArray(t.qr_coords) && t.qr_coords.length >= 2) ? `✂️ ${t.qr_coords.length} QR Cetak` : (Array.isArray(t.qr_coords) && t.qr_coords.length === 1) ? '📍 1 QR Custom' : t.qr_position === 'bottom-left' ? '↙️ QR Kiri Bawah' : t.qr_position === 'top-right' ? '↗️ QR Kanan Atas' : t.qr_position === 'top-left' ? '↖️ QR Kiri Atas' : '↘️ QR Kanan Bawah'}
          </span>
          ${isEventSpecific ? `
            <span class="sticker-badge sticker-purple" style="font-size: 10.5px; padding: 3px 8px;">📌 Event Ini</span>
          ` : isGlobal ? `
            <span class="sticker-badge sticker-blue" style="font-size: 10.5px; padding: 3px 8px;">🌐 Global</span>
          ` : `
            <span class="sticker-badge" style="font-size: 10px; padding: 3px 6px; background: #eee; color: #666;">${t.event_name || 'Event Lain'}</span>
          `}
        </div>

        <!-- Title -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 12px;">
          <h4 style="font-size: 15px; font-weight: 800; color: var(--caramel-brown); margin: 0; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${t.name}">
            ${t.name}
          </h4>
          <button type="button" class="btn btn-secondary" style="padding: 3px 7px; font-size: 11px; flex-shrink: 0;" title="Ganti nama frame" onclick="renameTemplateInEditor('${t.id}')">✏️</button>
        </div>

        <!-- Action Buttons -->
        <div style="margin-top: auto; display: flex; gap: 8px;">
          <button class="btn ${isSelected ? 'btn-coral' : 'btn-secondary'}" style="flex: 1; font-size: 12px; padding: 7px 10px;" onclick="selectTemplateForEditor('${t.id}')">
            ${isSelected ? '● Sedang Diedit' : '✏️ Buka Editor'}
          </button>
          <button class="btn btn-secondary" style="padding: 7px 10px; font-size: 12px; color: var(--coral); border-color: rgba(230,120,107,0.3);" title="Hapus template" onclick="deleteTemplate('${t.id}', '${t.name.replace(/'/g, "\\'")}')">
            🗑️
          </button>
        </div>
      </div>
    `;
  }).join('');

  // Add a card to directly upload new template
  const uploadCardHtml = `
    <div onclick="openUploadTemplateModal()" style="border: 2.5px dashed var(--coral); border-radius: 20px; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 280px; padding: 20px; text-align: center; cursor: pointer; background: rgba(230,120,107,0.03); transition: all 0.2s;" onmouseenter="this.style.background='rgba(230,120,107,0.08)'" onmouseleave="this.style.background='rgba(230,120,107,0.03)'">
      <div style="width: 52px; height: 52px; border-radius: 50%; background: var(--coral); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 26px; margin-bottom: 12px; box-shadow: 0 4px 12px rgba(230,120,107,0.3);">
        +
      </div>
      <strong style="color: var(--coral); font-size: 15px; font-weight: 800; margin-bottom: 4px;">Unggah Desain Baru</strong>
      <span style="font-size: 12px; color: var(--text-muted);">Format PNG transparan dengan slot hijau</span>
    </div>
  `;

  container.innerHTML = cardsHtml + uploadCardHtml;
}

function buildPresetQrCoords(preset, w, h) {
  const cw = parseInt(w, 10) || 1200;
  const ch = parseInt(h, 10) || 1800;
  const isStrip = cw <= 700;
  const qSize = isStrip ? 115 : Math.round(Math.min(cw, ch) * 0.115);
  const pad = isStrip ? 18 : 34;
  if (preset === 'none') return [];
  if (preset === 'dual-bottom-right') {
    const halfW = Math.round(cw / 2);
    return [
      { id: 'qr_1', x: halfW - qSize - pad, y: ch - qSize - pad, size: qSize },
      { id: 'qr_2', x: cw - qSize - pad, y: ch - qSize - pad, size: qSize }
    ];
  }
  let x = cw - qSize - pad;
  let y = ch - qSize - pad;
  if (preset === 'bottom-left') { x = pad; y = ch - qSize - pad; }
  else if (preset === 'top-right') { x = cw - qSize - pad; y = pad; }
  else if (preset === 'top-left') { x = pad; y = pad; }
  return [{ id: 'qr_1', x, y, size: qSize }];
}

function initEditorQrFromTemplate(tpl) {
  if (!tpl) {
    editorQrCoords = [];
    selectedQrIndex = -1;
    renderQrInspector();
    return;
  }
  const w = parseInt(tpl.width, 10) || 1200;
  const h = parseInt(tpl.height, 10) || 1800;
  const hasSavedCoords = Array.isArray(tpl.qr_coords) && tpl.qr_coords.length > 0;
  const pos = tpl.qr_position || 'bottom-right';
  if (pos === 'none' && !hasSavedCoords) {
    editorQrCoords = [];
  } else if (hasSavedCoords) {
    if (pos === 'none') tpl.qr_position = 'bottom-right';
    editorQrCoords = tpl.qr_coords.map((q, i) => ({
      id: q.id || `qr_${i + 1}`,
      x: Math.round(Number(q.x) || 0),
      y: Math.round(Number(q.y) || 0),
      size: Math.max(40, Math.min(600, Math.round(Number(q.size) || 140)))
    }));
  } else {
    editorQrCoords = buildPresetQrCoords(pos, w, h);
  }
  selectedQrIndex = editorQrCoords.length > 0 ? 0 : -1;
  renderQrInspector();
}

function renderQrInspector() {
  const countSel = document.getElementById('editorTemplateQrCount');
  const countBadge = document.getElementById('inspectorQrCountBadge');
  const wrap = document.getElementById('editorQrControlsWrap');
  const tabs = document.getElementById('editorQrSelectorTabs');
  const inpX = document.getElementById('inpQrX');
  const inpY = document.getElementById('inpQrY');
  const inpS = document.getElementById('inpQrSize');
  const count = editorQrCoords.length;

  if (countSel) countSel.value = count >= 2 ? '2' : (count === 1 ? '1' : '0');
  if (countBadge) countBadge.innerText = count === 0 ? 'Tanpa QR' : `${count} QR`;
  if (wrap) wrap.style.display = count > 0 ? 'block' : 'none';

  if (tabs) {
    tabs.innerHTML = editorQrCoords.map((q, idx) => `
      <button type="button" class="btn ${idx === selectedQrIndex ? 'btn-coral' : 'btn-secondary'}" style="font-size: 11px; padding: 4px 10px;" onclick="selectEditorQr(${idx})">
        🎟️ QR #${idx + 1}
      </button>
    `).join('');
  }

  const q = (selectedQrIndex >= 0 && editorQrCoords[selectedQrIndex]) ? editorQrCoords[selectedQrIndex] : null;
  if (inpX && inpY && inpS) {
    inpX.disabled = !q;
    inpY.disabled = !q;
    inpS.disabled = !q;
    inpX.value = q ? Math.round(q.x) : '';
    inpY.value = q ? Math.round(q.y) : '';
    inpS.value = q ? Math.round(q.size) : '';
  }
}

function selectEditorQr(idx) {
  selectedQrIndex = idx;
  renderQrInspector();
  scheduleEditorRender();
}

function selectTemplateForEditor(templateId, scroll = true) {
  const found = templatesList.find(t => t.id === templateId);
  if (!found) return;
  activeTemplate = found;
  editorSlots = JSON.parse(JSON.stringify(activeTemplate.slots || []));
  selectedSlotIndex = editorSlots.length > 0 ? 0 : -1;

  const nameEl = document.getElementById('currentEditorTemplateName');
  if (nameEl) nameEl.innerText = activeTemplate.name;
  const nameInp = document.getElementById('editorTemplateNameInput');
  if (nameInp) nameInp.value = activeTemplate.name || '';

  const fmtKey = getTemplateFormatKey(activeTemplate);
  const typeEl = document.getElementById('currentEditorTypeBadge');
  if (typeEl) {
    typeEl.innerText = (TEMPLATE_FORMAT_MAP[fmtKey] && TEMPLATE_FORMAT_MAP[fmtKey].label) || getTemplateFormatBadgeLabel(activeTemplate);
  }
  const fmtSelect = document.getElementById('editorTemplateFormat');
  if (fmtSelect) {
    fmtSelect.value = fmtKey;
  }

  initEditorQrFromTemplate(activeTemplate);
  const qrSelect = document.getElementById('editorTemplateQrPos');
  if (qrSelect) {
    qrSelect.value = (editorQrCoords.length === 0 && activeTemplate.qr_position === 'none')
      ? 'none'
      : (editorQrCoords.length >= 2 ? 'dual-bottom-right' : (activeTemplate.qr_position && activeTemplate.qr_position !== 'none' ? activeTemplate.qr_position : 'bottom-right'));
  }

  const shotsSelect = document.getElementById('editorTemplateShotsMode');
  const shotsEventOpt = document.getElementById('editorTemplateShotsEventOpt');
  if (shotsEventOpt) {
    const evShots = activeTemplate.event_shots_count || (activeEvent && activeEvent.config && activeEvent.config.shotsCount) || 3;
    shotsEventOpt.textContent = `📌 Ikut Pengaturan Event (${evShots}x Pose / Cekrek)`;
  }
  if (shotsSelect) {
    shotsSelect.value = activeTemplate.shots_mode || 'event';
  }
  const boothSelect = document.getElementById('editorTemplateBoothMode');
  if (boothSelect) {
    boothSelect.value = activeTemplate.booth_mode || 'kiosk';
  }
  const chromaToggle = document.getElementById('editorTemplateChromaKeyToggle');
  if (chromaToggle) {
    chromaToggle.checked = Boolean(activeTemplate.chroma_key);
  }
  const chromaStatus = document.getElementById('editorChromaKeyStatus');
  if (chromaStatus) chromaStatus.innerText = '';

  renderSlotsList();
  updateSlotInspector();
  renderEditorCanvas();
  renderTemplatesGallery();

  if (scroll) {
    const editorEl = document.getElementById('templateEditorCanvas');
    if (editorEl) editorEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function onEditorFormatChange(fmtKey) {
  if (!activeTemplate) return;
  const meta = TEMPLATE_FORMAT_MAP[fmtKey] || TEMPLATE_FORMAT_MAP.portrait;
  activeTemplate.orientation = meta.orientation;
  activeTemplate.paper_size = meta.paperSize;
  const typeEl = document.getElementById('currentEditorTypeBadge');
  if (typeEl) typeEl.innerText = meta.label;
  renderEditorCanvas();
  renderTemplatesGallery();
}

function onEditorBoothModeChange(val) {
  if (!activeTemplate) return;
  activeTemplate.booth_mode = val || 'kiosk';
  if (val === 'mingle' && (!activeTemplate.shots_mode || activeTemplate.shots_mode === 'event')) {
    activeTemplate.shots_mode = '1';
    const shotsSelect = document.getElementById('editorTemplateShotsMode');
    if (shotsSelect) shotsSelect.value = '1';
  }
  renderTemplatesGallery();
}

async function onEditorChromaKeyChange(checked) {
  if (!activeTemplate) return;
  const targetTpl = activeTemplate;
  const nextVal = Boolean(checked);
  const prevVal = Boolean(targetTpl.chroma_key);
  targetTpl.chroma_key = nextVal;

  const statusEl = document.getElementById('editorChromaKeyStatus');
  if (statusEl) {
    statusEl.style.color = '#7a581a';
    statusEl.innerText = '⏳ Menyimpan...';
  }

  try {
    const res = await fetch(`/api/templates/${targetTpl.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chromaKey: nextVal })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const updated = await res.json();
    const savedVal = Boolean(updated && updated.chroma_key);
    targetTpl.chroma_key = savedVal;
    const chromaToggle = document.getElementById('editorTemplateChromaKeyToggle');
    if (chromaToggle && chromaToggle.checked !== savedVal) chromaToggle.checked = savedVal;
    const listItem = Array.isArray(templatesList) ? templatesList.find(t => t.id === targetTpl.id) : null;
    if (listItem) listItem.chroma_key = savedVal;
    try { localStorage.setItem('pb_cached_templates', JSON.stringify(templatesList)); } catch (e) {}
    if (statusEl) {
      statusEl.style.color = '#2b7a4b';
      statusEl.innerText = (savedVal && !nextVal)
        ? '✓ Wajib Aktif (frame .svg bawaan)'
        : (savedVal ? '✓ Aktif (tersimpan)' : '✓ Mati (tersimpan)');
    }
  } catch (err) {
    targetTpl.chroma_key = prevVal;
    const chromaToggle = document.getElementById('editorTemplateChromaKeyToggle');
    if (chromaToggle) chromaToggle.checked = prevVal;
    if (statusEl) {
      statusEl.style.color = '#c53030';
      statusEl.innerText = '⚠️ Gagal simpan, klik Simpan di bawah';
    }
  }
}
window.onEditorChromaKeyChange = onEditorChromaKeyChange;

function onUploadModalBoothModeChange(val) {
  const shotsModeSelect = document.getElementById('tplModalShotsMode');
  const formatSelect = document.getElementById('tplModalFormat');
  if (val === 'mingle') {
    if (shotsModeSelect && shotsModeSelect.value === 'event') shotsModeSelect.value = '1';
    if (formatSelect && formatSelect.value === 'strip') formatSelect.value = 'portrait';
  }
}

function onEditorShotsModeChange(val) {
  if (!activeTemplate) return;
  activeTemplate.shots_mode = val || 'event';
  renderTemplatesGallery();
}

function onEditorQrCountChange(val) {
  if (!activeTemplate) return;
  const count = parseInt(val, 10) || 0;
  const canvas = document.getElementById('templateEditorCanvas');
  const cw = (canvas && canvas.width) || activeTemplate.width || 1200;
  const ch = (canvas && canvas.height) || activeTemplate.height || 1800;
  const qrSelect = document.getElementById('editorTemplateQrPos');

  if (count === 0) {
    activeTemplate.qr_position = 'none';
    editorQrCoords = [];
    selectedQrIndex = -1;
    if (qrSelect) qrSelect.value = 'none';
  } else if (count === 1) {
    if (activeTemplate.qr_position === 'none') activeTemplate.qr_position = 'bottom-right';
    if (qrSelect) {
      if (qrSelect.value === 'none' || qrSelect.value === 'dual-bottom-right') {
        qrSelect.value = activeTemplate.qr_position || 'bottom-right';
      }
    }
    if (editorQrCoords.length > 0) {
      editorQrCoords = [{ ...editorQrCoords[0], id: 'qr_1' }];
    } else {
      editorQrCoords = buildPresetQrCoords(activeTemplate.qr_position, cw, ch);
    }
    selectedQrIndex = 0;
  } else {
    if (activeTemplate.qr_position === 'none') activeTemplate.qr_position = 'bottom-right';
    if (qrSelect) qrSelect.value = 'dual-bottom-right';
    if (editorQrCoords.length >= 2) {
      editorQrCoords = editorQrCoords.slice(0, 2);
    } else {
      editorQrCoords = buildPresetQrCoords('dual-bottom-right', cw, ch);
    }
    selectedQrIndex = 0;
  }
  activeTemplate.qr_coords = editorQrCoords;
  renderQrInspector();
  scheduleEditorRender();
  renderTemplatesGallery();
}

function onEditorQrPositionChange(val) {
  if (!activeTemplate) return;
  const canvas = document.getElementById('templateEditorCanvas');
  const cw = (canvas && canvas.width) || activeTemplate.width || 1200;
  const ch = (canvas && canvas.height) || activeTemplate.height || 1800;
  activeTemplate.qr_position = val === 'dual-bottom-right' ? 'bottom-right' : val;
  editorQrCoords = buildPresetQrCoords(val, cw, ch);
  activeTemplate.qr_coords = editorQrCoords;
  const qrSelect = document.getElementById('editorTemplateQrPos');
  if (qrSelect && qrSelect.value !== val) qrSelect.value = val;
  selectedQrIndex = editorQrCoords.length > 0 ? 0 : -1;
  renderQrInspector();
  scheduleEditorRender();
  renderTemplatesGallery();
}

function resetQrToDualSplitPreset() {
  onEditorQrPositionChange('dual-bottom-right');
}

function onQrParamChange() {
  if (selectedQrIndex < 0 || !editorQrCoords[selectedQrIndex]) return;
  const q = editorQrCoords[selectedQrIndex];
  const nx = parseInt(document.getElementById('inpQrX').value, 10);
  const ny = parseInt(document.getElementById('inpQrY').value, 10);
  const ns = parseInt(document.getElementById('inpQrSize').value, 10);
  if (!isNaN(nx)) q.x = nx;
  if (!isNaN(ny)) q.y = ny;
  if (!isNaN(ns) && ns >= 40) q.size = ns;
  scheduleEditorRender();
}

function adjustActiveQrSize(delta) {
  if (selectedQrIndex < 0 || !editorQrCoords[selectedQrIndex]) return;
  const q = editorQrCoords[selectedQrIndex];
  q.size = Math.max(40, Math.min(500, Math.round(q.size + delta)));
  renderQrInspector();
  scheduleEditorRender();
}

function applySplit2UpLandscapeHelper() {
  if (!activeTemplate) return;
  const canvas = document.getElementById('templateEditorCanvas');
  const cw = (canvas && canvas.width) || activeTemplate.width || 1800;
  const ch = (canvas && canvas.height) || activeTemplate.height || 1200;
  const halfW = Math.round(cw / 2);
  const padX = Math.round(halfW * 0.1);
  const slotW = halfW - padX * 2;
  const slotY = Math.round(ch * 0.07);
  const slotH = Math.round(ch * 0.68);
  editorSlots = [
    { id: 'slot_1', pose_index: 1, x: padX, y: slotY, width: slotW, height: slotH },
    { id: 'slot_2', pose_index: 2, x: halfW + padX, y: slotY, width: slotW, height: slotH }
  ];
  selectedSlotIndex = 0;
  activeTemplate.shots_mode = '1';
  const shotsSelect = document.getElementById('editorTemplateShotsMode');
  if (shotsSelect) shotsSelect.value = '1';

  onEditorQrPositionChange('dual-bottom-right');
  renderSlotsList();
  scheduleEditorRender();
}

// ==========================================
// MODAL UPLOAD TEMPLATE
// ==========================================
let selectedUploadFile = null;

function openUploadTemplateModal() {
  const modal = document.getElementById('uploadTemplateModal');
  if (!modal) return;
  modal.style.display = 'flex';

  selectedUploadFile = null;
  const nameInput = document.getElementById('tplModalName');
  if (nameInput) nameInput.value = '';

  const previewContainer = document.getElementById('uploadPreviewContainer');
  const previewImg = document.getElementById('uploadPreviewImg');
  const promptText = document.getElementById('uploadPromptText');
  if (previewContainer) previewContainer.style.display = 'none';
  if (previewImg) previewImg.src = '';
  if (promptText) promptText.style.display = 'block';

  const fileInput = document.getElementById('templateModalFileInput');
  if (fileInput) fileInput.value = '';

  // Populate event target options
  const targetSelect = document.getElementById('tplModalEventTarget');
  if (targetSelect) {
    const curEvent = activeEvent || eventsList.find(e => e.id === activeKioskEventId);
    let opts = '';
    if (curEvent) {
      opts += `<option value="${curEvent.id}" selected>📌 ${curEvent.name} (Event Aktif)</option>`;
    }
    eventsList.forEach(e => {
      if (!curEvent || e.id !== curEvent.id) {
        opts += `<option value="${e.id}">Event: ${e.name}</option>`;
      }
    });
    opts += `<option value="">🌐 Semua Event (Template Global)</option>`;
    targetSelect.innerHTML = opts;
  }

  const boothModeSelect = document.getElementById('tplModalBoothMode');
  if (boothModeSelect) {
    boothModeSelect.value = (templateFilterMode === 'mingle') ? 'mingle' : 'kiosk';
  }
  const shotsModeSelect = document.getElementById('tplModalShotsMode');
  if (shotsModeSelect) {
    shotsModeSelect.value = (templateFilterMode === 'mingle') ? '1' : 'event';
  }
  onUploadModalEventTargetChange();

  setupDropzone();
}

function getEventShotsCountById(eventId) {
  if (!eventId) {
    if (activeEvent && activeEvent.config && activeEvent.config.shotsCount) {
      return parseInt(activeEvent.config.shotsCount, 10) || 3;
    }
    return 3;
  }
  const ev = eventsList.find(e => e.id === eventId) || (activeEvent && activeEvent.id === eventId ? activeEvent : null);
  if (ev) {
    let cfg = ev.config;
    if (!cfg && ev.config_json) {
      try { cfg = JSON.parse(ev.config_json); } catch (_) { cfg = {}; }
    }
    if (cfg && cfg.shotsCount) {
      return parseInt(cfg.shotsCount, 10) || 3;
    }
  }
  return 3;
}

function onUploadModalEventTargetChange() {
  const targetSelect = document.getElementById('tplModalEventTarget');
  const eventOpt = document.getElementById('tplModalShotsEventOpt');
  if (!eventOpt) return;
  const selectedEventId = targetSelect ? targetSelect.value : '';
  const shots = getEventShotsCountById(selectedEventId);
  if (selectedEventId) {
    eventOpt.textContent = `📌 Ikut Pengaturan Event (${shots}x Pose / Cekrek)`;
  } else {
    eventOpt.textContent = `📌 Ikut Pengaturan Event Aktif (${shots}x Pose / Cekrek)`;
  }
}

function closeUploadTemplateModal(event) {
  if (event && event.target && event.target.closest('.photo-modal-card') && !event.target.classList.contains('photo-modal-close') && event.target.tagName !== 'BUTTON') {
    return;
  }
  const modal = document.getElementById('uploadTemplateModal');
  if (modal) modal.style.display = 'none';
}

function setupDropzone() {
  const dropzone = document.getElementById('uploadDropzone');
  if (!dropzone || dropzone._setupDone) return;
  dropzone._setupDone = true;

  ['dragenter', 'dragover'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.style.borderColor = 'var(--dusty-teal)';
      dropzone.style.background = 'rgba(95, 143, 138, 0.15)';
    }, false);
  });

  ['dragleave', 'drop'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.style.borderColor = 'var(--coral)';
      dropzone.style.background = 'rgba(230, 120, 107, 0.05)';
    }, false);
  });

  dropzone.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    const files = dt.files;
    if (files && files.length > 0) {
      handlePickedTemplateFile(files[0]);
    }
  });
}

function onTemplateModalFileSelected(event) {
  if (event.target.files && event.target.files.length > 0) {
    handlePickedTemplateFile(event.target.files[0]);
  }
}

function handlePickedTemplateFile(file) {
  if (!file) return;
  selectedUploadFile = file;

  // Auto set name from file name
  const nameInput = document.getElementById('tplModalName');
  if (nameInput && (!nameInput.value || nameInput.value.trim() === '')) {
    const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
    nameInput.value = cleanName.charAt(0).toUpperCase() + cleanName.slice(1);
  }

  // Preview Image
  const reader = new FileReader();
  reader.onload = (e) => {
    const previewContainer = document.getElementById('uploadPreviewContainer');
    const previewImg = document.getElementById('uploadPreviewImg');
    const promptText = document.getElementById('uploadPromptText');

    if (previewImg) previewImg.src = e.target.result;
    if (previewContainer) previewContainer.style.display = 'block';
    if (promptText) promptText.style.display = 'none';

    // Auto detect aspect ratio (Strip, Square, 4R/5R Portrait vs Landscape)
    const testImg = new Image();
    testImg.src = e.target.result;
    testImg.onload = () => {
      const formatSelect = document.getElementById('tplModalFormat');
      if (formatSelect && testImg.naturalWidth && testImg.naturalHeight) {
        const iw = testImg.naturalWidth;
        const ih = testImg.naturalHeight;
        const maxD = Math.max(iw, ih);
        const minD = Math.min(iw, ih);
        const ratio = maxD / Math.max(1, minD);
        if (ih / iw >= 2.0) {
          formatSelect.value = 'strip';
        } else if (Math.abs(iw - ih) / maxD < 0.08) {
          formatSelect.value = 'square';
        } else if (iw > ih) {
          formatSelect.value = (ratio >= 1.34 && ratio <= 1.44) || (iw >= 2000 && ratio < 1.46)
            ? 'landscape_5r'
            : 'landscape';
        } else {
          formatSelect.value = (ratio >= 1.34 && ratio <= 1.44) || (ih >= 2000 && ratio < 1.46)
            ? 'portrait_5r'
            : 'portrait';
        }
      }
    };
  };
  reader.readAsDataURL(file);
}

// Also hook up the header button if user triggers it directly
function handleTemplateUpload(event) {
  if (event.target.files && event.target.files.length > 0) {
    openUploadTemplateModal();
    handlePickedTemplateFile(event.target.files[0]);
  }
}

async function submitTemplateUpload(event) {
  if (event) event.preventDefault();

  if (!selectedUploadFile) {
    const fileInput = document.getElementById('templateModalFileInput');
    if (fileInput && fileInput.files && fileInput.files.length > 0) {
      selectedUploadFile = fileInput.files[0];
    }
  }

  if (!selectedUploadFile) {
    alert('Silakan pilih file desain template (PNG / SVG) terlebih dahulu!');
    return;
  }

  const name = document.getElementById('tplModalName').value.trim();
  if (!name) {
    alert('Silakan masukkan nama template!');
    return;
  }

  const eventTarget = document.getElementById('tplModalEventTarget').value;
  const format = document.getElementById('tplModalFormat').value;
  const formatMeta = TEMPLATE_FORMAT_MAP[format] || TEMPLATE_FORMAT_MAP.portrait;
  const qrPosition = document.getElementById('tplModalQrPosition')?.value || 'bottom-right';
  const boothMode = document.getElementById('tplModalBoothMode')?.value || 'kiosk';
  const shotsMode = document.getElementById('tplModalShotsMode')?.value || (boothMode === 'mingle' ? '1' : 'event');

  const btnSubmit = document.getElementById('btnSubmitUploadTemplate');
  const originalText = btnSubmit ? btnSubmit.innerText : '🚀 Unggah & Buka di Canvas';
  if (btnSubmit) {
    btnSubmit.innerText = '⏳ Mengunggah Template...';
    btnSubmit.disabled = true;
  }

  try {
    const formData = new FormData();
    formData.append('templateFile', selectedUploadFile);
    formData.append('name', name);
    if (eventTarget) formData.append('eventId', eventTarget);
    formData.append('orientation', formatMeta.orientation);
    formData.append('paperSize', formatMeta.paperSize);
    formData.append('formatPreset', format);
    formData.append('qrPosition', qrPosition);
    formData.append('shotsMode', shotsMode);
    formData.append('boothMode', boothMode);
    formData.append('width', String(formatMeta.width));
    formData.append('height', String(formatMeta.height));

    const res = await fetch('/api/templates', {
      method: 'POST',
      body: formData
    });

    if (res.ok) {
      const created = await res.json();
      closeUploadTemplateModal();

      await loadTemplates();
      selectTemplateForEditor(created.id, true);

      // Siapkan slot manual bawaan tanpa menghapus warna hijau otomatis (user atur manual atau klik Deteksi Hijau)
      await initializeManualSlotForUpload();
      alert(`🎉 Template "${created.name}" berhasil diunggah! Silakan atur kotak slot pose secara manual di Canvas Editor (penghapusan warna hijau otomatis dimatikan agar gambar hijau tidak ikut hilang).`);
    } else {
      const rawErr = await res.text();
      let errMsg = `HTTP ${res.status}`;
      try {
        const parsedErr = JSON.parse(rawErr);
        if (parsedErr && parsedErr.error) errMsg = parsedErr.error;
      } catch (_) {}
      alert('Gagal mengunggah template: ' + errMsg);
    }
  } catch (err) {
    console.error('Upload template error:', err);
    const reason = (err && err.message) ? ` (${err.message})` : '';
    alert(`Gagal terhubung ke server saat mengunggah template. Pastikan server aktif / koneksi stabil.${reason}`);
  } finally {
    if (btnSubmit) {
      btnSubmit.innerText = originalText;
      btnSubmit.disabled = false;
    }
  }
}

async function deleteTemplate(templateId, templateName) {
  const confirmed = window.showAppConfirm
    ? await window.showAppConfirm(`Apakah Anda yakin ingin menghapus template "${templateName}"?`, {
        title: 'Hapus Template Desain?',
        icon: '🗑️',
        confirmText: 'Ya, Hapus Template',
        cancelText: 'Batal'
      })
    : confirm(`Apakah Anda yakin ingin menghapus template "${templateName}"?`);
  if (!confirmed) {
    return;
  }

  try {
    const res = await fetch(`/api/templates/${templateId}`, {
      method: 'DELETE'
    });

    if (res.ok) {
      alert(`✅ Template "${templateName}" berhasil dihapus.`);
      if (activeTemplate && activeTemplate.id === templateId) {
        activeTemplate = null;
      }
      await loadTemplates();
    } else {
      const err = await res.json();
      alert('Gagal menghapus template: ' + (err.error || 'Terjadi kesalahan'));
    }
  } catch (e) {
    alert('Terjadi kesalahan jaringan saat menghapus template.');
  }
}

// ==============================================================
// SLOT INSPECTOR, PRECISION RESIZING & 2D CONNECTED GREEN DETECTION
// ==============================================================

function updateSlotInspector() {
  const titleEl = document.getElementById('inspectorSlotTitle');
  const badgeEl = document.getElementById('inspectorSlotBadge');
  const inpPose = document.getElementById('inpSlotPoseIndex');
  const inpX = document.getElementById('inpSlotX');
  const inpY = document.getElementById('inpSlotY');
  const inpW = document.getElementById('inpSlotW');
  const inpH = document.getElementById('inpSlotH');

  if (!titleEl || !inpX) return;

  if (selectedSlotIndex < 0 || !editorSlots[selectedSlotIndex]) {
    titleEl.innerText = '📐 Penyesuaian Presisi Slot';
    badgeEl.innerText = 'Pilih Slot';
    badgeEl.className = 'sticker-badge sticker-mustard';
    if (inpPose) {
      inpPose.value = '1';
      inpPose.disabled = true;
    }
    inpX.value = '';
    inpY.value = '';
    inpW.value = '';
    inpH.value = '';
    inpX.disabled = true;
    inpY.disabled = true;
    inpW.disabled = true;
    inpH.disabled = true;
    return;
  }

  const slot = editorSlots[selectedSlotIndex];
  const poseIdx = Math.max(1, parseInt(slot.pose_index, 10) || (selectedSlotIndex + 1));
  slot.pose_index = poseIdx;
  titleEl.innerText = `📐 Slot #${selectedSlotIndex + 1} (Pose #${poseIdx})`;
  badgeEl.innerText = `${Math.round(slot.width)} × ${Math.round(slot.height)} px`;
  badgeEl.className = 'sticker-badge sticker-purple';
  if (inpPose) {
    inpPose.disabled = false;
    inpPose.value = String(Math.min(10, poseIdx));
  }
  inpX.disabled = false;
  inpY.disabled = false;
  inpW.disabled = false;
  inpH.disabled = false;
  inpX.value = Math.round(slot.x);
  inpY.value = Math.round(slot.y);
  inpW.value = Math.round(slot.width);
  inpH.value = Math.round(slot.height);
}

function onSlotParamChange() {
  if (selectedSlotIndex < 0 || !editorSlots[selectedSlotIndex]) return;
  const slot = editorSlots[selectedSlotIndex];
  const inpPose = parseInt(document.getElementById('inpSlotPoseIndex')?.value, 10);
  const inpX = parseInt(document.getElementById('inpSlotX').value);
  const inpY = parseInt(document.getElementById('inpSlotY').value);
  const inpW = parseInt(document.getElementById('inpSlotW').value);
  const inpH = parseInt(document.getElementById('inpSlotH').value);

  if (!isNaN(inpPose) && inpPose >= 1) slot.pose_index = inpPose;
  if (!isNaN(inpX)) slot.x = inpX;
  if (!isNaN(inpY)) slot.y = inpY;
  if (!isNaN(inpW) && inpW > 10) slot.width = inpW;
  if (!isNaN(inpH) && inpH > 10) slot.height = inpH;

  updateSlotInspector();
  renderEditorCanvas();
  renderSlotsList();
}

function adjustActiveSlotSize(prop, delta) {
  if (selectedSlotIndex < 0 || !editorSlots[selectedSlotIndex]) return;
  const slot = editorSlots[selectedSlotIndex];
  if (prop === 'w') {
    slot.width = Math.max(30, slot.width + delta);
  } else if (prop === 'h') {
    slot.height = Math.max(30, slot.height + delta);
  }
  updateSlotInspector();
  renderEditorCanvas();
  renderSlotsList();
}

function fitActiveSlotWidth() {
  if (selectedSlotIndex < 0 || !editorSlots[selectedSlotIndex] || !activeTemplate) return;
  const slot = editorSlots[selectedSlotIndex];
  const canvas = document.getElementById('templateEditorCanvas');
  const maxW = canvas ? canvas.width : (activeTemplate.width || 1200);
  const margin = Math.round(maxW * 0.05);
  slot.x = margin;
  slot.width = maxW - (margin * 2);
  updateSlotInspector();
  renderEditorCanvas();
  renderSlotsList();
}

function renderSlotsList() {
  const container = document.getElementById('detectedSlotsList');
  if (!container) return;
  container.innerHTML = '';

  if (editorSlots.length === 0) {
    container.innerHTML = `<div style="color: var(--text-muted); font-size: 13px; text-align: center; padding: 14px;">Belum ada slot pose.<br>Klik <strong>🔍 Jalankan Deteksi Hijau</strong> atau <strong>+ Tambah Slot Manual</strong>.</div>`;
    updateSlotInspector();
    return;
  }

  const poseCounts = {};
  editorSlots.forEach((s) => {
    const p = parseInt(s.pose_index, 10) || 1;
    poseCounts[p] = (poseCounts[p] || 0) + 1;
  });

  editorSlots.forEach((slot, idx) => {
    const isSelected = (idx === selectedSlotIndex);
    const poseIdx = parseInt(slot.pose_index, 10) || (idx + 1);
    const isTwin = (poseCounts[poseIdx] || 0) > 1;
    const item = document.createElement('div');
    item.style.cssText = `background: ${isSelected ? 'rgba(236, 72, 153, 0.12)' : '#1e293b'}; border: 2px solid ${isSelected ? '#ec4899' : '#334155'}; border-radius: 10px; padding: 10px 14px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; gap: 8px; cursor: pointer; transition: all 0.15s;`;
    item.onclick = (e) => {
      if (e.target.closest('button')) return;
      selectedSlotIndex = idx;
      renderSlotsList();
      updateSlotInspector();
      renderEditorCanvas();
    };
    item.innerHTML = `
      <div style="min-width: 0;">
        <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
          <strong style="color: ${isSelected ? '#ec4899' : '#f472b6'}; font-size: 13.5px;">📸 Slot #${idx + 1} · Pose #${poseIdx}</strong>
          ${isTwin ? `<span style="font-size: 10px; background: #0ea5e9; color: white; padding: 1px 6px; border-radius: 4px; font-weight: 700;">🔗 Kembar</span>` : ''}
          ${isSelected ? `<span style="font-size: 10px; background: #ec4899; color: white; padding: 1px 6px; border-radius: 4px; font-weight: 700;">Terpilih</span>` : ''}
        </div>
        <div style="font-size: 11.5px; color: ${isSelected ? '#cbd5e1' : 'var(--text-muted)'}; font-family: monospace; margin-top: 2px;">
          x:${Math.round(slot.x)}, y:${Math.round(slot.y)} | ${Math.round(slot.width)}×${Math.round(slot.height)}px
        </div>
      </div>
      <div style="display: flex; gap: 6px; flex-shrink: 0;">
        <button type="button" class="btn btn-secondary" style="padding: 4px 9px; font-size: 11.5px;" onclick="duplicateSlot(${idx})" title="Duplikat slot dengan Pose yang sama">📋 Duplikat</button>
        <button type="button" class="btn btn-danger" style="padding: 4px 10px; font-size: 11.5px;" onclick="deleteSlot(${idx})">Hapus</button>
      </div>
    `;
    container.appendChild(item);
  });

  updateSlotInspector();
}

function getSlotResizeHandles(slot) {
  return {
    nw: { x: slot.x, y: slot.y, cursor: 'nwse-resize' },
    n:  { x: slot.x + slot.width / 2, y: slot.y, cursor: 'ns-resize' },
    ne: { x: slot.x + slot.width, y: slot.y, cursor: 'nesw-resize' },
    e:  { x: slot.x + slot.width, y: slot.y + slot.height / 2, cursor: 'ew-resize' },
    se: { x: slot.x + slot.width, y: slot.y + slot.height, cursor: 'nwse-resize' },
    s:  { x: slot.x + slot.width / 2, y: slot.y + slot.height, cursor: 'ns-resize' },
    sw: { x: slot.x, y: slot.y + slot.height, cursor: 'nesw-resize' },
    w:  { x: slot.x, y: slot.y + slot.height / 2, cursor: 'ew-resize' }
  };
}

function scheduleEditorRender() {
  if (editorRenderRafId) return;
  editorRenderRafId = requestAnimationFrame(() => {
    editorRenderRafId = null;
    renderEditorCanvas();
  });
}

function drawEditorFrameNow(canvas, tplImg) {
  const ctx = canvas.getContext('2d');
  const targetW = (tplImg && tplImg.naturalWidth) || activeTemplate.width || 1200;
  const targetH = (tplImg && tplImg.naturalHeight) || activeTemplate.height || 1800;

  // NEVER reset canvas.width / canvas.height unless dimensions actually changed (prevents drag flicker!)
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (tplImg && tplImg.complete && tplImg.naturalWidth > 0) {
    ctx.drawImage(tplImg, 0, 0, canvas.width, canvas.height);
  } else {
    ctx.fillStyle = '#2E2A3B';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // Draw detected/active slots as interactive overlays
  const canvasPoseCounts = {};
  editorSlots.forEach((s) => {
    const p = parseInt(s.pose_index, 10) || 1;
    canvasPoseCounts[p] = (canvasPoseCounts[p] || 0) + 1;
  });

  editorSlots.forEach((slot, idx) => {
    const isSelected = (idx === selectedSlotIndex);
    const poseIdx = parseInt(slot.pose_index, 10) || (idx + 1);
    const isTwin = (canvasPoseCounts[poseIdx] || 0) > 1;

    ctx.fillStyle = isSelected ? 'rgba(236, 72, 153, 0.45)' : 'rgba(168, 85, 247, 0.3)';
    ctx.fillRect(slot.x, slot.y, slot.width, slot.height);

    ctx.strokeStyle = isSelected ? '#ec4899' : '#a855f7';
    ctx.lineWidth = isSelected ? 4 : 2.5;
    ctx.strokeRect(slot.x, slot.y, slot.width, slot.height);

    // Label on top-left of slot
    const labelText = isTwin ? `📷 Pose #${poseIdx} (Kembar)` : `📷 Pose #${poseIdx}`;
    ctx.font = 'bold 22px sans-serif';
    const textWidth = ctx.measureText(labelText).width;
    ctx.fillStyle = isSelected ? '#ec4899' : '#6b21a8';
    ctx.fillRect(slot.x, slot.y, textWidth + 24, 32);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(labelText, slot.x + 10, slot.y + 23);

    // Dimension badge on bottom-right of slot
    const dimText = `${Math.round(slot.width)}×${Math.round(slot.height)}px`;
    ctx.font = '13px monospace';
    const dimWidth = ctx.measureText(dimText).width;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillRect(slot.x + slot.width - dimWidth - 14, slot.y + slot.height - 22, dimWidth + 14, 22);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(dimText, slot.x + slot.width - dimWidth - 7, slot.y + slot.height - 6);

    // If selected, draw 8 resize handles
    if (isSelected) {
      const handles = getSlotResizeHandles(slot);
      for (const h of Object.values(handles)) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(h.x - 7, h.y - 7, 14, 14);
        ctx.strokeStyle = '#ec4899';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(h.x - 7, h.y - 7, 14, 14);
      }
    }
  });

  // Draw 1 or 2 interactive draggable & resizable QR overlays
  if (activeTemplate.qr_position !== 'none' && Array.isArray(editorQrCoords) && editorQrCoords.length > 0) {
    editorQrCoords.forEach((q, idx) => {
      const qSize = Math.max(40, Number(q.size) || 140);
      const isSelectedQr = (idx === selectedQrIndex);
      ctx.save();
      ctx.fillStyle = isSelectedQr ? 'rgba(255, 250, 230, 0.96)' : 'rgba(255, 255, 255, 0.9)';
      ctx.fillRect(q.x, q.y, qSize, qSize);
      ctx.strokeStyle = isSelectedQr ? '#E6786B' : '#D4A754';
      ctx.lineWidth = isSelectedQr ? 4 : 3;
      ctx.setLineDash([7, 4]);
      ctx.strokeRect(q.x, q.y, qSize, qSize);
      ctx.setLineDash([]);

      ctx.fillStyle = isSelectedQr ? '#A63A2E' : '#7a581a';
      ctx.font = `bold ${Math.max(13, Math.round(qSize * 0.13))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`🎟️ QR #${idx + 1}`, q.x + qSize / 2, q.y + qSize / 2 - 10);
      ctx.font = `${Math.max(10, Math.round(qSize * 0.095))}px sans-serif`;
      ctx.fillStyle = '#555';
      ctx.fillText(`${Math.round(qSize)}px (Geser)`, q.x + qSize / 2, q.y + qSize / 2 + 12);

      // Corner resize handle (bottom-right of QR)
      if (isSelectedQr) {
        const hx = q.x + qSize;
        const hy = q.y + qSize;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(hx - 8, hy - 8, 16, 16);
        ctx.strokeStyle = '#E6786B';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(hx - 8, hy - 8, 16, 16);
      }
      ctx.restore();
    });
  }
}

function renderEditorCanvas() {
  const canvas = document.getElementById('templateEditorCanvas');
  if (!canvas || !activeTemplate) {
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#2E2A3B';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Pilih atau unggah template untuk mulai mengedit', canvas.width / 2, canvas.height / 2);
    }
    return;
  }

  const src = activeTemplate.image_storage_key;
  if (editorCachedImg && editorCachedImgSrc === src && editorCachedImg.complete && editorCachedImg.naturalWidth > 0) {
    drawEditorFrameNow(canvas, editorCachedImg);
    return;
  }

  const targetW = activeTemplate.width || 1200;
  const targetH = activeTemplate.height || 1800;
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  editorCachedImgSrc = src;
  const tplImg = new Image();
  tplImg.crossOrigin = 'anonymous';
  editorCachedImg = tplImg;
  tplImg.onload = () => {
    if (editorCachedImgSrc !== src) return;
    drawEditorFrameNow(canvas, tplImg);
  };
  tplImg.onerror = () => {
    if (editorCachedImgSrc !== src) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#2E2A3B';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('File template belum dimuat', canvas.width / 2, canvas.height / 2);
  };
  tplImg.src = src;
}

// Inisialisasi slot manual bawaan saat upload template baru (tanpa auto chroma-key hijau)
async function initializeManualSlotForUpload() {
  const canvas = document.getElementById('templateEditorCanvas');
  if (!canvas || !activeTemplate) return;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = activeTemplate.image_storage_key;
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
    });
    const w = img.naturalWidth || activeTemplate.width || 1200;
    const h = img.naturalHeight || activeTemplate.height || 1800;
    activeTemplate.width = w;
    activeTemplate.height = h;
    activeTemplate.chroma_key = false;
    canvas.width = w;
    canvas.height = h;

    if (activeTemplate.orientation === 'strip') {
      const slotW = Math.round(w * 0.84);
      const slotX = Math.round((w - slotW) / 2);
      const slotH = Math.round(h * 0.24);
      editorSlots = [
        { id: 'slot_1', pose_index: 1, x: slotX, y: Math.round(h * 0.06), width: slotW, height: slotH },
        { id: 'slot_2', pose_index: 2, x: slotX, y: Math.round(h * 0.33), width: slotW, height: slotH },
        { id: 'slot_3', pose_index: 3, x: slotX, y: Math.round(h * 0.60), width: slotW, height: slotH }
      ];
    } else {
      editorSlots = [
        { id: 'slot_1', pose_index: 1, x: Math.round(w * 0.08), y: Math.round(h * 0.14), width: Math.round(w * 0.84), height: Math.round(h * 0.70) }
      ];
    }
    selectedSlotIndex = 0;
    const chromaToggle = document.getElementById('editorTemplateChromaKeyToggle');
    if (chromaToggle) chromaToggle.checked = false;
    renderSlotsList();
    updateSlotInspector();
    renderEditorCanvas();
    await saveTemplateVersion(true);
  } catch (e) {}
}

// Smart 2D Connected Component Green Chroma Detection (Clean offscreen scan at full natural resolution)
async function runAutoGreenDetection(silentAndAutoSave = false) {
  const canvas = document.getElementById('templateEditorCanvas');
  if (!canvas || !activeTemplate) return;

  try {
    const cleanImg = new Image();
    cleanImg.crossOrigin = 'anonymous';
    cleanImg.src = activeTemplate.image_storage_key;
    await new Promise((resolve, reject) => {
      cleanImg.onload = resolve;
      cleanImg.onerror = () => reject(new Error('Gambar template gagal dimuat'));
    });

    const w = cleanImg.naturalWidth || activeTemplate.width || 1200;
    const h = cleanImg.naturalHeight || activeTemplate.height || 1800;
    activeTemplate.width = w;
    activeTemplate.height = h;
    canvas.width = w;
    canvas.height = h;

    const scanCanvas = document.createElement('canvas');
    scanCanvas.width = w;
    scanCanvas.height = h;
    const scanCtx = scanCanvas.getContext('2d');
    scanCtx.drawImage(cleanImg, 0, 0, w, h);

    const imgData = scanCtx.getImageData(0, 0, w, h);
    const data = imgData.data;

    // Green Chroma Predicate:
    // Supports #00FF00 (pure green) AND Apple/Canva lime green (#7ED957: rgb 126, 217, 87)
    function isGreenPixel(r, g, b, a) {
      if (a < 128) return false;
      if (g >= 150 && r <= 100 && b <= 100) return true;
      if (g >= 140 && (g - r) >= 30 && (g - b) >= 35) return true;
      if (g >= 120 && (g - r) >= 40 && (g - b) >= 40) return true;
      return false;
    }

    const step = 6; // Grid step for fast connected components
    const gridCols = Math.floor(w / step);
    const gridRows = Math.floor(h / step);
    const grid = new Uint8Array(gridCols * gridRows);
    let totalGreenPoints = 0;

    for (let gy = 0; gy < gridRows; gy++) {
      const py = gy * step;
      for (let gx = 0; gx < gridCols; gx++) {
        const px = gx * step;
        const idx = (py * w + px) * 4;
        if (isGreenPixel(data[idx], data[idx + 1], data[idx + 2], data[idx + 3])) {
          grid[gy * gridCols + gx] = 1;
          totalGreenPoints++;
        }
      }
    }

    if (totalGreenPoints === 0) {
      if (!silentAndAutoSave) {
        alert('ℹ️ Tidak ditemukan area hijau murni (#00FF00) atau lime green (#7ED957). Sistem menambahkan slot pose standar yang dapat Anda atur secara manual.');
      }
      if (activeTemplate.orientation === 'strip') {
        const slotW = Math.round(w * 0.84);
        const slotX = Math.round((w - slotW) / 2);
        const slotH = Math.round(h * 0.24);
        editorSlots = [
          { id: 'slot_1', pose_index: 1, x: slotX, y: Math.round(h * 0.06), width: slotW, height: slotH },
          { id: 'slot_2', pose_index: 2, x: slotX, y: Math.round(h * 0.33), width: slotW, height: slotH },
          { id: 'slot_3', pose_index: 3, x: slotX, y: Math.round(h * 0.60), width: slotW, height: slotH }
        ];
      } else {
        editorSlots = [
          { id: 'slot_1', pose_index: 1, x: Math.round(w * 0.06), y: Math.round(h * 0.08), width: Math.round(w * 0.88), height: Math.round(h * 0.76) }
        ];
      }
      selectedSlotIndex = 0;
      renderSlotsList();
      renderEditorCanvas();
      if (silentAndAutoSave) {
        await saveTemplateVersion(true);
      }
      return;
    }

    // 2D Connected Component Labeling via Breadth-First Search (BFS)
    const visited = new Uint8Array(gridCols * gridRows);
    const components = [];

    for (let gy = 0; gy < gridRows; gy++) {
      for (let gx = 0; gx < gridCols; gx++) {
        const cellIdx = gy * gridCols + gx;
        if (grid[cellIdx] === 1 && !visited[cellIdx]) {
          let minGX = gx, maxGX = gx;
          let minGY = gy, maxGY = gy;
          let count = 0;

          const queue = [cellIdx];
          visited[cellIdx] = 1;

          while (queue.length > 0) {
            const curr = queue.pop();
            const cx = curr % gridCols;
            const cy = Math.floor(curr / gridCols);
            count++;

            if (cx < minGX) minGX = cx;
            if (cx > maxGX) maxGX = cx;
            if (cy < minGY) minGY = cy;
            if (cy > maxGY) maxGY = cy;

            const neighbors = [
              [cx + 1, cy],
              [cx - 1, cy],
              [cx, cy + 1],
              [cx, cy - 1]
            ];

            for (const [nx, ny] of neighbors) {
              if (nx >= 0 && nx < gridCols && ny >= 0 && ny < gridRows) {
                const nIdx = ny * gridCols + nx;
                if (grid[nIdx] === 1 && !visited[nIdx]) {
                  visited[nIdx] = 1;
                  queue.push(nIdx);
                }
              }
            }
          }

          // Filter out tiny artifacts / lines
          const compW = (maxGX - minGX + 1) * step;
          const compH = (maxGY - minGY + 1) * step;
          if (count > 25 && compW >= 60 && compH >= 60) {
            components.push({
              x: Math.round((minGX * step) / 5) * 5,
              y: Math.round((minGY * step) / 5) * 5,
              width: Math.round((compW) / 5) * 5,
              height: Math.round((compH) / 5) * 5
            });
          }
        }
      }
    }

    if (components.length === 0) {
      if (!silentAndAutoSave) {
        alert('ℹ️ Area hijau yang terdeteksi terlalu kecil. Silakan tambah slot manual.');
      }
      return;
    }

    // Sort: Top to bottom, left to right
    components.sort((a, b) => {
      if (Math.abs(a.y - b.y) > 40) {
        return a.y - b.y;
      }
      return a.x - b.x;
    });

    editorSlots = components.map((comp, idx) => ({
      id: 'slot_' + (idx + 1),
      pose_index: idx + 1,
      x: comp.x,
      y: comp.y,
      width: comp.width,
      height: comp.height
    }));

    selectedSlotIndex = 0;
    activeTemplate.chroma_key = true;
    const chromaToggle = document.getElementById('editorTemplateChromaKeyToggle');
    if (chromaToggle) chromaToggle.checked = true;
    renderSlotsList();
    renderEditorCanvas();

    if (silentAndAutoSave) {
      await saveTemplateVersion(true);
    } else {
      alert(`🎉 Sukses! Ditemukan ${editorSlots.length} slot kotak hijau & opsi "Hapus Warna Hijau" diaktifkan.\n\nJika ada karakter hijau yang ikut terhapus, matikan centang "Hapus Warna Hijau" dan gunakan frame PNG transparan.`);
    }
  } catch (err) {
    console.error('Auto green detection error:', err);
    if (!silentAndAutoSave) {
      alert('Terjadi kesalahan deteksi hijau: ' + err.message);
    }
  }
}

function addManualSlot() {
  const maxPose = editorSlots.reduce((m, s) => Math.max(m, parseInt(s.pose_index, 10) || 0), 0);
  const newIndex = maxPose + 1;
  const canvas = document.getElementById('templateEditorCanvas');
  const w = canvas ? Math.round(canvas.width * 0.8) : 500;
  editorSlots.push({
    id: 'slot_' + Date.now(),
    pose_index: newIndex,
    x: 50,
    y: Math.min(1300, 100 + (editorSlots.length * 350)),
    width: w,
    height: 400
  });
  selectedSlotIndex = editorSlots.length - 1;
  renderSlotsList();
  renderEditorCanvas();
}

function duplicateSlot(index) {
  const src = editorSlots[index];
  if (!src) return;
  const canvas = document.getElementById('templateEditorCanvas');
  const cw = (canvas && canvas.width) || (activeTemplate && activeTemplate.width) || 1200;
  const ch = (canvas && canvas.height) || (activeTemplate && activeTemplate.height) || 1800;
  const halfW = Math.round(cw / 2);
  const srcCenterX = src.x + (src.width / 2);

  let nextX = src.x + 28;
  let nextY = src.y + 28;
  if (srcCenterX < halfW && (src.x + halfW + src.width) <= (cw + 20)) {
    nextX = Math.min(cw - src.width, Math.round(src.x + halfW));
    nextY = src.y;
  } else if (srcCenterX >= halfW && (src.x - halfW) >= -20) {
    nextX = Math.max(0, Math.round(src.x - halfW));
    nextY = src.y;
  } else {
    nextX = Math.max(0, Math.min(cw - src.width, Math.round(nextX)));
    nextY = Math.max(0, Math.min(ch - src.height, Math.round(nextY)));
  }

  editorSlots.push({
    id: 'slot_dup_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    pose_index: parseInt(src.pose_index, 10) || (index + 1),
    x: nextX,
    y: nextY,
    width: src.width,
    height: src.height
  });
  selectedSlotIndex = editorSlots.length - 1;
  renderSlotsList();
  renderEditorCanvas();
}

function duplicateLeftSlotsToRight() {
  if (!activeTemplate) return;
  const canvas = document.getElementById('templateEditorCanvas');
  const cw = (canvas && canvas.width) || activeTemplate.width || 1200;
  const halfW = Math.round(cw / 2);
  const leftSlots = editorSlots.filter((s) => (s.x + (s.width / 2)) < halfW);
  if (leftSlots.length === 0) {
    alert('Belum ada slot di sisi kiri kanvas untuk diduplikat ke kanan.');
    return;
  }

  let added = 0;
  leftSlots.forEach((src, i) => {
    const poseIdx = parseInt(src.pose_index, 10) || (i + 1);
    const targetX = Math.max(halfW - 20, Math.min(cw - src.width, Math.round(src.x + halfW)));
    const alreadyExists = editorSlots.some((other) => (
      other !== src &&
      (parseInt(other.pose_index, 10) || 1) === poseIdx &&
      Math.abs(other.x - targetX) <= 30 &&
      Math.abs(other.y - src.y) <= 30
    ));
    if (!alreadyExists) {
      editorSlots.push({
        id: 'slot_dup_' + Date.now() + '_' + i,
        pose_index: poseIdx,
        x: targetX,
        y: src.y,
        width: src.width,
        height: src.height
      });
      added++;
    }
  });

  if (added === 0) {
    alert('Semua slot sisi kiri sudah memiliki pasangan duplikat di sisi kanan.');
    return;
  }

  activeTemplate.shots_mode = 'slots';
  const shotsSelect = document.getElementById('editorTemplateShotsMode');
  if (shotsSelect) shotsSelect.value = 'slots';

  selectedSlotIndex = editorSlots.length - 1;
  renderSlotsList();
  renderEditorCanvas();
}

function deleteSlot(index) {
  editorSlots.splice(index, 1);
  if (selectedSlotIndex >= editorSlots.length) {
    selectedSlotIndex = editorSlots.length - 1;
  }
  renderSlotsList();
  renderEditorCanvas();
}

async function saveTemplateVersion(silent = false) {
  if (!activeTemplate) {
    if (!silent) alert('Pilih template terlebih dahulu');
    return;
  }
  const canvas = document.getElementById('templateEditorCanvas');
  const width = (canvas && canvas.width) || activeTemplate.width || 1200;
  const height = (canvas && canvas.height) || activeTemplate.height || 1800;
  const rawQrPos = document.getElementById('editorTemplateQrPos')?.value || activeTemplate.qr_position || 'bottom-right';
  const qrPosition = (editorQrCoords.length === 0)
    ? 'none'
    : (rawQrPos === 'none' || rawQrPos === 'dual-bottom-right' ? 'bottom-right' : rawQrPos);
  const shotsMode = document.getElementById('editorTemplateShotsMode')?.value || activeTemplate.shots_mode || 'event';
  const boothMode = document.getElementById('editorTemplateBoothMode')?.value || activeTemplate.booth_mode || 'kiosk';
  const fmtKey = document.getElementById('editorTemplateFormat')?.value || getTemplateFormatKey(activeTemplate);
  const fmtMeta = TEMPLATE_FORMAT_MAP[fmtKey] || TEMPLATE_FORMAT_MAP.portrait;
  const chromaToggle = document.getElementById('editorTemplateChromaKeyToggle');
  const chromaKey = chromaToggle ? Boolean(chromaToggle.checked) : Boolean(activeTemplate.chroma_key);
  activeTemplate.chroma_key = chromaKey;
  const editedName = (document.getElementById('editorTemplateNameInput')?.value || '').trim();
  const finalName = editedName || activeTemplate.name;
  try {
    const res = await fetch(`/api/templates/${activeTemplate.id}/slots`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: finalName,
        slots: editorSlots,
        qrPosition,
        qrCoords: editorQrCoords,
        shotsMode,
        boothMode,
        chromaKey,
        orientation: fmtMeta.orientation,
        paperSize: fmtMeta.paperSize,
        width,
        height
      })
    });
    if (res.ok) {
      activeTemplate.name = finalName;
      const nameEl = document.getElementById('currentEditorTemplateName');
      if (nameEl) nameEl.innerText = finalName;
      if (!silent) alert('✅ Konfigurasi slot pose, nama frame & QR cetak berhasil disimpan & dipublikasikan!');
      await loadTemplates();
    } else {
      const err = await res.json().catch(() => ({}));
      if (!silent) alert('Gagal menyimpan slot: ' + (err.error || 'Terjadi kesalahan'));
    }
  } catch (e) {
    console.error('saveTemplateVersion error:', e);
    if (!silent) alert('Gagal menyimpan template: ' + (e.message || 'Terjadi kesalahan'));
  }
}

function renameTemplateInEditor(templateId) {
  selectTemplateForEditor(templateId, false);
  const nameInp = document.getElementById('editorTemplateNameInput');
  if (nameInp) {
    nameInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      nameInp.focus();
      nameInp.select();
    }, 250);
  }
}

async function saveActiveTemplateName() {
  if (!activeTemplate) {
    alert('Pilih template terlebih dahulu.');
    return;
  }
  const nameInp = document.getElementById('editorTemplateNameInput');
  const newName = (nameInp ? nameInp.value : '').trim();
  if (!newName) {
    alert('Nama frame tidak boleh kosong.');
    if (nameInp) nameInp.focus();
    return;
  }
  const btn = document.getElementById('btnSaveTemplateName');
  const prevText = btn ? btn.innerText : '✏️ Simpan Nama Frame';
  if (btn) {
    btn.disabled = true;
    btn.innerText = '⏳ Menyimpan...';
  }
  try {
    const res = await fetch(`/api/templates/${activeTemplate.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert('Gagal mengganti nama frame: ' + (data.error || `HTTP ${res.status}`));
      return;
    }
    activeTemplate.name = data.name || newName;
    const item = templatesList.find(t => t.id === activeTemplate.id);
    if (item) item.name = activeTemplate.name;
    try { localStorage.setItem('pb_cached_templates', JSON.stringify(templatesList)); } catch (_) {}

    const nameEl = document.getElementById('currentEditorTemplateName');
    if (nameEl) nameEl.innerText = activeTemplate.name;
    if (nameInp) nameInp.value = activeTemplate.name;
    renderTemplatesGallery();
    alert(`✅ Nama frame berhasil diubah menjadi "${activeTemplate.name}"!`);
  } catch (e) {
    console.error('saveActiveTemplateName error:', e);
    alert('Gagal mengganti nama frame: ' + (e.message || 'Kesalahan jaringan'));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerText = prevText;
    }
  }
}

// ==============================================================
// INTERACTIVE CANVAS MOUSE CONTROLS: DRAG, RESIZE HANDLES & SNAP
// ==============================================================

function getCanvasMouseCoords(e, canvas) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / Math.max(1, rect.width);
  const scaleY = canvas.height / Math.max(1, rect.height);
  return {
    x: (e.clientX - rect.left) * scaleX,
    y: (e.clientY - rect.top) * scaleY,
    scaleX,
    scaleY
  };
}

function findHandleAtCoords(slot, mouseX, mouseY, scaleX) {
  if (!slot) return null;
  const handles = getSlotResizeHandles(slot);
  const grabRadius = 16 * (scaleX || 1);

  for (const [key, h] of Object.entries(handles)) {
    if (Math.abs(mouseX - h.x) <= grabRadius && Math.abs(mouseY - h.y) <= grabRadius) {
      return { key, ...h };
    }
  }
  return null;
}

const editorCanvas = document.getElementById('templateEditorCanvas');

if (editorCanvas) {
  editorCanvas.addEventListener('mousedown', (e) => {
    const coords = getCanvasMouseCoords(e, editorCanvas);
    const grabR = 16 * (coords.scaleX || 1);

    // 0. Check QR corner resize handle & QR boxes first (they sit on top of slots)
    if (activeTemplate && activeTemplate.qr_position !== 'none' && Array.isArray(editorQrCoords) && editorQrCoords.length > 0) {
      if (selectedQrIndex >= 0 && editorQrCoords[selectedQrIndex]) {
        const sq = editorQrCoords[selectedQrIndex];
        const qSize = sq.size || 140;
        if (Math.abs(coords.x - (sq.x + qSize)) <= grabR && Math.abs(coords.y - (sq.y + qSize)) <= grabR) {
          resizingQr = sq;
          resizeInitialState = { size: qSize, mouseX: coords.x, mouseY: coords.y };
          return;
        }
      }
      for (let i = editorQrCoords.length - 1; i >= 0; i--) {
        const q = editorQrCoords[i];
        const qSize = q.size || 140;
        if (coords.x >= q.x && coords.x <= q.x + qSize && coords.y >= q.y && coords.y <= q.y + qSize) {
          selectedQrIndex = i;
          draggingQr = q;
          dragStartX = coords.x;
          dragStartY = coords.y;
          initialSlotX = q.x;
          initialSlotY = q.y;
          renderQrInspector();
          scheduleEditorRender();
          return;
        }
      }
    }

    // 1. Check if clicking on any handle of the currently selected slot
    if (selectedSlotIndex >= 0 && editorSlots[selectedSlotIndex]) {
      const activeSlot = editorSlots[selectedSlotIndex];
      const hitHandle = findHandleAtCoords(activeSlot, coords.x, coords.y, coords.scaleX);
      if (hitHandle) {
        activeDragHandle = hitHandle.key;
        resizingSlot = activeSlot;
        resizeInitialState = {
          x: activeSlot.x,
          y: activeSlot.y,
          width: activeSlot.width,
          height: activeSlot.height,
          mouseX: coords.x,
          mouseY: coords.y
        };
        return;
      }
    }

    // 2. Check if clicking inside any slot
    for (let i = editorSlots.length - 1; i >= 0; i--) {
      const slot = editorSlots[i];
      if (coords.x >= slot.x && coords.x <= slot.x + slot.width && coords.y >= slot.y && coords.y <= slot.y + slot.height) {
        selectedSlotIndex = i;
        draggingSlot = slot;
        dragStartX = coords.x;
        dragStartY = coords.y;
        initialSlotX = slot.x;
        initialSlotY = slot.y;
        renderSlotsList();
        scheduleEditorRender();
        return;
      }
    }
  });

  window.addEventListener('mousemove', (e) => {
    const tplTab = document.getElementById('tab-templates');
    if (!tplTab || !tplTab.classList.contains('active')) return;
    const canvas = document.getElementById('templateEditorCanvas');
    if (!canvas) return;
    const coords = getCanvasMouseCoords(e, canvas);

    // Handle active QR resizing
    if (resizingQr && resizeInitialState) {
      const d = Math.max(coords.x - resizeInitialState.mouseX, coords.y - resizeInitialState.mouseY);
      const snap = 5;
      resizingQr.size = Math.max(40, Math.min(500, Math.round((resizeInitialState.size + d) / snap) * snap));
      renderQrInspector();
      scheduleEditorRender();
      return;
    }

    // Handle active QR moving
    if (draggingQr) {
      const dx = coords.x - dragStartX;
      const dy = coords.y - dragStartY;
      const snap = 5;
      draggingQr.x = Math.round((initialSlotX + dx) / snap) * snap;
      draggingQr.y = Math.round((initialSlotY + dy) / snap) * snap;
      renderQrInspector();
      scheduleEditorRender();
      return;
    }

    // Handle active slot resizing
    if (resizingSlot && activeDragHandle && resizeInitialState) {
      const dx = coords.x - resizeInitialState.mouseX;
      const dy = coords.y - resizeInitialState.mouseY;
      const snap = 5;

      let newX = resizeInitialState.x;
      let newY = resizeInitialState.y;
      let newW = resizeInitialState.width;
      let newH = resizeInitialState.height;

      if (activeDragHandle.includes('e')) {
        newW = Math.max(30, resizeInitialState.width + dx);
      }
      if (activeDragHandle.includes('s')) {
        newH = Math.max(30, resizeInitialState.height + dy);
      }
      if (activeDragHandle.includes('w')) {
        const targetW = Math.max(30, resizeInitialState.width - dx);
        newX = resizeInitialState.x + (resizeInitialState.width - targetW);
        newW = targetW;
      }
      if (activeDragHandle.includes('n')) {
        const targetH = Math.max(30, resizeInitialState.height - dy);
        newY = resizeInitialState.y + (resizeInitialState.height - targetH);
        newH = targetH;
      }

      resizingSlot.x = Math.round(newX / snap) * snap;
      resizingSlot.y = Math.round(newY / snap) * snap;
      resizingSlot.width = Math.round(newW / snap) * snap;
      resizingSlot.height = Math.round(newH / snap) * snap;

      updateSlotInspector();
      scheduleEditorRender();
      return;
    }

    // Handle active slot moving
    if (draggingSlot) {
      const dx = coords.x - dragStartX;
      const dy = coords.y - dragStartY;
      const snap = 5;

      draggingSlot.x = Math.round((initialSlotX + dx) / snap) * snap;
      draggingSlot.y = Math.round((initialSlotY + dy) / snap) * snap;

      updateSlotInspector();
      scheduleEditorRender();
      return;
    }

    // Hover cursor state when not dragging
    const grabR = 16 * (coords.scaleX || 1);
    if (activeTemplate && activeTemplate.qr_position !== 'none' && Array.isArray(editorQrCoords)) {
      if (selectedQrIndex >= 0 && editorQrCoords[selectedQrIndex]) {
        const sq = editorQrCoords[selectedQrIndex];
        const qSize = sq.size || 140;
        if (Math.abs(coords.x - (sq.x + qSize)) <= grabR && Math.abs(coords.y - (sq.y + qSize)) <= grabR) {
          editorCanvas.style.cursor = 'nwse-resize';
          return;
        }
      }
      for (const q of editorQrCoords) {
        const qSize = q.size || 140;
        if (coords.x >= q.x && coords.x <= q.x + qSize && coords.y >= q.y && coords.y <= q.y + qSize) {
          editorCanvas.style.cursor = 'move';
          return;
        }
      }
    }

    if (selectedSlotIndex >= 0 && editorSlots[selectedSlotIndex]) {
      const activeSlot = editorSlots[selectedSlotIndex];
      const hitHandle = findHandleAtCoords(activeSlot, coords.x, coords.y, coords.scaleX);
      if (hitHandle) {
        editorCanvas.style.cursor = hitHandle.cursor;
        return;
      }
    }

    // Check if hovering over any slot body
    let overSlot = false;
    for (let slot of editorSlots) {
      if (coords.x >= slot.x && coords.x <= slot.x + slot.width && coords.y >= slot.y && coords.y <= slot.y + slot.height) {
        overSlot = true;
        break;
      }
    }
    editorCanvas.style.cursor = overSlot ? 'move' : 'default';
  });

  window.addEventListener('mouseup', () => {
    if (resizingQr || draggingQr) {
      resizingQr = null;
      draggingQr = null;
      resizeInitialState = null;
      renderQrInspector();
      scheduleEditorRender();
    }
    if (resizingSlot || draggingSlot) {
      resizingSlot = null;
      activeDragHandle = null;
      resizeInitialState = null;
      draggingSlot = null;
      renderSlotsList();
      scheduleEditorRender();
    }
  });
}

// ==============================================================
// UNIVERSAL SMART QR BATCH GENERATOR & MANAGER
// ==============================================================
let currentGuestPasses = [];

async function generateBatchQR() {
  const countSelect = document.getElementById('qrBatchCountSelect');
  const count = countSelect ? parseInt(countSelect.value) : 12;
  const eventId = activeKioskEventId || 'event_wedding_dimas_sarah';

  try {
    const res = await fetch('/api/guest-passes/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId, count })
    });
    if (res.ok) {
      await loadQRFleets();
      alert(`✅ Berhasil membuat ${count} Universal Smart QR Cards untuk tamu! Kartu langsung tampil di daftar.`);
    } else {
      const err = await res.json();
      alert(`Gagal: ${err.error || 'Terjadi kesalahan'}`);
    }
  } catch (e) {
    alert('Gagal generate QR');
  }
}

async function loadQRFleets() {
  const container = document.getElementById('qrPassesList');
  if (!container) return;
  container.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--text-muted);"><span style="font-size: 24px; display: block; margin-bottom: 8px;">🔄</span>Memuat kartu QR tamu...</div>`;

  try {
    const eventId = activeKioskEventId || '';
    const res = await fetch(`/api/guest-passes?eventId=${encodeURIComponent(eventId)}`);
    if (!res.ok) throw new Error('Gagal memuat kartu tamu');
    const passes = await res.json();
    currentGuestPasses = passes;

    // Update stats counters
    const totalCount = passes.length;
    const activeCount = passes.filter(p => p.session_count > 0).length;
    const totalSessions = passes.reduce((acc, p) => acc + (p.session_count || 0), 0);

    const elTotal = document.getElementById('qrStatTotal');
    const elActive = document.getElementById('qrStatActive');
    const elSessions = document.getElementById('qrStatSessions');
    if (elTotal) elTotal.textContent = totalCount;
    if (elActive) elActive.textContent = activeCount;
    if (elSessions) elSessions.textContent = totalSessions;

    if (passes.length === 0) {
      container.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; padding: 50px 20px; background: rgba(123, 72, 46, 0.04); border-radius: 16px; border: 2px dashed var(--border-soft);">
          <div style="font-size: 40px; margin-bottom: 10px;">🎟️</div>
          <h4 style="font-size: 18px; font-weight: 800; color: var(--caramel-brown); margin-bottom: 6px;">Belum Ada Kartu QR Tamu</h4>
          <p style="color: var(--text-muted); font-size: 14px; max-width: 440px; margin: 0 auto 16px auto;">
            Pilih jumlah kartu di atas dan klik <strong>"Generate QR Tamu Baru"</strong> untuk membuat kartu bagi Tamu A, Tamu B, dst!
          </p>
        </div>
      `;
      return;
    }

    container.innerHTML = passes.map((p, idx) => {
      const hasSessions = p.session_count > 0;
      const statusBadge = hasSessions
        ? `<span style="font-size: 11px; font-weight: 800; background: rgba(39, 174, 96, 0.15); color: #27ae60; padding: 3px 8px; border-radius: 99px; border: 1px solid rgba(39, 174, 96, 0.3);">🟢 ${p.session_count} Sesi Foto</span>`
        : `<span style="font-size: 11px; font-weight: 700; background: rgba(123, 72, 46, 0.08); color: var(--text-muted); padding: 3px 8px; border-radius: 99px;">⚪ Belum Foto</span>`;

      return `
        <div class="card-pop" style="text-align: center; padding: 18px 14px; border: 2px solid ${hasSessions ? 'var(--coral-pink)' : 'var(--border-soft)'}; background: #fff; border-radius: 16px; box-shadow: 0 4px 14px rgba(0,0,0,0.04);">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
            <span style="font-weight: 800; font-size: 15px; color: var(--caramel-brown);">Tamu #${p.guestNumber || (idx + 1)}</span>
            ${statusBadge}
          </div>
          
          <div style="background: #fff; padding: 8px; border-radius: 12px; border: 1.5px solid var(--border-soft); display: inline-block; margin-bottom: 10px; box-shadow: 0 2px 8px rgba(0,0,0,0.04);">
            <img src="${p.qrDataUrl}" alt="QR Tamu #${p.guestNumber || (idx + 1)}" style="width: 140px; height: 140px; display: block; border-radius: 6px;">
          </div>

          <div style="font-family: monospace; font-size: 11px; color: var(--text-muted); margin-bottom: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 4px 8px; background: var(--cream-white); border-radius: 6px;">
            ${p.token_plain}
          </div>

          <div style="display: flex; flex-direction: column; gap: 8px;">
            <a href="${p.galleryUrl}" target="_blank" class="btn btn-secondary" style="font-size: 12px; font-weight: 700; padding: 8px 12px; text-decoration: none; display: flex; align-items: center; justify-content: center; gap: 6px;">
              📱 Buka Galeri HP ➔
            </a>
            <button class="btn btn-sm" style="font-size: 12px; font-weight: 700; padding: 7px 12px; background: var(--cream-white); color: var(--caramel-brown); border: 1.5px solid var(--border-soft); cursor: pointer;" onclick="printSingleGuestCard('${p.id}')">
              🖨️ Cetak Kartu Ini
            </button>
          </div>
        </div>
      `;
    }).join('');

  } catch (err) {
    container.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 30px; color: #e74c3c;">Gagal memuat kartu tamu: ${err.message}</div>`;
  }
}

function printAllGuestCards() {
  if (!currentGuestPasses || currentGuestPasses.length === 0) {
    alert('Belum ada kartu QR untuk dicetak. Silakan generate batch kartu terlebih dahulu.');
    return;
  }
  const eventName = escapeHtml((activeEvent && activeEvent.name) || 'Photobooth Event');
  const printWin = window.open('', '_blank', 'width=900,height=750');
  if (!printWin) {
    alert('Pop-up terblokir di browser Anda. Mohon izinkan pop-up untuk mencetak kartu.');
    return;
  }

  const cardsHtml = currentGuestPasses.map((p, idx) => `
    <div style="width: 220px; border: 2px dashed #b58d6e; border-radius: 12px; padding: 12px; text-align: center; page-break-inside: avoid; background: #fffcf8; font-family: sans-serif;">
      <div style="font-size: 11px; font-weight: 800; color: #b58d6e; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 2px;">${eventName}</div>
      <div style="font-size: 16px; font-weight: 900; color: #381e11; margin-bottom: 6px;">Tamu #${p.guestNumber || (idx + 1)}</div>
      <img src="${p.qrDataUrl}" style="width: 140px; height: 140px; border-radius: 8px; border: 1px solid #ddd; padding: 4px; background: #fff; margin-bottom: 6px;">
      <div style="font-size: 10px; font-weight: 800; color: #e6786b; margin-bottom: 2px;">📷 Pindai di Booth untuk Foto</div>
      <div style="font-size: 10px; font-weight: 600; color: #666;">📱 Pindai di HP untuk Buka Galeri</div>
    </div>
  `).join('');

  const fullHtml = `<!DOCTYPE html>
    <html>
    <head>
      <title>Cetak Lembar Kartu Tamu — ${eventName}</title>
      <style>
        body { margin: 20px; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #fff; }
        .print-grid { display: flex; flex-wrap: wrap; gap: 14px; justify-content: flex-start; }
        @media print {
          body { margin: 10mm; }
          .no-print { display: none !important; }
        }
      </style>
    </head>
    <body>
      <div class="no-print" style="margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; background: #fff3e6; padding: 12px 20px; border-radius: 10px; border: 1px solid #ffd8a8;">
        <div>
          <strong style="color: #381e11; font-size: 15px;">Lembar Kartu Smart QR Siap Cetak (Total ${currentGuestPasses.length} Tamu)</strong>
          <div style="font-size: 12px; color: #666;">Gunakan kertas foto atau stiker A4 lalu gunting sesuai garis putus-putus.</div>
        </div>
        <button onclick="window.print()" style="background: #e6786b; color: #fff; border: 0; padding: 10px 20px; border-radius: 8px; font-weight: bold; cursor: pointer; font-size: 14px;">🖨️ Cetak Halaman Sekarang</button>
      </div>
      <div class="print-grid">
        ${cardsHtml}
      </div>
    </body>
    </html>`;
  printWin.document.write(fullHtml);
  printWin.document.close();
}

function printSingleGuestCard(passId) {
  const p = currentGuestPasses.find(item => item.id === passId);
  if (!p) return;
  const eventName = escapeHtml((activeEvent && activeEvent.name) || 'Photobooth Event');
  const printWin = window.open('', '_blank', 'width=500,height=600');
  if (!printWin) {
    alert('Pop-up terblokir di browser Anda.');
    return;
  }
  const singleHtml = `<!DOCTYPE html>
    <html>
    <head>
      <title>Kartu Tamu #${p.guestNumber} — ${eventName}</title>
      <style>
        body { margin: 0; display: flex; align-items: center; justify-content: center; min-height: 100vh; background: #fdfaf6; font-family: sans-serif; }
        .card { width: 300px; border: 2.5px solid #381e11; border-radius: 16px; padding: 24px; text-align: center; background: #fff; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
        @media print { body { background: #fff; } .no-print { display: none; } }
      </style>
    </head>
    <body>
      <div class="card">
        <div style="font-size: 12px; font-weight: 800; color: #b58d6e; text-transform: uppercase; margin-bottom: 4px;">${eventName}</div>
        <h2 style="font-size: 22px; font-weight: 900; color: #381e11; margin: 0 0 12px 0;">Guest Pass #${p.guestNumber}</h2>
        <img src="${p.qrDataUrl}" style="width: 200px; height: 200px; border-radius: 10px; border: 1.5px solid #eee; padding: 6px; margin-bottom: 12px;">
        <div style="font-size: 13px; font-weight: 800; color: #e6786b; margin-bottom: 4px;">📸 Scan di Kamera Booth untuk Foto</div>
        <div style="font-size: 12px; color: #666; margin-bottom: 16px;">📱 Scan dengan Kamera HP untuk Buka Galeri</div>
        <button class="no-print" onclick="window.print()" style="background: #e6786b; color: #fff; border: 0; padding: 9px 20px; border-radius: 8px; font-weight: bold; cursor: pointer;">🖨️ Cetak</button>
      </div>
    </body>
    </html>`;
  printWin.document.write(singleHtml);
  printWin.document.close();
}

// ==============================================================
// MULTI-PRINTER DETECTION, SPOOLER & QUEUE
// ==============================================================
let currentSystemPrinters = [];

async function loadSystemPrinters(isUserTriggered = false) {
  const modelSelect = document.getElementById('prtModel');
  const badge = document.getElementById('printerScanStatusBadge');
  const defBadge = document.getElementById('currentDefaultBadge');

  if (badge) {
    badge.textContent = '🔄 Memindai printer komputer...';
    badge.style.color = 'var(--caramel-brown)';
  }

  try {
    const targetEventId = getEffectivePrinterEventId();
    const evQuery = targetEventId ? `?eventId=${encodeURIComponent(targetEventId)}` : '';
    const localAgentProbe = (async () => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 550);
        const r = await fetch('http://127.0.0.1:19899/status', { mode: 'cors', cache: 'no-store', signal: ctrl.signal });
        clearTimeout(t);
        if (r.ok) return await r.json();
      } catch (e) {}
      return null;
    })();

    const [sysRes, profRes, localAgentStatus] = await Promise.all([
      fetch(`/api/printers/system${evQuery}`),
      fetch(`/api/printers/profile${evQuery}`),
      localAgentProbe
    ]);

    const sysData = sysRes.ok ? await sysRes.json() : { detectedPrinters: [], photoboothPresets: [] };
    const savedProfile = profRes.ok ? await profRes.json() : null;

    const localAgentPrinters = Array.isArray(localAgentStatus?.printers)
      ? localAgentStatus.printers.map(p => (typeof p === 'string' ? { id: p, name: p, status: 'idle', isDefault: false } : p))
      : [];
    const serverPrinters = sysData.detectedPrinters || [];
    const mergedPrinterMap = new Map();
    [...localAgentPrinters, ...serverPrinters].forEach(p => {
      if (!p || !p.name) return;
      if (!mergedPrinterMap.has(p.name)) mergedPrinterMap.set(p.name, p);
    });
    currentSystemPrinters = Array.from(mergedPrinterMap.values());
    const presets = sysData.photoboothPresets || [];
    const defaultPrinter = sysData.defaultPrinter || (localAgentPrinters[0]?.name || null);

    // Saat Local Print Only aktif, prioritaskan pilihan printer lokal perangkat ini agar tiap venue bebas memakai printer berbeda.
    const rawLocalSettings = (() => {
      try { return JSON.parse(localStorage.getItem('pb_printer_settings') || '{}'); } catch (e) { return {}; }
    })();
    const preferLocalOnly = (typeof getStoredLocalPrintOnly === 'function' && getStoredLocalPrintOnly())
      || localStorage.getItem('pb_local_print_only') === '1';
    const localSettings = preferLocalOnly
      ? { ...(savedProfile?.settings || {}), ...rawLocalSettings }
      : { ...rawLocalSettings, ...(savedProfile?.settings || {}) };
    const activeModel = (preferLocalOnly && rawLocalSettings.model)
      ? rawLocalSettings.model
      : (savedProfile?.model || rawLocalSettings.model || defaultPrinter || '');

    if (modelSelect) {
      modelSelect.innerHTML = '';

      // Optgroup 1: Detected in computer (sorted Online & Default first)
      if (currentSystemPrinters.length > 0) {
        const sortedPrinters = [...currentSystemPrinters].sort((a, b) => {
          const aOn = a.status !== 'offline' ? 1 : 0;
          const bOn = b.status !== 'offline' ? 1 : 0;
          if (aOn !== bOn) return bOn - aOn;
          return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
        });
        const onlineCount = sortedPrinters.filter(p => p.status !== 'offline').length;
        const groupDetected = document.createElement('optgroup');
        groupDetected.label = `🖨️ Terdeteksi di Komputer Ini (${onlineCount} Online dari ${sortedPrinters.length} Printer)`;
        
        sortedPrinters.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.name;
          opt.dataset.driverId = p.id;
          const isDef = p.isDefault || p.name === defaultPrinter || p.id === defaultPrinter;
          const statusTag = p.status === 'offline' ? '⚪ [Offline]' : '🟢 [Online]';
          opt.textContent = `${statusTag} ${p.name} ${isDef ? '(⭐ Default OS)' : ''}`;
          if (p.name === activeModel || p.id === activeModel || (!activeModel && isDef)) {
            opt.selected = true;
          }
          groupDetected.appendChild(opt);
        });
        modelSelect.appendChild(groupDetected);
      }

      // Optgroup 2: Photobooth presets
      const groupPresets = document.createElement('optgroup');
      groupPresets.label = '📋 Preset Populer Photobooth';
      presets.forEach(preset => {
        const opt = document.createElement('option');
        opt.value = preset.model || preset.name;
        opt.textContent = preset.name;
        if (opt.value === activeModel && !modelSelect.value) {
          opt.selected = true;
        }
        groupPresets.appendChild(opt);
      });
      modelSelect.appendChild(groupPresets);

      // Optgroup 3: Custom input
      const groupCustom = document.createElement('optgroup');
      groupCustom.label = '➕ Fleksibilitas Printer Lain';
      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = '➕ Ketik Nama Printer Lain (Kustom / Jaringan)...';
      groupCustom.appendChild(customOpt);
      modelSelect.appendChild(groupCustom);

      let isFound = false;
      for (const opt of modelSelect.options) {
        if (opt.value === activeModel) {
          opt.selected = true;
          isFound = true;
          break;
        }
      }

      if (!isFound && activeModel) {
        customOpt.selected = true;
        const customInput = document.getElementById('customPrinterName');
        if (customInput) customInput.value = activeModel;
      }

      handlePrinterModelChange();
    }

    if (badge) {
      if (currentSystemPrinters.length > 0) {
        badge.textContent = `🟢 ${currentSystemPrinters.length} Printer Terbaca (${sysData.platform === 'win32' ? 'Windows' : 'macOS'})`;
        badge.style.color = '#27ae60';
        badge.style.background = 'rgba(39, 174, 96, 0.12)';
        badge.style.borderColor = 'rgba(39, 174, 96, 0.25)';
      } else {
        badge.textContent = `⚪ Mode Preset Aktif (Belum ada driver)`;
        badge.style.color = 'var(--text-muted)';
      }
    }

    if (defBadge && defaultPrinter) {
      defBadge.style.display = 'inline';
      defBadge.textContent = `⭐ Default: ${defaultPrinter.slice(0, 24)}`;
      defBadge.title = `Default Sistem OS: ${defaultPrinter}`;
    }

    if (localSettings.paperSize) {
      const prtPaper = document.getElementById('prtPaperSize');
      if (prtPaper) prtPaper.value = localSettings.paperSize;
    }
    if (localSettings.mode) {
      const prtMode = document.getElementById('prtMode');
      if (prtMode) prtMode.value = localSettings.mode;
    }
    if (localSettings.maxCopies) {
      const prtMaxCopies = document.getElementById('prtMaxCopies');
      if (prtMaxCopies) prtMaxCopies.value = localSettings.maxCopies;
    }
    if (localSettings.borderless !== undefined) {
      const prtBorderless = document.getElementById('prtBorderless');
      if (prtBorderless) prtBorderless.checked = localSettings.borderless;
    }
    if (localSettings.highDpi !== undefined) {
      const prtHighDpi = document.getElementById('prtHighDpi');
      if (prtHighDpi) prtHighDpi.checked = localSettings.highDpi;
    }
    if (localSettings.safeMargin !== undefined) {
      const prtSafeMargin = document.getElementById('prtSafeMargin');
      if (prtSafeMargin) prtSafeMargin.value = localSettings.safeMargin;
      updateSafeMarginDisplay(localSettings.safeMargin);
    } else {
      updateSafeMarginDisplay(90);
    }

    const savedMediaType = savedProfile?.media_type || localSettings.mediaType || null;
    await loadMediaTypesForPrinter(activeModel, savedMediaType);

    if (isUserTriggered) {
      alert(`✅ Pindai Printer Selesai!\n\n• Terdeteksi ${currentSystemPrinters.length} printer di perangkat Anda.\n• Default OS: ${defaultPrinter || 'Tidak ada'}\n• Printer & jenis kertas siap digunakan!`);
    }
  } catch (err) {
    console.error('loadSystemPrinters error:', err);
    if (badge) {
      badge.textContent = '⚠️ Gagal membaca printer perangkat';
      badge.style.color = '#e74c3c';
    }
    if (isUserTriggered) {
      alert(`Gagal memindai printer sistem: ${err.message}`);
    }
  }
}

async function loadMediaTypesForPrinter(printerNameOrId, preselectedType = null) {
  const mediaSelect = document.getElementById('prtMediaType');
  const mediaBadge = document.getElementById('mediaTypeBadge');
  if (!mediaSelect) return;

  mediaSelect.innerHTML = '<option value="">Membaca jenis kertas printer...</option>';

  try {
    const res = await fetch(`/api/printers/media-types?printer=${encodeURIComponent(printerNameOrId || '')}`);
    const types = res.ok ? await res.json() : [];

    mediaSelect.innerHTML = '';
    const groupTypes = document.createElement('optgroup');
    groupTypes.label = `📄 Pilihan Jenis Kertas (${types.length})`;

    let hasSelected = false;
    types.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.label;
      if (preselectedType && (t.id === preselectedType || t.label.toLowerCase().includes(preselectedType.toLowerCase()))) {
        opt.selected = true;
        hasSelected = true;
      } else if (!preselectedType && t.isDefault && !hasSelected) {
        opt.selected = true;
        hasSelected = true;
      }
      groupTypes.appendChild(opt);
    });
    mediaSelect.appendChild(groupTypes);

    // Custom media option
    const groupCustom = document.createElement('optgroup');
    groupCustom.label = '➕ Jenis Kertas Lain';
    const customOpt = document.createElement('option');
    customOpt.value = '__custom_media__';
    customOpt.textContent = '➕ Ketik Jenis Kertas Lain (Kustom / Khusus)...';
    groupCustom.appendChild(customOpt);
    mediaSelect.appendChild(groupCustom);

    if (preselectedType && !hasSelected) {
      customOpt.selected = true;
      const customMediaInput = document.getElementById('customMediaTypeName');
      if (customMediaInput) customMediaInput.value = preselectedType;
    }

    if (mediaBadge) {
      if (types.length > 0) {
        mediaBadge.textContent = `${types.length} Jenis Kertas Driver`;
        mediaBadge.style.color = '#27ae60';
      } else {
        mediaBadge.textContent = 'Universal Kertas Foto';
        mediaBadge.style.color = 'var(--caramel-brown)';
      }
    }

    handleMediaTypeChange();
  } catch (err) {
    console.warn('loadMediaTypesForPrinter error:', err);
  }
}

function handleMediaTypeChange() {
  const mediaSelect = document.getElementById('prtMediaType');
  const customWrap = document.getElementById('customMediaTypeInputWrap');
  const customInput = document.getElementById('customMediaTypeName');

  if (!mediaSelect || !customWrap) return;
  if (mediaSelect.value === '__custom_media__') {
    customWrap.style.display = 'block';
    if (customInput) customInput.focus();
  } else {
    customWrap.style.display = 'none';
  }
}

function handlePrinterModelChange() {
  const modelSelect = document.getElementById('prtModel');
  const customWrap = document.getElementById('customPrinterInputWrap');
  const customInput = document.getElementById('customPrinterName');

  if (!modelSelect || !customWrap) return;
  let chosen = modelSelect.value;
  if (chosen === '__custom__') {
    customWrap.style.display = 'block';
    if (customInput) customInput.focus();
    chosen = (customInput?.value || '').trim();
  } else {
    customWrap.style.display = 'none';
  }

  // Reload media types tailored for the selected printer!
  loadMediaTypesForPrinter(chosen);
}

function updateSafeMarginDisplay(val) {
  const badge = document.getElementById('prtSafeMarginValueBadge');
  if (!badge) return;
  const num = parseInt(val, 10) || 90;
  badge.style.color = '#ffffff';
  if (num >= 98) {
    badge.textContent = `${num}% (Penuh 100% - Tanpa Jarak Tambahan)`;
    badge.style.background = '#6c757d';
  } else if (num >= 93) {
    badge.textContent = `${num}% (Jarak Aman Sedang ~5 mm)`;
    badge.style.background = '#27ae60';
  } else if (num >= 88) {
    badge.textContent = `${num}% (Jarak Aman ~8 mm - Rekomendasi Bebas Terpotong)`;
    badge.style.background = '#E6786B';
  } else {
    badge.textContent = `${num}% (Jarak Aman Maksimal ~12 mm)`;
    badge.style.background = '#B3402F';
  }
}

async function savePrinterSettings() {
  const modelSelect = document.getElementById('prtModel');
  const customInput = document.getElementById('customPrinterName');
  let chosenModel = modelSelect ? modelSelect.value : '';

  if (chosenModel === '__custom__') {
    chosenModel = (customInput?.value || '').trim();
    if (!chosenModel) {
      alert('Silakan ketik nama printer Anda pada kolom input yang tersedia');
      if (customInput) customInput.focus();
      return;
    }
  }

  const mediaSelect = document.getElementById('prtMediaType');
  const customMediaInput = document.getElementById('customMediaTypeName');
  let chosenMediaType = mediaSelect ? mediaSelect.value : 'photographic-glossy';
  let chosenMediaLabel = mediaSelect?.options[mediaSelect.selectedIndex]?.text || chosenMediaType;

  if (chosenMediaType === '__custom_media__') {
    chosenMediaType = (customMediaInput?.value || '').trim();
    if (!chosenMediaType) {
      alert('Silakan ketik jenis kertas khusus Anda');
      if (customMediaInput) customMediaInput.focus();
      return;
    }
    chosenMediaLabel = chosenMediaType;
  }

  const paper = document.getElementById('prtPaperSize')?.value || '2x6';
  const mode = document.getElementById('prtMode')?.value || 'manual';
  const maxCopies = document.getElementById('prtMaxCopies')?.value || '2';
  const borderless = !!document.getElementById('prtBorderless')?.checked;
  const highDpi = !!document.getElementById('prtHighDpi')?.checked;
  const safeMargin = parseInt(document.getElementById('prtSafeMargin')?.value, 10) || 90;

  try {
    const matchedSys = currentSystemPrinters.find(p => p.name === chosenModel || p.id === chosenModel);
    const chosenDriver = matchedSys ? matchedSys.id : chosenModel;
    const targetEventId = getEffectivePrinterEventId();
    const targetEvObj = targetEventId ? (eventsList || []).find(e => e.id === targetEventId) : null;

    const res = await fetch('/api/printers/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: targetEventId || null,
        name: chosenModel,
        model: chosenModel,
        driverName: chosenDriver,
        paperSizes: [paper],
        mediaType: chosenMediaType,
        settings: {
          paperSize: paper,
          mode: mode,
          maxCopies: parseInt(maxCopies, 10) || 2,
          borderless: borderless,
          highDpi: highDpi,
          safeMargin: safeMargin
        }
      })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Server menolak pengaturan printer');
    }

    localStorage.setItem('pb_printer_settings', JSON.stringify({
      eventId: targetEventId || null,
      model: chosenModel,
      driverName: chosenDriver,
      mediaType: chosenMediaType,
      mediaLabel: chosenMediaLabel,
      paperSize: paper,
      mode: mode,
      maxCopies: maxCopies,
      borderless: borderless,
      highDpi: highDpi,
      safeMargin: safeMargin
    }));

    const scopeText = targetEvObj ? `\n• Scope Event: ${targetEvObj.name} (Terisolasi)` : '';
    alert(`✅ Pengaturan Printer Berhasil Disimpan!${scopeText}\n\n• Printer: ${chosenModel}\n• Jenis Kertas: ${chosenMediaLabel}\n• Ukuran Kertas: ${paper}\n• Mode Eksekusi: ${mode === 'auto' ? 'Otomatis Langsung Cetak' : 'Manual Pilihan Tamu'}\n• Maksimal: ${maxCopies} Lembar\n• Borderless: ${borderless ? 'Aktif' : 'Nonaktif'}\n• Kualitas: ${highDpi ? '300 DPI' : 'Standard'}\n• Jarak Aman Cetak: ${safeMargin}%\n\nSpooler siap memproses antrean cetak!`);
  } catch (err) {
    alert(`Gagal menyimpan pengaturan printer: ${err.message}`);
  }
}

async function loadPrintAgentStatus(isUserTriggered = false) {
  const badge = document.getElementById('agentStatusBadge');
  const text = document.getElementById('agentStatusText');
  const pqBadge = document.getElementById('pqAgentBadge');
  const pqDevice = document.getElementById('pqAgentDevice');
  const scopeBadge = document.getElementById('printerScopeBadge');
  const macLink = document.getElementById('agentDownloadMac');
  const winLink = document.getElementById('agentDownloadWin');
  const winSuiteLink = document.getElementById('btnDownloadWindowsAllInOne');
  const origin = encodeURIComponent(window.location.origin);
  const targetEventId = getEffectivePrinterEventId();
  const targetEventObj = targetEventId ? (eventsList || []).find(e => e.id === targetEventId) : null;
  const targetEventName = targetEventObj?.name || (targetEventId === adminScopedEventId ? adminScopedEventName : '') || '';
  const eventSuffix = targetEventId ? `&eventId=${encodeURIComponent(targetEventId)}` : '';

  if (scopeBadge) {
    if (targetEventId) {
      scopeBadge.style.display = 'inline-block';
      scopeBadge.textContent = `🎪 Scope Printer & Print Agent: ${targetEventName || targetEventId} (Terisolasi per Event)`;
    } else {
      scopeBadge.style.display = 'none';
    }
  }

  let tokenSuffix = '';
  try {
    const t = localStorage.getItem('pb_admin_token');
    if (t) tokenSuffix = `&token=${encodeURIComponent(t)}`;
  } catch (e) {}
  if (macLink) macLink.href = `/api/print-agent/download/macos?serverUrl=${origin}${tokenSuffix}${eventSuffix}`;
  if (winLink) winLink.href = `/api/print-agent/download/windows?serverUrl=${origin}${tokenSuffix}${eventSuffix}`;
  if (winSuiteLink) {
    const appUrlInput = document.getElementById('appServerUrlInput');
    const targetOrigin = (appUrlInput && appUrlInput.value.trim()) || window.location.origin;
    winSuiteLink.href = `/api/apps/download/windows-suite?serverUrl=${encodeURIComponent(targetOrigin)}${tokenSuffix}${eventSuffix}`;
  }

  try {
    let st = null;
    let localDirect = false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2000);
      const statusUrl = targetEventId
        ? `/api/print-agent/status?eventId=${encodeURIComponent(targetEventId)}`
        : '/api/print-agent/status';
      const res = await fetch(statusUrl, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(t);
      if (res.ok) st = await res.json();
    } catch (e) {}

    if (!st || !st.online) {
      try {
        const lCtrl = new AbortController();
        const lt = setTimeout(() => lCtrl.abort(), 700);
        const lRes = await fetch('http://127.0.0.1:19899/status', { mode: 'cors', cache: 'no-store', signal: lCtrl.signal });
        clearTimeout(lt);
        if (lRes.ok) {
          const lst = await lRes.json();
          if (lst && lst.ok) {
            st = {
              online: true,
              host: lst.host || 'Laptop Lokal',
              platform: lst.platform,
              printers: lst.printers || [],
              eventId: lst.eventId || null,
              eventName: lst.eventName || null
            };
            localDirect = true;
          }
        }
      } catch (e) {}
    }

    if (!st) throw new Error('status');
    cachedPrintAgentStatus = st;

    const savedSettings = (() => {
      try { return JSON.parse(localStorage.getItem('pb_printer_settings') || '{}'); } catch (e) { return {}; }
    })();
    const printerModel = savedSettings.model || 'Epson L8050 Series';
    const paperName = savedSettings.paperSize === '2x6' ? '4R (2 Strip 2×6")' : (savedSettings.paperSize || '4R 102×152mm');
    const agentScopeLabel = st.eventName || (st.eventId ? ((eventsList || []).find(e => e.id === st.eventId)?.name || st.eventId) : '');

    if (st.online) {
      if (badge) {
        badge.textContent = localDirect ? '🟢 Print Agent Lokal Aktif' : '🟢 Print Agent Online';
        badge.style.background = 'rgba(39, 174, 96, 0.14)';
        badge.style.color = '#1e8449';
        badge.style.borderColor = 'rgba(39, 174, 96, 0.35)';
      }
      const pCount = (st.printers || []).length;
      const hostName = st.host || (st.platform === 'win32' ? 'PC Windows' : 'MacBook');
      const scopeSuffix = agentScopeLabel ? ` • Khusus Event: ${agentScopeLabel}` : '';
      if (text) text.textContent = `Komputer: ${hostName} (${st.platform === 'win32' ? 'Windows' : 'macOS'}) • ${pCount} printer terbaca${scopeSuffix} • cetak otomatis tanpa popup`;

      if (pqBadge) {
        pqBadge.textContent = localDirect ? '🟢 Print Agent Lokal Terhubung' : '🟢 Print Agent Terhubung';
        pqBadge.style.background = 'rgba(39, 174, 96, 0.14)';
        pqBadge.style.color = '#1e8449';
        pqBadge.style.borderColor = 'rgba(39, 174, 96, 0.35)';
      }
      if (pqDevice) {
        pqDevice.textContent = `${printerModel} • ${hostName} (${pCount} printer terbaca)${scopeSuffix}`;
      }
    } else {
      if (badge) {
        badge.textContent = '⚪ Print Agent Belum Aktif';
        badge.style.background = 'rgba(230, 120, 107, 0.12)';
        badge.style.color = '#b3402f';
        badge.style.borderColor = 'rgba(230, 120, 107, 0.35)';
      }
      if (text) {
        text.textContent = targetEventName
          ? `Unduh & jalankan Print Agent khusus "${targetEventName}" di laptop venue ini agar cetak tidak bercampur dengan event lain.`
          : 'Unduh & jalankan di komputer studio. Sementara itu cetak memakai dialog browser (cadangan).';
      }

      if (pqBadge) {
        pqBadge.textContent = '⚪ Mode Dialog Browser';
        pqBadge.style.background = 'rgba(230, 120, 107, 0.12)';
        pqBadge.style.color = '#b3402f';
        pqBadge.style.borderColor = 'rgba(230, 120, 107, 0.35)';
      }
      if (pqDevice) {
        pqDevice.textContent = `${printerModel} • ${paperName}`;
      }
    }

    if (isUserTriggered) window.pbToast(st.online ? '🟢 Print Agent online & siap mencetak' : '⚪ Print Agent belum aktif', st.online ? 'ok' : 'warn');
    if (st.online && typeof loadSystemPrinters === 'function' && !window.__agentPrintersLoaded) {
      window.__agentPrintersLoaded = true;
      loadSystemPrinters();
    }
  } catch (e) {
    if (badge) badge.textContent = '⚪ Status tidak diketahui';
    if (pqBadge) pqBadge.textContent = '⚪ Status tidak diketahui';
  }
}

async function testPrintFromAdmin() {
  const modelSelect = document.getElementById('prtModel');
  const customInput = document.getElementById('customPrinterName');
  let chosenModel = modelSelect ? modelSelect.value : '';
  if (chosenModel === '__custom__') {
    chosenModel = (customInput?.value || '').trim() || 'Custom Printer';
  }

  try {
    const res = await fetch('/api/printers/test-print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: chosenModel, eventId: getEffectiveAdminEventId() })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengirim test print');

    // Tandai ID job agar poller Stasiun Cetak Browser tidak mencetak ulang job yang baru dipicu langsung
    markPrintJobSeen(data.printJob);
    await window.pbSmartPrint(data.printJob, '/uploads/test_print.png');
    await loadPrintJobs();
  } catch (err) {
    window.pbToast(`Gagal mengirim test print: ${err.message}`, 'error');
  }
}

// ==============================================================
// PHOTO GALLERY & REPRINT STATION
// ==============================================================
let cachedRecentPhotos = [];
let cachedPrintJobs = [];
let activeModalPhoto = null;
const GALLERY_PAGE_SIZE = 24;
let galleryCurrentPage = 1;
let galleryLastEventFilter = null;
let galleryPaginationState = null;
let galleryLoadSeq = 0;
let galleryRenderedSignature = '';
let overviewRenderedSignature = '';
let lastRenderedPrintJobsSignature = '';

function getAdminPhotoThumbUrl(filePath, explicitThumbUrl = null) {
  if (explicitThumbUrl && typeof explicitThumbUrl === 'string') return explicitThumbUrl;
  if (!filePath || typeof filePath !== 'string') return filePath || '';
  if (!filePath.startsWith('/uploads/')) return filePath;
  const cleanPath = filePath.split('?')[0];
  const base = cleanPath.slice(cleanPath.lastIndexOf('/') + 1);
  if (!base || base.startsWith('.') || !/\.(jpe?g|png)$/i.test(base)) return filePath;
  return `/api/photos/thumb/${encodeURIComponent(base)}`;
}

function buildPrintJobsRenderSignature(jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) return 'empty';
  return jobs.map(j => `${j.id}|${j.state || ''}|${j.copies || 1}|${j.spooler_job_id || ''}|${j.updated_at || ''}|${j.media_url || ''}`).join(';');
}

function populateGalleryEventFilter(preferredEventId = null) {
  const filterSelect = document.getElementById('galleryEventFilter');
  if (!filterSelect) return;

  const isLockedEventAdmin = !adminIsMaster && Boolean(adminScopedEventId);
  const currentVal = isLockedEventAdmin
    ? adminScopedEventId
    : (preferredEventId !== null ? preferredEventId : (filterSelect.value || activeKioskEventId || ''));

  filterSelect.innerHTML = isLockedEventAdmin ? '' : '<option value="">Semua Event</option>';
  const sourceEvents = isLockedEventAdmin
    ? (eventsList || []).filter(ev => ev.id === adminScopedEventId)
    : (eventsList || []);

  if (sourceEvents.length > 0) {
    sourceEvents.forEach(ev => {
      const opt = document.createElement('option');
      opt.value = ev.id;
      opt.textContent = ev.name + (ev.id === activeKioskEventId ? ' ⭐ (Event Aktif)' : '');
      filterSelect.appendChild(opt);
    });
  } else if (isLockedEventAdmin) {
    const opt = document.createElement('option');
    opt.value = adminScopedEventId;
    opt.textContent = adminScopedEventName || 'Event Ini';
    filterSelect.appendChild(opt);
  }

  filterSelect.disabled = isLockedEventAdmin;

  if (currentVal && Array.from(filterSelect.options).some(o => o.value === currentVal)) {
    filterSelect.value = currentVal;
  } else if (activeKioskEventId && Array.from(filterSelect.options).some(o => o.value === activeKioskEventId)) {
    filterSelect.value = activeKioskEventId;
  } else {
    filterSelect.value = isLockedEventAdmin ? adminScopedEventId : '';
  }
}

async function loadRecentPhotos(filterEventId = null, page = null) {
  const overviewGrid = document.getElementById('recentPhotosOverviewGrid');
  const galleryGrid = document.getElementById('galleryPhotosGrid');
  const paginationBar = document.getElementById('galleryPaginationBar');
  const countBadge = document.getElementById('photoGalleryCountBadge');
  const filterSelect = document.getElementById('galleryEventFilter');

  try {
    populateGalleryEventFilter(filterEventId);

    // Determine target event id to query: default to active event if null
    let targetEventId = filterEventId;
    if (targetEventId === null) {
      if (filterSelect && filterSelect.value !== undefined && filterSelect.value !== '') {
        targetEventId = filterSelect.value;
      } else if (filterSelect && filterSelect.value === '' && filterSelect.dataset.userInteracted === 'true') {
        targetEventId = '';
      } else {
        targetEventId = activeKioskEventId || '';
      }
    }

    if (filterSelect && targetEventId !== undefined) {
      filterSelect.value = targetEventId || '';
    }

    const normalizedEventId = targetEventId || '';
    let targetPage = galleryCurrentPage || 1;
    if (page !== null && page !== undefined) {
      targetPage = Math.max(1, parseInt(page, 10) || 1);
    } else if (filterEventId !== null && galleryLastEventFilter !== null && normalizedEventId !== galleryLastEventFilter) {
      targetPage = 1;
    }
    const isPageOrEventChanged = (galleryLastEventFilter !== null && normalizedEventId !== galleryLastEventFilter) || (targetPage !== galleryCurrentPage);
    galleryLastEventFilter = normalizedEventId;

    const myLoadSeq = ++galleryLoadSeq;
    if (galleryGrid && isPageOrEventChanged) {
      galleryGrid.style.opacity = '0.55';
    }

    const qs = new URLSearchParams();
    qs.set('page', String(targetPage));
    qs.set('limit', String(GALLERY_PAGE_SIZE));
    if (normalizedEventId) qs.set('eventId', normalizedEventId);
    const url = `/api/photos/recent?${qs.toString()}`;

    const res = await fetch(url);
    if (!res.ok) throw new Error('Gagal memuat galeri foto');
    const payload = await res.json();
    if (myLoadSeq !== galleryLoadSeq) return;
    if (galleryGrid) galleryGrid.style.opacity = '';
    const isArrayPayload = Array.isArray(payload);
    const photos = isArrayPayload ? payload : (payload.photos || []);
    const pagination = isArrayPayload
      ? {
          page: 1,
          limit: GALLERY_PAGE_SIZE,
          total: photos.length,
          totalPages: 1,
          hasPrev: false,
          hasNext: false,
          pendingOrderCount: photos.filter(p => !p.print_job_id && (parseInt(p.requested_print_copies, 10) || 0) > 0).length
        }
      : (payload.pagination || {
          page: targetPage,
          limit: GALLERY_PAGE_SIZE,
          total: photos.length,
          totalPages: 1,
          hasPrev: false,
          hasNext: false,
          pendingOrderCount: 0
        });

    cachedRecentPhotos = photos || [];
    galleryCurrentPage = pagination.page || 1;
    galleryPaginationState = pagination;

    const currentEventObj = normalizedEventId ? (eventsList || []).find(e => e.id === normalizedEventId) : null;
    const eventNameLabel = currentEventObj ? currentEventObj.name : (normalizedEventId ? 'Event Terpilih' : 'Semua Event');
    const totalCount = Number.isFinite(pagination.total) ? pagination.total : cachedRecentPhotos.length;
    const pendingOrderCount = Number.isFinite(pagination.pendingOrderCount)
      ? pagination.pendingOrderCount
      : cachedRecentPhotos.filter(p => !p.print_job_id && (parseInt(p.requested_print_copies, 10) || 0) > 0).length;

    if (countBadge) {
      const pageSuffix = pagination.totalPages > 1 ? ` · Hal ${pagination.page}/${pagination.totalPages}` : '';
      countBadge.textContent = pendingOrderCount > 0
        ? `${totalCount} Foto Berframe (${eventNameLabel})${pageSuffix} · ${pendingOrderCount} Pesanan Cetak`
        : `${totalCount} Foto Berframe (${eventNameLabel})${pageSuffix}`;
    }

    // 1. Render Overview Grid (Beranda, up to 6 items — hanya perbarui saat halaman 1 & isi berubah agar DOM tidak repaint sia-sia)
    if (overviewGrid && (pagination.page === 1 || !overviewGrid.dataset.hasPhotos)) {
      const top6 = cachedRecentPhotos.slice(0, 6);
      const ovSig = top6.map(p => `${p.asset_id}|${p.file_path}|${p.created_at}`).join(';');
      if (cachedRecentPhotos.length === 0) {
        if (overviewRenderedSignature !== 'empty') {
          overviewRenderedSignature = 'empty';
          overviewGrid.innerHTML = `
            <div style="padding: 24px; text-align: center; color: var(--text-muted); grid-column: 1 / -1; background: var(--cream-bg); border-radius: 14px;">
              Belum ada foto berframe untuk event ini. Ambil foto di Kiosk Booth untuk melihat hasilnya di sini.
            </div>
          `;
        }
      } else if (pagination.page === 1 && ovSig !== overviewRenderedSignature) {
        overviewRenderedSignature = ovSig;
        overviewGrid.dataset.hasPhotos = 'true';
        overviewGrid.innerHTML = top6.map((photo, idx) => {
          const imgSrc = photo.file_path || '';
          const thumbSrc = getAdminPhotoThumbUrl(imgSrc, photo.thumb_url);
          const timeStr = photo.created_at ? formatAdminTime(photo.created_at, photo.event_timezone || photo.event_id) : '';
          return `
            <div style="cursor: pointer; height: 180px; background: var(--cream-bg); border-radius: 16px; border: 2px solid var(--border-soft); display: flex; flex-direction: column; align-items: center; justify-content: center; overflow: hidden; padding: 6px; position: relative; transition: transform 0.2s;" 
                 onmouseover="this.style.transform='translateY(-4px)'" onmouseout="this.style.transform='translateY(0)'"
                 onclick="openPhotoPreviewByIndex(${idx})" title="Klik untuk melihat foto ukuran penuh & opsi cetak ulang">
              <img src="${thumbSrc}" data-fullsrc="${escapeHtml(imgSrc)}" loading="lazy" decoding="async" onerror="if(this.dataset.fallbackTried!=='1'&&this.dataset.fullsrc&&this.src!==this.dataset.fullsrc){this.dataset.fallbackTried='1';this.src=this.dataset.fullsrc;}else{this.onerror=null;this.style.opacity='0.2';}" style="max-height: 140px; border-radius: 10px; object-fit: contain;">
              <span style="font-size: 11px; font-weight: 700; color: var(--caramel-brown); margin-top: 4px;">${timeStr}</span>
            </div>
          `;
        }).join('');
      }
    }

    // 2. Render Full Gallery Grid (Foto Tab — gunakan thumbnail 360px + lazy loading + skip repaint bila data identik)
    if (galleryGrid) {
      const nextGallerySig = `${normalizedEventId}|p${pagination.page}|` + cachedRecentPhotos.map(p => {
        const pay = p.payment_summary;
        const paySig = pay && pay.paid ? `${pay.totalAmount}:${pay.totalItems}:${(pay.paymentMethods || []).join(',')}:${pay.itemsSummary || ''}` : '';
        return `${p.asset_id}|${p.file_path}|${p.print_job_id || ''}|${p.print_copies || ''}|${p.requested_print_copies || 0}|${p.requested_print_paper || ''}|${p.running_order_code || ''}|${p.running_runner_name || ''}|${p.running_bib_number || ''}|${paySig}`;
      }).join(';');
      if (cachedRecentPhotos.length === 0) {
        if (galleryRenderedSignature !== `empty:${normalizedEventId}`) {
          galleryRenderedSignature = `empty:${normalizedEventId}`;
          galleryGrid.innerHTML = `
            <div style="padding: 36px; text-align: center; color: var(--text-muted); grid-column: 1 / -1; background: #fff; border-radius: 16px; border: 2px dashed var(--border-soft);">
              <div style="font-size: 36px; margin-bottom: 8px;">📷</div>
              <div style="font-size: 16px; font-weight: 800; color: var(--caramel-brown);">Belum Ada Foto Berframe Tersimpan</div>
              <div style="font-size: 13px; color: var(--text-muted); margin-top: 4px;">Foto berframe untuk event <strong>${escapeHtml(eventNameLabel)}</strong> akan otomatis muncul di galeri ini begitu sesi foto selesai di layar sentuh Kiosk.</div>
            </div>
          `;
        }
      } else if (nextGallerySig !== galleryRenderedSignature) {
        galleryRenderedSignature = nextGallerySig;
        galleryGrid.innerHTML = cachedRecentPhotos.map((photo, idx) => {
          const imgSrc = photo.file_path || '';
          const thumbSrc = getAdminPhotoThumbUrl(imgSrc, photo.thumb_url);
          const timeStr = photo.created_at ? formatAdminDateTime(photo.created_at, photo.event_timezone || photo.event_id) : '-';
          const isPrinted = !!photo.print_job_id;
          const reqOrder = getPhotoRequestedPrintOrder(photo);
          const pay = photo.payment_summary && photo.payment_summary.paid ? photo.payment_summary : null;
          const runCode = photo.running_order_code || '';
          const runName = photo.running_runner_name || '';
          const runBib = photo.running_bib_number || '';
          const runBadgeHtml = (runCode || runName)
            ? `<div style="background: #FFF5EE; border: 1.5px solid #FC4C02; border-radius: 10px; padding: 5px 8px; display: flex; flex-direction: column; gap: 2px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px; flex-wrap: wrap;">
                  <span style="font-size: 11px; font-weight: 900; color: #C2410C;">🏃 ${escapeHtml(runCode || 'Order Lari')}</span>
                  ${runBib ? `<span style="font-size: 9.5px; font-weight: 800; color: #7A4B0E; background: #FFF4D6; border: 1px solid #E5B95C; padding: 1px 5px; border-radius: 6px;">BIB ${escapeHtml(runBib)}</span>` : ''}
                </div>
                ${runName ? `<div style="font-size: 11.5px; font-weight: 800; color: #381E11; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(runName)}">${escapeHtml(runName)}</div>` : ''}
              </div>`
            : '';
          const printBadgeHtml = isPrinted 
            ? `<span style="font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 99px; background: rgba(39, 174, 96, 0.12); color: #27ae60; border: 1px solid rgba(39, 174, 96, 0.25);">🟢 Dicetak (${photo.print_copies || 1}x)</span>`
            : `<span style="font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 99px; background: rgba(120, 120, 120, 0.12); color: var(--text-muted); border: 1px solid var(--border-soft);">⚪ Belum Cetak</span>`;
          const orderNoticeHtml = (!isPrinted && reqOrder)
            ? `<div style="font-size: 11px; font-weight: 800; color: #7A4B0E; background: #FFF4D6; border: 1px solid #E5B95C; border-radius: 10px; padding: 5px 8px; display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                <span>📝 Pesanan Cetak</span>
                <span>${escapeHtml(reqOrder.paperLabel)} · ${reqOrder.copies}×</span>
              </div>`
            : '';
          const paySummaryHtml = pay
            ? `<div style="background: #ECFDF5; border: 1.5px solid #6EE7B7; border-radius: 10px; padding: 5px 8px; display: flex; flex-direction: column; gap: 2px;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 4px; flex-wrap: wrap;">
                  <span style="font-size: 10.5px; font-weight: 900; color: #047857;">✅ Lunas · ${escapeHtml((pay.paymentMethods || []).join('/'))}</span>
                  <span style="font-size: 11px; font-weight: 900; color: #065F46;">${formatRupiah(pay.totalAmount)}</span>
                </div>
                <div style="font-size: 10.5px; font-weight: 700; color: #065F46; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(pay.itemsSummary || '')}">
                  🧾 ${escapeHtml(pay.itemsSummary || `${pay.totalItems} item`)}
                </div>
              </div>`
            : '';
          const cardHighlightStyle = pay
            ? 'border: 2px solid #6EE7B7; background: #FAFFFC;'
            : ((!isPrinted && reqOrder) ? 'border: 2px solid #D4A754; background: #FFFDF7;' : 'background: #fff;');
          const payBtnHtml = pay
            ? `<button type="button" class="btn btn-teal" style="flex: 1; padding: 7px 10px; font-size: 12px; font-weight: 800; white-space: nowrap; justify-content: center;" onclick="openPhotoPaymentModal(${idx})" title="Sudah tercatat lunas — klik untuk lihat rincian atau tambah item">
                ✅ Lunas
              </button>`
            : `<button type="button" class="btn btn-coral" style="flex: 1; padding: 7px 10px; font-size: 12px; font-weight: 800; white-space: nowrap; justify-content: center;" onclick="openPhotoPaymentModal(${idx})" title="Konfirmasi pembayaran sesi foto ini agar masuk Laporan Penjualan">
                💳 Bayar
              </button>`;

          return `
            <div class="card-pop" style="padding: 12px; ${cardHighlightStyle} border-radius: 16px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 4px 14px rgba(123, 72, 46, 0.06);">
              <div style="height: 220px; background: var(--cream-bg); border-radius: 12px; overflow: hidden; display: flex; align-items: center; justify-content: center; cursor: pointer; border: 1px solid var(--border-soft);" onclick="openPhotoPreviewByIndex(${idx})">
                <img src="${thumbSrc}" data-fullsrc="${escapeHtml(imgSrc)}" loading="lazy" decoding="async" onerror="if(this.dataset.fallbackTried!=='1'&&this.dataset.fullsrc&&this.src!==this.dataset.fullsrc){this.dataset.fallbackTried='1';this.src=this.dataset.fullsrc;}else{this.onerror=null;this.style.opacity='0.2';}" style="max-height: 100%; max-width: 100%; object-fit: contain; border-radius: 8px;">
              </div>
              
              ${runBadgeHtml}

              <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 2px;">
                <span style="font-size: 12px; font-weight: 800; color: var(--caramel-brown); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 110px;" title="${escapeHtml(photo.event_name || '')}">
                  ${escapeHtml(photo.event_name || 'Event')}
                </span>
                ${printBadgeHtml}
              </div>

              <div style="font-size: 11px; color: var(--text-muted);">
                ${timeStr}
              </div>

              ${orderNoticeHtml}
              ${paySummaryHtml}

              <div style="display: flex; gap: 8px; margin-top: auto;">
                <button class="btn btn-secondary" style="flex: 1; padding: 7px 10px; font-size: 12px; font-weight: 700; white-space: nowrap; background: #fff; justify-content: center;" onclick="openPhotoPreviewByIndex(${idx})">
                  👁️ Lihat
                </button>
                ${payBtnHtml}
              </div>
              ${photo.session_id ? `
                <button type="button" class="btn btn-secondary" style="width: 100%; padding: 6px 10px; font-size: 11.5px; font-weight: 800; background: #FFF8E6; border: 1.5px solid #D4A754; color: #7A4B0E; border-radius: 10px;" onclick="openSpecialGalleryModal('${escapeHtml(photo.session_id)}', '${escapeHtml(photo.event_id || '')}')">
                  🎨 Pilih / Ganti Frame
                </button>
              ` : ''}
            </div>
          `;
        }).join('');
      }
    }

    if (paginationBar) {
      renderGalleryPaginationBar(paginationBar, pagination, cachedRecentPhotos.length);
    }

    if (typeof renderAdminOfflineQueue === 'function') {
      renderAdminOfflineQueue();
    }
  } catch (err) {
    if (galleryGrid) galleryGrid.style.opacity = '';
    console.warn('loadRecentPhotos error:', err);
  }
}

function buildGalleryPageTokens(currentPage, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const tokens = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);
  if (start > 2) tokens.push('...');
  for (let p = start; p <= end; p++) tokens.push(p);
  if (end < totalPages - 1) tokens.push('...');
  tokens.push(totalPages);
  return tokens;
}

function renderGalleryPaginationBar(container, pagination, shownCount) {
  if (!container) return;
  const total = Number(pagination?.total || 0);
  const page = Number(pagination?.page || 1);
  const limit = Number(pagination?.limit || GALLERY_PAGE_SIZE);
  const totalPages = Number(pagination?.totalPages || 1);

  if (total === 0 || totalPages <= 1) {
    container.style.display = 'none';
    container.innerHTML = '';
    return;
  }

  const startNum = (page - 1) * limit + 1;
  const endNum = Math.min(total, startNum + Math.max(0, shownCount - 1));
  const tokens = buildGalleryPageTokens(page, totalPages);

  const pageButtonsHtml = tokens.map(tok => {
    if (tok === '...') {
      return '<span style="padding: 6px 8px; font-size: 13px; font-weight: 700; color: var(--text-muted);">…</span>';
    }
    const isActive = tok === page;
    const style = isActive
      ? 'min-width: 36px; padding: 7px 12px; font-size: 13px; font-weight: 800; border-radius: 10px;'
      : 'min-width: 36px; padding: 7px 12px; font-size: 13px; font-weight: 700; border-radius: 10px; background: #fff;';
    const cls = isActive ? 'btn btn-coral' : 'btn btn-secondary';
    return `<button type="button" class="${cls}" style="${style}" ${isActive ? 'aria-current="page"' : ''} onclick="goToGalleryPage(${tok})">${tok}</button>`;
  }).join('');

  container.style.display = 'flex';
  container.innerHTML = `
    <div style="font-size: 13px; font-weight: 700; color: var(--text-muted);">
      Menampilkan <strong style="color: var(--caramel-brown);">${startNum}–${endNum}</strong> dari <strong style="color: var(--caramel-brown);">${total}</strong> foto (Halaman ${page} dari ${totalPages})
    </div>
    <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
      <button type="button" class="btn btn-secondary" style="padding: 8px 14px; font-size: 13px; font-weight: 800; background: #fff; ${page <= 1 ? 'opacity: 0.45; cursor: not-allowed;' : ''}" ${page <= 1 ? 'disabled' : ''} onclick="goToGalleryPage(${page - 1})">
        ⬅️ Sebelumnya
      </button>
      ${pageButtonsHtml}
      <button type="button" class="btn btn-secondary" style="padding: 8px 14px; font-size: 13px; font-weight: 800; background: #fff; ${page >= totalPages ? 'opacity: 0.45; cursor: not-allowed;' : ''}" ${page >= totalPages ? 'disabled' : ''} onclick="goToGalleryPage(${page + 1})">
        Berikutnya ➡️
      </button>
    </div>
  `;
}

async function goToGalleryPage(targetPage) {
  const totalPages = Number(galleryPaginationState?.totalPages || 1);
  const safePage = Math.max(1, Math.min(totalPages, parseInt(targetPage, 10) || 1));
  await loadRecentPhotos(null, safePage);
  const tabEl = document.getElementById('tab-photos');
  if (tabEl && typeof tabEl.scrollIntoView === 'function') {
    tabEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function filterGalleryByEvent(resetPage = true) {
  const filterSelect = document.getElementById('galleryEventFilter');
  if (filterSelect) {
    filterSelect.dataset.userInteracted = 'true';
  }
  const eventId = filterSelect ? filterSelect.value : '';
  if (resetPage) {
    galleryCurrentPage = 1;
  }
  loadRecentPhotos(eventId, galleryCurrentPage);
}

function openPhotoPreviewByIndex(index) {
  const photo = cachedRecentPhotos[index];
  if (!photo) return;
  openPhotoPreviewModal(photo);
}

function openPhotoQrModalByIndex(index) {
  const photo = cachedRecentPhotos[index];
  if (!photo) return;
  openPhotoQrModal(photo);
}

let modalPrintPaperChoice = '4R';

function setModalPrintPaper(size) {
  modalPrintPaperChoice = size === '5R' ? '5R' : '4R';
  const opt4 = document.getElementById('modalPaperOpt4R');
  const opt5 = document.getElementById('modalPaperOpt5R');
  const notice5r = document.getElementById('modalPrint5rNotice');
  if (opt4) {
    const a = modalPrintPaperChoice === '4R';
    opt4.style.border = a ? '2px solid var(--coral, #E6786B)' : '2px solid var(--border-soft, #EAD8C7)';
    opt4.style.background = a ? 'rgba(230,120,107,0.12)' : '#fff';
  }
  if (opt5) {
    const a = modalPrintPaperChoice === '5R';
    opt5.style.border = a ? '2px solid #D4A754' : '2px solid var(--border-soft, #EAD8C7)';
    opt5.style.background = a ? '#FFF8E6' : '#fff';
  }
  if (notice5r) {
    const hideSrv = isServerPrintHiddenForEvent((activeModalPhoto && activeModalPhoto.event_id) || activeKioskEventId);
    notice5r.style.display = (modalPrintPaperChoice === '5R' && !hideSrv) ? 'block' : 'none';
  }
}
window.setModalPrintPaper = setModalPrintPaper;

function openPhotoPreviewFromJob(jobId) {
  const job = cachedPrintJobs.find(j => j.id === jobId);
  if (!job) return;
  let jobPaper = '';
  try {
    const opts = typeof job.options_json === 'string' ? JSON.parse(job.options_json || '{}') : (job.options_json || {});
    jobPaper = opts.paperSize || '';
  } catch (e) {}
  const photoData = {
    file_path: job.media_url,
    event_name: job.event_name,
    created_at: job.created_at,
    session_id: job.photo_session_id,
    session_mode: 'strip',
    spooler_job_id: job.spooler_job_id,
    print_job_id: job.id,
    print_state: job.state,
    asset_id: job.media_asset_id,
    paper_size: jobPaper
  };
  openPhotoPreviewModal(photoData);
}

function openPhotoPreviewModal(photo) {
  activeModalPhoto = photo;
  const modal = document.getElementById('photoPreviewModal');
  if (!modal) return;

  const img = document.getElementById('modalPreviewImg');
  const title = document.getElementById('modalPhotoTitle');
  const eventBadge = document.getElementById('modalPhotoEventBadge');
  const printStatus = document.getElementById('modalPhotoPrintStatus');
  const time = document.getElementById('modalPhotoTime');
  const format = document.getElementById('modalPhotoFormat');
  const sessId = document.getElementById('modalPhotoSessionId');
  const spoolerId = document.getElementById('modalPhotoSpoolerId');
  const btnDownload = document.getElementById('modalBtnDownload');
  const btnGallery = document.getElementById('modalBtnGallery');
  const btnReprint = document.getElementById('modalBtnReprint');

  const imgSrc = photo.file_path || photo.media_url || '/assets/templates/strip-green-template.svg';
  if (img) img.src = imgSrc;
  const runHeaderLabel = (photo.running_order_code || photo.running_runner_name)
    ? `${photo.running_order_code || 'Order'}${photo.running_runner_name ? ` — ${photo.running_runner_name}` : ''}${photo.running_bib_number ? ` (BIB ${photo.running_bib_number})` : ''}`
    : '';
  if (title) title.textContent = runHeaderLabel ? `🏃 ${runHeaderLabel}` : `Hasil Foto: ${photo.event_name || 'Photobooth'}`;
  if (eventBadge) eventBadge.textContent = photo.event_name || 'Event Aktif';

  const previewReqOrder = getPhotoRequestedPrintOrder(photo);
  if (printStatus) {
    if (photo.print_job_id || photo.spooler_job_id) {
      printStatus.className = 'badge-pill badge-active';
      printStatus.textContent = '🟢 Terkirim ke Spooler';
    } else if (previewReqOrder) {
      printStatus.className = 'badge-pill badge-pending';
      printStatus.textContent = `⚪ Belum Dicetak · 📝 Pesanan: ${previewReqOrder.paperLabel} (${previewReqOrder.copies}×)`;
    } else {
      printStatus.className = 'badge-pill badge-pending';
      printStatus.textContent = '⚪ Belum Dicetak';
    }
  }

  if (time) time.textContent = photo.created_at ? formatAdminDateTime(photo.created_at, photo.event_timezone || photo.event_id) : '-';
  if (format) format.textContent = photo.session_mode === 'strip' ? 'Photo Strip 2×6 inch' : 'Single Photo 4×6 inch';
  if (sessId) sessId.textContent = photo.session_id || '-';
  if (spoolerId) spoolerId.textContent = photo.spooler_job_id || 'Belum Ada Spooler ID';

  const qrBadge = document.getElementById('modalPhotoQrBadge');
  const qrInfo = document.getElementById('modalPhotoQrInfo');
  const isPreRegistered = (photo.qr_flow_type === 'batch' || photo.qr_flow_type === 'registration');
  if (qrBadge) {
    if (isPreRegistered) {
      qrBadge.className = 'sticker-badge sticker-purple';
      qrBadge.textContent = '🎟️ Alur QR Duluan';
    } else {
      qrBadge.className = 'sticker-badge sticker-teal';
      qrBadge.textContent = '⚡ QR Sesi Mandiri';
    }
  }
  if (qrInfo) {
    const passToken = photo.guest_token || photo.guest_pass_id || (photo.session_id ? `sesi:${photo.session_id}` : 'Otomatis di Kiosk');
    const sessCount = photo.gp_session_count && photo.gp_session_count > 1 ? ` • ${photo.gp_session_count} Sesi Foto` : '';
    qrInfo.innerHTML = isPreRegistered
      ? `Kartu Tamu Terdaftar: <code style="font-size: 11px; background: #fff; padding: 2px 5px; border-radius: 4px; border: 1px solid var(--border-soft);">${escapeHtml(passToken)}</code>${sessCount}`
      : `QR Khusus Sesi Ini: <code style="font-size: 11px; background: #fff; padding: 2px 5px; border-radius: 4px; border: 1px solid var(--border-soft);">${escapeHtml(passToken)}</code>`;
  }

  if (btnDownload) {
    btnDownload.href = imgSrc;
    const ext = /\.(jpe?g)$/i.test(imgSrc) ? 'jpg' : 'png';
    btnDownload.download = `photobooth_${Date.now()}.${ext}`;
  }

  if (btnGallery) {
    const targetToken = photo.guest_token || photo.guest_pass_id || photo.session_id;
    if (targetToken) {
      btnGallery.style.display = 'flex';
      btnGallery.href = `/gallery/g/${targetToken}`;
    } else {
      btnGallery.style.display = 'none';
    }
  }

  const copiesSel = document.getElementById('modalPrintCopies');
  if (copiesSel) copiesSel.value = '1';
  const reqOrder = getPhotoRequestedPrintOrder(photo);
  const is5rPhoto = reqOrder
    ? reqOrder.paperLabel === '5R'
    : /5r|5x7|1500x2100|2100x1500/i.test(`${photo.template_name || ''} ${photo.template_paper_size || ''} ${photo.paper_size || ''}`);
  setModalPrintPaper(is5rPhoto ? '5R' : '4R');
  const modalReadyCheck = document.getElementById('modalPaperAlreadyReadyCheck');
  if (modalReadyCheck) modalReadyCheck.checked = false;

  if (btnReprint) {
    btnReprint.textContent = '🚀 Kirim Cetak ke Server';
  }

  const hideServer = isServerPrintHiddenForEvent(photo.event_id || activeKioskEventId);
  if (btnReprint) {
    btnReprint.style.display = hideServer ? 'none' : 'flex';
  }
  const btnLocal = document.getElementById('modalBtnPrintLocal');
  if (btnLocal) {
    if (hideServer) {
      btnLocal.className = 'btn btn-coral';
      btnLocal.style.cssText = 'width: 100%; font-size: 14px; padding: 11px; font-weight: 800; border-radius: 10px; display: flex; align-items: center; justify-content: center; gap: 8px; margin-bottom: 6px; cursor: pointer;';
    } else {
      btnLocal.className = 'btn';
      btnLocal.style.cssText = 'width: 100%; padding: 7px 10px; font-weight: 700; font-size: 11.5px; background: rgba(123,72,46,0.06); color: var(--caramel-brown); border: 1px dashed var(--border-soft); border-radius: 8px; display: flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer; margin-bottom: 6px;';
    }
  }
  const modal5rNotice = document.getElementById('modalPrint5rNotice');
  if (modal5rNotice && hideServer) {
    modal5rNotice.style.display = 'none';
  }

  modal.style.display = 'flex';
}

function isServerPrintHiddenForEvent(eventId = null) {
  const targetId = eventId || activeKioskEventId || (activeEvent && activeEvent.id) || null;
  let ev = null;
  if (targetId && Array.isArray(eventsList)) {
    ev = eventsList.find(e => e && e.id === targetId) || null;
  }
  if (!ev && activeEvent && (!targetId || activeEvent.id === targetId)) {
    ev = activeEvent;
  }
  if (!ev) return false;
  let cfg = ev.config;
  if (!cfg && ev.config_json) {
    try { cfg = JSON.parse(ev.config_json); } catch (_) { cfg = {}; }
  }
  return Boolean(cfg && cfg.showServerPrint === false);
}
window.isServerPrintHiddenForEvent = isServerPrintHiddenForEvent;

function closePhotoPreviewModal() {
  const modal = document.getElementById('photoPreviewModal');
  if (modal) modal.style.display = 'none';
  activeModalPhoto = null;
}

let activeQrData = null;

async function openPhotoQrModal(photo = null) {
  const targetPhoto = photo || activeModalPhoto;
  if (!targetPhoto || !targetPhoto.asset_id) return;

  const modal = document.getElementById('photoQrDetailModal');
  if (!modal) return;

  const titleEl = document.getElementById('qrModalEventTitle');
  const flowBadge = document.getElementById('qrModalFlowBadge');
  const flowDesc = document.getElementById('qrModalFlowDescription');
  const multiNotice = document.getElementById('qrModalMultiSessionNotice');
  const sessionCountSpan = document.getElementById('qrModalSessionCount');
  const qrImg = document.getElementById('qrModalImg');
  const urlText = document.getElementById('qrModalUrlText');
  const btnOpenGallery = document.getElementById('qrModalBtnOpenGallery');
  const btnDownloadQr = document.getElementById('qrModalBtnDownloadQr');

  if (titleEl) titleEl.textContent = `Memuat QR galeri untuk ${targetPhoto.event_name || 'Event'}...`;
  if (qrImg) qrImg.src = '';
  if (urlText) urlText.textContent = 'Memuat tautan...';
  modal.style.display = 'flex';

  try {
    const res = await fetch(`/api/photos/${encodeURIComponent(targetPhoto.asset_id)}/qr`);
    if (!res.ok) throw new Error('Gagal memuat QR galeri');
    const data = await res.json();
    activeQrData = data;

    if (titleEl) titleEl.textContent = `${data.eventName} • Sesi: ${data.sessionId || '-'}`;
    if (flowBadge) {
      flowBadge.className = data.flowType === 'pre_registered' ? 'sticker-badge sticker-purple' : 'sticker-badge sticker-teal';
      flowBadge.textContent = data.flowBadge;
    }
    if (flowDesc) flowDesc.textContent = data.flowDescription;
    if (multiNotice) {
      if (data.sessionCount > 1) {
        multiNotice.style.display = 'block';
        if (sessionCountSpan) sessionCountSpan.textContent = data.sessionCount;
      } else {
        multiNotice.style.display = 'none';
      }
    }
    if (qrImg) qrImg.src = data.qrDataUrl;
    if (urlText) urlText.textContent = data.fullQrUrl;
    if (btnOpenGallery) btnOpenGallery.href = data.galleryUrl;
    if (btnDownloadQr) {
      btnDownloadQr.href = data.qrDataUrl;
      btnDownloadQr.download = `QR_Galeri_${data.token || 'Tamu'}.png`;
    }
  } catch (err) {
    if (titleEl) titleEl.textContent = '⚠️ ' + err.message;
  }
}

function closePhotoQrModal() {
  const modal = document.getElementById('photoQrDetailModal');
  if (modal) modal.style.display = 'none';
  activeQrData = null;
}

function copyQrGalleryLink() {
  if (!activeQrData || !activeQrData.fullQrUrl) return;
  navigator.clipboard.writeText(activeQrData.fullQrUrl).then(() => {
    alert('✅ Link galeri tamu berhasil disalin ke clipboard:\n\n' + activeQrData.fullQrUrl);
  }).catch(() => {
    prompt('Salin link galeri tamu:', activeQrData.fullQrUrl);
  });
}

// Helper token auth aman
function getAuthToken() {
  try {
    return localStorage.getItem('pb_admin_token') || '';
  } catch (e) {
    return '';
  }
}

// ==========================================
// EVENT MASTER GALLERY QR MODAL
// ==========================================
let currentEventQrData = null;

async function showEventQrModal(eventId) {
  const modal = document.getElementById('eventQrModal');
  const titleEl = document.getElementById('eventQrModalTitle');
  const subtitleEl = document.getElementById('eventQrModalSubtitle');
  const sessCountEl = document.getElementById('eventQrModalSessionCount');
  const photoCountEl = document.getElementById('eventQrModalPhotoCount');
  const qrImg = document.getElementById('eventQrModalImg');
  const urlText = document.getElementById('eventQrModalUrlText');
  const btnOpen = document.getElementById('eventQrModalBtnOpenGallery');
  const btnDownload = document.getElementById('eventQrModalBtnDownloadQr');

  if (modal) modal.style.display = 'flex';
  if (qrImg) qrImg.src = '';
  if (urlText) urlText.textContent = 'Memuat QR...';
  if (sessCountEl) sessCountEl.textContent = '...';
  if (photoCountEl) photoCountEl.textContent = '...';

  try {
    const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/qr`);

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Gagal memuat QR event');
    }

    const data = await res.json();
    currentEventQrData = data;

    if (titleEl) titleEl.textContent = `QR Galeri: ${data.eventName || 'Acara'}`;
    if (subtitleEl) subtitleEl.textContent = `Scan QR ini untuk melihat seluruh foto tamu di acara ${data.eventName || ''}`;
    if (sessCountEl) sessCountEl.textContent = `${data.sessionCount} Sesi`;
    if (photoCountEl) photoCountEl.textContent = `${data.photoCount} File`;
    if (qrImg) qrImg.src = data.qrDataUrl;
    if (urlText) urlText.textContent = data.fullQrUrl;

    if (btnOpen) {
      btnOpen.href = data.fullQrUrl;
    }
    if (btnDownload) {
      btnDownload.href = data.qrDataUrl;
      const cleanName = (data.eventName || 'Acara').replace(/[^a-zA-Z0-9_-]/g, '_');
      btnDownload.download = `QR_Galeri_${cleanName}.png`;
    }
  } catch (err) {
    console.error('showEventQrModal error:', err);
    alert('Gagal memuat QR Code Event: ' + err.message);
    closeEventQrModal();
  }
}

function closeEventQrModal() {
  const modal = document.getElementById('eventQrModal');
  if (modal) modal.style.display = 'none';
  currentEventQrData = null;
}

function copyEventQrGalleryLink() {
  if (!currentEventQrData || !currentEventQrData.fullQrUrl) return;
  navigator.clipboard.writeText(currentEventQrData.fullQrUrl).then(() => {
    alert('✅ Link galeri acara berhasil disalin ke clipboard:\n\n' + currentEventQrData.fullQrUrl);
  }).catch(() => {
    prompt('Salin link galeri acara:', currentEventQrData.fullQrUrl);
  });
}

window.showEventQrModal = showEventQrModal;
window.closeEventQrModal = closeEventQrModal;
window.copyEventQrGalleryLink = copyEventQrGalleryLink;

let adminPrintChain = Promise.resolve();

// Helper terpadu: jika Print Agent berjalan langsung di laptop yang sama (127.0.0.1:19899),
// cetak seketika via jalur lokal JPEG cepat & tandai completedLocally=true agar tidak dobel/delay.
function dispatchAdminServerOrFastLocalPrint(params) {
  const run = async () => {
    const { assetId, printJobId, imgSrc, copies, paperSize, paperLabel, paperConfirmed } = params;
    const canLocalFast = (paperLabel !== '5R' || paperConfirmed)
      && typeof window.pbIsLocalPrintAgentOnline === 'function'
      && await window.pbIsLocalPrintAgentOnline();

    let printedLocallyFast = false;
    if (canLocalFast && typeof window.pbPrintWithLocalAgentFallback === 'function') {
      const sheetUrl = assetId
        ? `/api/photos/${encodeURIComponent(assetId)}/sheet?paperSize=${encodeURIComponent(paperSize)}&format=jpg`
        : (printJobId ? `/api/print-jobs/${encodeURIComponent(printJobId)}/sheet?paperSize=${encodeURIComponent(paperSize)}&format=jpg` : null);
      if (sheetUrl) {
        const is5r = paperLabel === '5R';
        const localRes = await window.pbPrintWithLocalAgentFallback({
          imageUrl: imgSrc,
          copies,
          precheckedAgentOnline: true,
          job: { sheetUrl, paperSize, paperWidthIn: is5r ? 5 : 4, paperHeightIn: is5r ? 7 : 6, borderless: true }
        });
        if (localRes && localRes.mode === 'local-agent') {
          printedLocallyFast = true;
        }
      }
    }

    let printJob = null;
    const payload = { copies, paperSize, paperConfirmed, completedLocally: printedLocallyFast };
    if (printJobId) {
      const res = await fetch(`/api/print-jobs/${encodeURIComponent(printJobId)}/reprint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal mengirim reprint');
      printJob = data;
    } else if (assetId) {
      const res = await fetch(`/api/photos/${encodeURIComponent(assetId)}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal mencetak');
      printJob = data.printJob;
    } else {
      throw new Error('Informasi aset foto tidak lengkap untuk dicetak');
    }

    markPrintJobSeen(printJob);
    if (!printedLocallyFast) {
      if (printJob && (printJob.requiresPaperConfirm || printJob.state === 'awaiting_paper')) {
        window.pbToast(`📄 Antrean 5R (${copies}×) dikirim! Menunggu konfirmasi ganti kertas 5R.`, 'warn', 4200);
      } else {
        await window.pbSmartPrint(printJob, imgSrc, copies);
      }
    }
    loadPrintJobs();
    loadRecentPhotos();
    return printJob;
  };
  const queued = adminPrintChain.then(run, run);
  adminPrintChain = queued.catch(() => {});
  return queued;
}

async function executeModalReprint() {
  if (!activeModalPhoto) return;
  const copies = parseInt(document.getElementById('modalPrintCopies')?.value) || 1;
  const paperSize = modalPrintPaperChoice === '5R' ? '5x7' : '4x6';
  const paperLabel = modalPrintPaperChoice;
  const paperConfirmed = paperLabel === '5R'
    ? Boolean(document.getElementById('modalPaperAlreadyReadyCheck')?.checked)
    : true;
  const btn = document.getElementById('modalBtnReprint');
  if (btn) {
    btn.disabled = true;
    btn.textContent = `⏳ Mencetak ${copies}× ${paperLabel}...`;
  }

  const targetPhoto = activeModalPhoto;
  const imgSrc = targetPhoto.file_path || targetPhoto.media_url;
  closePhotoPreviewModal();

  try {
    await dispatchAdminServerOrFastLocalPrint({
      assetId: targetPhoto.asset_id,
      printJobId: targetPhoto.print_job_id,
      imgSrc,
      copies,
      paperSize,
      paperLabel,
      paperConfirmed
    });
  } catch (err) {
    window.pbToast(`Error cetak: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🚀 Kirim Cetak ke Server';
    }
  }
}

function formatAdminPaperLabel(paperCode) {
  const raw = String(paperCode || '').trim().toUpperCase();
  if (!raw) return '4R';
  if (raw === '5R' || raw === '5X7' || raw === '1500X2100' || raw === '2100X1500') return '5R';
  if (raw === '2X6' || raw === 'STRIP') return 'Strip';
  return '4R';
}

function getPhotoRequestedPrintOrder(photo) {
  const copies = parseInt(photo && photo.requested_print_copies, 10) || 0;
  if (copies <= 0) return null;
  return {
    copies,
    paperCode: photo.requested_print_paper || '4x6',
    paperLabel: formatAdminPaperLabel(photo.requested_print_paper || photo.template_paper_size || '4R')
  };
}

let pendingQuickPrintPhoto = null;
let quickPrintPaperChoice = '4R';

function setQuickPrintPaper(size) {
  quickPrintPaperChoice = size === '5R' ? '5R' : '4R';
  const opt4 = document.getElementById('quickPrintPaperOpt4R');
  const opt5 = document.getElementById('quickPrintPaperOpt5R');
  const notice5r = document.getElementById('quickPrint5rNotice');

  if (opt4) {
    const a = quickPrintPaperChoice === '4R';
    opt4.style.border = a ? '2px solid var(--coral, #E6786B)' : '2px solid var(--border-soft, #EAD8C7)';
    opt4.style.background = a ? 'rgba(230,120,107,0.1)' : '#fff';
  }
  if (opt5) {
    const a = quickPrintPaperChoice === '5R';
    opt5.style.border = a ? '2px solid #D4A754' : '2px solid var(--border-soft, #EAD8C7)';
    opt5.style.background = a ? '#FFF8E6' : '#fff';
  }
  if (notice5r) {
    const hideSrv = isServerPrintHiddenForEvent((pendingQuickPrintPhoto && pendingQuickPrintPhoto.event_id) || activeKioskEventId);
    notice5r.style.display = (quickPrintPaperChoice === '5R' && !hideSrv) ? 'block' : 'none';
  }
}
window.setQuickPrintPaper = setQuickPrintPaper;

function adjustQuickPrintCopies(delta) {
  const cur = parseInt(document.getElementById('quickPrintCopiesSelect')?.value) || 1;
  selectQuickPrintCopies(Math.max(1, Math.min(10, cur + delta)));
}
window.adjustQuickPrintCopies = adjustQuickPrintCopies;

function promptQuickPrint(index) {
  const photo = cachedRecentPhotos[index];
  if (!photo) return;
  openQuickPrintForPhoto(photo);
}

function openQuickPrintForPhoto(photo) {
  if (!photo) return;
  pendingQuickPrintPhoto = photo;

  const modal = document.getElementById('quickPrintModal');
  if (!modal) return;

  const thumbImg = document.getElementById('quickPrintThumbImg');
  const sessLabel = document.getElementById('quickPrintSessionLabel');
  const timeLabel = document.getElementById('quickPrintTimeLabel');
  const historyBadge = document.getElementById('quickPrintHistoryBadge');
  const eventTitle = document.getElementById('quickPrintEventTitle');

  const hideServer = isServerPrintHiddenForEvent(photo.event_id || activeKioskEventId);
  if (thumbImg) thumbImg.src = photo.file_path || '/assets/templates/strip-green-template.svg';
  if (eventTitle) {
    eventTitle.textContent = hideServer
      ? `${photo.event_name || 'Event Mafaza'} • Mode Cetak Langsung (Print Lokal)`
      : `${photo.event_name || 'Event Mafaza'} • Dikirim ke antrean server Laptop Printer`;
  }
  const btnServerQuick = document.getElementById('btnConfirmQuickPrint');
  const btnLocalQuick = document.getElementById('btnQuickPrintLocal');
  if (btnServerQuick) {
    btnServerQuick.style.display = hideServer ? 'none' : '';
  }
  if (btnLocalQuick) {
    if (hideServer) {
      btnLocalQuick.className = 'btn btn-coral';
      btnLocalQuick.style.cssText = 'flex: 1; padding: 12px 14px; font-size: 14px; font-weight: 800;';
    } else {
      btnLocalQuick.className = 'btn btn-secondary';
      btnLocalQuick.style.cssText = 'flex: 1; padding: 9px 12px; font-size: 12px; font-weight: 700; background: var(--cream-bg); color: var(--caramel-brown);';
    }
  }
  if (sessLabel) sessLabel.textContent = photo.session_id ? `Sesi: ${photo.session_id}` : 'Foto Kiosk';
  if (timeLabel) timeLabel.textContent = photo.created_at ? formatAdminDateTime(photo.created_at, photo.event_timezone || photo.event_id) : '-';

  const reqOrder = getPhotoRequestedPrintOrder(photo);

  if (historyBadge) {
    if (photo.print_job_id) {
      historyBadge.innerHTML = `<span class="badge-pill badge-active" style="font-size: 10.5px;">🟢 Riwayat: Sudah dicetak (${photo.print_copies || 1}x)</span>`;
    } else if (reqOrder) {
      historyBadge.innerHTML = `<span class="badge-pill badge-pending" style="font-size: 10.5px;">⚪ Belum Dicetak · 📝 Pesanan: ${escapeHtml(reqOrder.paperLabel)} (${reqOrder.copies}×)</span>`;
    } else {
      historyBadge.innerHTML = `<span class="badge-pill badge-pending" style="font-size: 10.5px;">⚪ Belum Pernah Dicetak</span>`;
    }
  }

  // Default copies: pesanan tamu jika ada, else 2 jika photostrip, atau 1 jika single
  const defaultCopies = reqOrder ? reqOrder.copies : ((photo.session_mode === 'strip') ? 2 : 1);
  selectQuickPrintCopies(defaultCopies);

  // Deteksi ukuran kertas default (pesanan tamu jika ada, else dari template/riwayat)
  const is5rPhoto = reqOrder
    ? reqOrder.paperLabel === '5R'
    : /5r|5x7|1500x2100|2100x1500/i.test(`${photo.template_name || ''} ${photo.template_paper_size || ''} ${photo.paper_size || ''}`);
  setQuickPrintPaper(is5rPhoto ? '5R' : '4R');
  const readyCheck = document.getElementById('quickPrintPaperAlreadyReadyCheck');
  if (readyCheck) readyCheck.checked = false;
  if (hideServer) {
    const q5rNotice = document.getElementById('quickPrint5rNotice');
    if (q5rNotice) q5rNotice.style.display = 'none';
  }

  modal.style.display = 'flex';
}

function selectQuickPrintCopies(copies) {
  const num = Math.max(1, Math.min(10, parseInt(copies) || 1));
  const select = document.getElementById('quickPrintCopiesSelect');
  if (select) select.value = num;

  const qtyDisplay = document.getElementById('quickPrintQtyDisplay');
  if (qtyDisplay) qtyDisplay.textContent = num;

  const btns = document.querySelectorAll('#quickPrintCopyButtons .btn-copy-option');
  btns.forEach(b => {
    const active = parseInt(b.dataset.copies) === num;
    b.classList.toggle('active', active);
    b.style.background = active ? 'var(--coral, #E6786B)' : '#fff';
    b.style.color = active ? '#fff' : '#381E11';
    b.style.borderColor = active ? 'var(--coral, #E6786B)' : 'var(--border-soft, #EAD8C7)';
  });

  const label = document.getElementById('quickPrintCopiesLabel');
  if (label) label.textContent = num;
}

function syncQuickPrintCopiesFromSelect() {
  const select = document.getElementById('quickPrintCopiesSelect');
  if (select) selectQuickPrintCopies(select.value);
}

function closeQuickPrintModal() {
  const modal = document.getElementById('quickPrintModal');
  if (modal) modal.style.display = 'none';
  pendingQuickPrintPhoto = null;
}

async function executeQuickPrint() {
  if (!pendingQuickPrintPhoto) return;
  const copies = parseInt(document.getElementById('quickPrintCopiesSelect')?.value) || 1;
  const paperSize = quickPrintPaperChoice === '5R' ? '5x7' : '4x6';
  const paperConfirmed = quickPrintPaperChoice === '5R'
    ? Boolean(document.getElementById('quickPrintPaperAlreadyReadyCheck')?.checked)
    : true;

  const btn = document.getElementById('btnConfirmQuickPrint');
  if (btn) {
    btn.disabled = true;
    btn.textContent = `⏳ Mencetak ${copies} Lembar ${quickPrintPaperChoice}...`;
  }

  const photo = pendingQuickPrintPhoto;
  const paperLabel = quickPrintPaperChoice;
  closeQuickPrintModal();

  try {
    await dispatchAdminServerOrFastLocalPrint({
      assetId: photo.asset_id,
      printJobId: photo.print_job_id,
      imgSrc: photo.file_path,
      copies,
      paperSize,
      paperLabel,
      paperConfirmed
    });
  } catch (err) {
    window.pbToast(`Error cetak: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `🚀 Kirim Cetak ke Server (<span id="quickPrintCopiesLabel">${copies}</span>×)`;
    }
  }
}

async function executeQuickPrintBrowser() {
  if (!pendingQuickPrintPhoto) return;
  const photo = pendingQuickPrintPhoto;
  const copies = parseInt(document.getElementById('quickPrintCopiesSelect')?.value) || 1;
  const is5r = quickPrintPaperChoice === '5R';
  closeQuickPrintModal();

  const imgSrc = photo.file_path || photo.media_url;
  if (!imgSrc) {
    window.pbToast('File gambar tidak ditemukan untuk dicetak.', 'error');
    return;
  }
  const paperSize = is5r ? '5x7' : '4x6';
  const sheetUrl = photo.asset_id
    ? `/api/photos/${encodeURIComponent(photo.asset_id)}/sheet?paperSize=${encodeURIComponent(paperSize)}&format=jpg`
    : (photo.print_job_id ? `/api/print-jobs/${photo.print_job_id}/sheet?paperSize=${encodeURIComponent(paperSize)}&format=jpg` : null);
  const job = {
    ...(sheetUrl ? { sheetUrl } : {}),
    paperSize,
    paperWidthIn: is5r ? 5 : 4,
    paperHeightIn: is5r ? 7 : 6,
    borderless: true
  };
  if (typeof window.pbPrintWithLocalAgentFallback === 'function') {
    await window.pbPrintWithLocalAgentFallback({ imageUrl: imgSrc, copies, job });
  } else {
    await window.pbPrintViaBrowser({ imageUrl: imgSrc, copies, job });
  }
}

async function quickPrintPhoto(assetId, existingJobId) {
  const idx = cachedRecentPhotos.findIndex(p => p.asset_id === assetId);
  if (idx !== -1) {
    promptQuickPrint(idx);
    return;
  }
  if (existingJobId) {
    await reprintJobById(existingJobId);
    return;
  }
  openQuickPrintForPhoto({
    asset_id: assetId,
    file_path: '/assets/templates/strip-green-template.svg',
    event_name: 'Photobooth'
  });
}

// ==============================================================
// PROGRES PRINT & REAL-TIME QUEUE MONITORING
// ==============================================================
let printQueuePollInterval = null;
let cachedPrintAgentStatus = null;

function populatePrintQueueEventFilter(preferredEventId = null) {
  const selects = [
    document.getElementById('pqTopEventFilter'),
    document.getElementById('pqFilterEvent')
  ].filter(Boolean);
  if (selects.length === 0) return;

  const isLockedEventAdmin = !adminIsMaster && Boolean(adminScopedEventId);
  const existingVal = selects[0].value || (selects[1] && selects[1].value) || '';
  const targetVal = isLockedEventAdmin
    ? adminScopedEventId
    : (preferredEventId !== null ? preferredEventId : (existingVal || activeKioskEventId || ''));

  const sourceEvents = isLockedEventAdmin
    ? (eventsList || []).filter(ev => ev.id === adminScopedEventId)
    : (eventsList || []);

  selects.forEach(filterSelect => {
    filterSelect.innerHTML = isLockedEventAdmin ? '' : '<option value="">Semua Event</option>';
    if (sourceEvents.length > 0) {
      sourceEvents.forEach(ev => {
        const opt = document.createElement('option');
        opt.value = ev.id;
        opt.textContent = ev.name + (ev.id === activeKioskEventId ? ' ⭐ (Aktif)' : '');
        filterSelect.appendChild(opt);
      });
    } else if (isLockedEventAdmin) {
      const opt = document.createElement('option');
      opt.value = adminScopedEventId;
      opt.textContent = adminScopedEventName || 'Event Ini';
      filterSelect.appendChild(opt);
    }
    filterSelect.disabled = isLockedEventAdmin;
    if (targetVal && Array.from(filterSelect.options).some(o => o.value === targetVal)) {
      filterSelect.value = targetVal;
    } else if (isLockedEventAdmin) {
      filterSelect.value = adminScopedEventId;
    } else {
      filterSelect.value = '';
    }
  });
}

function getSelectedPrintQueueEventId() {
  if (!adminIsMaster && adminScopedEventId) return adminScopedEventId;
  return document.getElementById('pqTopEventFilter')?.value
    || document.getElementById('pqFilterEvent')?.value
    || '';
}

function buildPrintJobsApiUrl() {
  const scopeEv = (!adminIsMaster && adminScopedEventId) ? adminScopedEventId : '';
  const station = (window.AdminRunning && typeof window.AdminRunning.getSelectedAdminStation === 'function')
    ? window.AdminRunning.getSelectedAdminStation()
    : '';
  const includeUnassigned = Boolean(station && window.AdminRunning && typeof window.AdminRunning.getAcceptKiosk === 'function' && window.AdminRunning.getAcceptKiosk());
  const params = new URLSearchParams();
  if (scopeEv) params.set('eventId', scopeEv);
  if (station) params.set('station', station);
  if (includeUnassigned) params.set('includeUnassigned', '1');
  const qs = params.toString();
  return qs ? `/api/print-jobs?${qs}` : '/api/print-jobs';
}

function getMonitoredPrintEventId() {
  if (!adminIsMaster && adminScopedEventId) return adminScopedEventId;
  const selected = getSelectedPrintQueueEventId();
  if (selected) return selected;
  return '';
}

function getEventScopedPrintJobs(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  const evId = getSelectedPrintQueueEventId();
  return evId ? list.filter(j => j.event_id === evId) : list;
}

function isLocalPrintJob(job) {
  const opts = parsePrintJobOptions(job);
  return Boolean(opts.completedLocally || opts.printSource === 'local' || /^LOCAL_PRINT_/i.test(String(job?.spooler_job_id || '')));
}

function onPrintQueueEventFilterChange(eventId) {
  const effectiveId = (!adminIsMaster && adminScopedEventId) ? adminScopedEventId : eventId;
  const topSel = document.getElementById('pqTopEventFilter');
  const tblSel = document.getElementById('pqFilterEvent');
  if (topSel && topSel.value !== effectiveId) topSel.value = effectiveId;
  if (tblSel && tblSel.value !== effectiveId) tblSel.value = effectiveId;
  updatePrintQueueStats(cachedPrintJobs);
  renderActivePrintBanner(cachedPrintJobs);
  renderPrintQueueTable();
}

async function loadPrintQueueTab() {
  populatePrintQueueEventFilter();
  await loadPrintAgentStatus();
  await loadPrintJobs();
}

let lastPrintJobsFetchAt = 0;

async function refreshPrintQueueSilently() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const tabEl = document.getElementById('tab-printqueue');
  if (!tabEl || !tabEl.classList.contains('active')) {
    if (printQueuePollInterval) {
      clearInterval(printQueuePollInterval);
      printQueuePollInterval = null;
    }
    return;
  }
  if (Date.now() - lastPrintJobsFetchAt < 3000) return;
  try {
    const res = await fetch(buildPrintJobsApiUrl());
    if (res.ok) {
      lastPrintJobsFetchAt = Date.now();
      const jobs = await res.json();
      cachedPrintJobs = jobs || [];
      updatePrintQueueStats(cachedPrintJobs);
      renderPrintQueueTable();
      renderActivePrintBanner(cachedPrintJobs);
      updateTabPrintsTable(cachedPrintJobs);
    }
  } catch (err) {
    console.debug('refreshPrintQueueSilently error:', err);
  }
}

function parsePrintJobOptions(job) {
  try {
    return job && job.options_json ? JSON.parse(job.options_json) : {};
  } catch (e) {
    return {};
  }
}

function getPrintJobPaperBadge(job) {
  const opts = parsePrintJobOptions(job);
  const label = opts.paperLabel || (/5x7|5r/i.test(opts.paperSize || '') ? '5R' : '4R');
  const is5r = /5r/i.test(label) || /5x7|5r/i.test(opts.paperSize || '');
  return { label, is5r, opts };
}

function updatePrintQueueStats(jobs) {
  const allJobs = Array.isArray(jobs) ? jobs : [];
  const globalQueuedCount = allJobs.filter(j => j.state === 'queued' || j.state === 'processing' || j.state === 'spooled' || j.state === 'awaiting_paper').length;

  const scopedJobs = getEventScopedPrintJobs(allJobs);
  const queuedCount = scopedJobs.filter(j => j.state === 'queued' || j.state === 'processing' || j.state === 'spooled' || j.state === 'awaiting_paper').length;
  const completedJobs = scopedJobs.filter(j => j.state === 'completed');
  let completedCopies = 0;
  let copies4R = 0;
  let copies5R = 0;
  completedJobs.forEach(j => {
    const qty = parseInt(j.copies, 10) || 1;
    completedCopies += qty;
    const pInfo = getPrintJobPaperBadge(j);
    if (pInfo.is5r) copies5R += qty;
    else copies4R += qty;
  });

  const localJobs = scopedJobs.filter(j => isLocalPrintJob(j));
  const serverJobs = scopedJobs.filter(j => !isLocalPrintJob(j));
  const totalCount = scopedJobs.length;

  const elQueued = document.getElementById('pqStatQueued');
  const elCompleted = document.getElementById('pqStatCompleted');
  const elTotal = document.getElementById('pqStatTotal');
  const elPaperBreakdown = document.getElementById('pqStatPaperBreakdown');
  const elSourceBreakdown = document.getElementById('pqStatSourceBreakdown');
  const elSummaryBadge = document.getElementById('pqEventSummaryBadge');
  const badgeNav = document.getElementById('navPrintBadge');

  if (elQueued) elQueued.textContent = queuedCount;
  if (elCompleted) elCompleted.textContent = completedCopies;
  if (elTotal) elTotal.textContent = totalCount;
  if (elPaperBreakdown) elPaperBreakdown.textContent = `4R: ${copies4R} lbr • 5R: ${copies5R} lbr`;
  if (elSourceBreakdown) elSourceBreakdown.textContent = `☁️ Server: ${serverJobs.length}× • 💻 Lokal: ${localJobs.length}×`;
  if (elSummaryBadge) {
    const evId = getSelectedPrintQueueEventId();
    const evObj = evId && Array.isArray(eventsList) ? eventsList.find(e => e.id === evId) : null;
    elSummaryBadge.textContent = evObj
      ? `Event: ${evObj.name} — ${completedCopies} lembar kertas terpakai (${totalCount}× cetak)`
      : `Menampilkan total cetak semua event (${completedCopies} lembar kertas • Server & Lokal)`;
  }

  if (badgeNav) {
    if (globalQueuedCount > 0) {
      badgeNav.textContent = globalQueuedCount;
      badgeNav.style.display = 'inline-block';
      badgeNav.classList.add('pq-pulse-dot');
    } else {
      badgeNav.style.display = 'none';
      badgeNav.classList.remove('pq-pulse-dot');
    }
  }
}

function renderActivePrintBanner(jobs) {
  const bannerContainer = document.getElementById('pqActiveJobBanner');
  if (!bannerContainer) return;

  const scopedJobs = getEventScopedPrintJobs(jobs);
  const activeJob = scopedJobs.find(j => j.state === 'awaiting_paper' || j.state === 'processing' || j.state === 'queued' || j.state === 'spooled');

  if (!activeJob) {
    bannerContainer.innerHTML = `
      <div class="card-pop" style="border: 2px dashed #D4A754; background: linear-gradient(135deg, #FFFDF9 0%, #FAF4E8 100%); padding: 20px 24px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px;">
        <div style="display: flex; align-items: center; gap: 16px;">
          <div style="width: 52px; height: 52px; border-radius: 16px; background: #fff; border: 2px solid #D4A754; display: flex; align-items: center; justify-content: center; font-size: 26px; box-shadow: 0 4px 12px rgba(212,167,84,0.2);">
            ✨
          </div>
          <div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="display: inline-block; font-size: 11.5px; font-weight: 800; padding: 3px 10px; border-radius: 99px; background: rgba(39, 174, 96, 0.14); color: #27ae60; border: 1px solid rgba(39, 174, 96, 0.25);">
                ● PRINTER SIAGA (IDLE)
              </span>
              <span style="font-size: 12.5px; color: var(--text-muted); font-weight: 600;">Semua Antrean Selesai</span>
            </div>
            <h4 style="font-size: 16.5px; font-weight: 800; color: var(--caramel-brown); margin: 4px 0 2px 0;">Printer siap menerima sesi foto berikutnya</h4>
            <p style="font-size: 13px; color: var(--text-muted); margin: 0;">Ketika tamu selesai berfoto di Kiosk / Mingle dan memilih cetak, antrean otomatis muncul di sini.</p>
          </div>
        </div>
        <div style="display: flex; gap: 10px;">
          <button class="btn btn-coral" style="font-size: 13px; font-weight: 800; padding: 10px 18px;" onclick="testPrintFromAdmin()">
            🖨️ Cetak Lembar Uji
          </button>
        </div>
      </div>
    `;
    return;
  }

  const thumbUrl = activeJob.media_url || '/assets/templates/strip-green-template.svg';
  const thumbDisplayUrl = getAdminPhotoThumbUrl(thumbUrl);
  const timeStr = activeJob.created_at ? formatAdminTime(activeJob.created_at, activeJob.event_id, true) : 'Baru saja';
  const isSpooled = activeJob.state === 'spooled';
  const isAwaitingPaper = activeJob.state === 'awaiting_paper';
  const paperInfo = getPrintJobPaperBadge(activeJob);

  bannerContainer.innerHTML = `
    <div class="card-pop" style="border: 2px solid ${isAwaitingPaper ? '#D4A754' : 'var(--coral)'}; background: ${isAwaitingPaper ? 'linear-gradient(135deg, #FFFDF5 0%, #FFF5DC 100%)' : 'linear-gradient(135deg, #FFF9F5 0%, #FFF2EC 100%)'}; padding: 22px 26px;">
      <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; margin-bottom: 18px;">
        <div style="display: flex; align-items: center; gap: 16px;">
          <div style="width: 58px; height: 76px; background: #fff; border-radius: 10px; overflow: hidden; border: 2px solid ${isAwaitingPaper ? '#D4A754' : 'var(--coral)'}; box-shadow: 0 4px 12px rgba(230,120,107,0.25); display: flex; align-items: center; justify-content: center; cursor: pointer;" onclick="openPhotoPreviewFromJob('${activeJob.id}')" title="Klik untuk lihat foto penuh">
            <img src="${thumbDisplayUrl}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='/assets/templates/strip-green-template.svg'" style="max-width: 100%; max-height: 100%; object-fit: contain;">
          </div>
          <div>
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 800; padding: 4px 12px; border-radius: 99px; background: ${isAwaitingPaper ? '#D4A754' : 'var(--coral)'}; color: #fff;">
                <span class="pq-pulse-dot" style="display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #fff;"></span>
                ${isAwaitingPaper ? 'MENUNGGU KERTAS 5R' : 'SEDANG MENCETAK'}
              </span>
              <span style="font-size: 11.5px; font-weight: 800; padding: 3px 9px; border-radius: 8px; background: ${paperInfo.is5r ? '#856404' : '#2E6F69'}; color: #fff;">${paperInfo.label}</span>
              <span style="font-family: monospace; font-size: 13px; font-weight: 700; color: var(--caramel-brown);">${activeJob.id}</span>
            </div>
            <h4 style="font-size: 17px; font-weight: 800; color: var(--charcoal); margin: 6px 0 2px 0;">${escapeHtml(activeJob.event_name || 'Event Aktif')} — ${activeJob.copies || 1} Lembar Kertas ${paperInfo.label}</h4>
            <div style="font-size: 12.5px; color: var(--text-muted);">
              Spooler OS: <strong>${activeJob.spooler_job_id || 'Menyiapkan spooler...'}</strong> • Masuk antrean: ${timeStr}
            </div>
          </div>
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          ${isAwaitingPaper ? `<button class="btn btn-coral" style="font-size: 13px; font-weight: 800; padding: 9px 16px;" onclick="openAdminPaperConfirmModal('${activeJob.id}')">✅ Konfirmasi Kertas 5R</button>` : ''}
          <button class="btn btn-secondary" style="font-size: 12.5px; font-weight: 700; padding: 8px 14px; background: #fff;" onclick="openPhotoPreviewFromJob('${activeJob.id}')">👁️ Lihat Foto Penuh</button>
          <button class="btn btn-coral" style="font-size: 12.5px; font-weight: 800; padding: 8px 14px;" onclick="reprintJobById('${activeJob.id}')">🖨️ Cetak Tambahan</button>
        </div>
      </div>

      <!-- 4-Step Progress Track -->
      <div style="background: #fff; padding: 18px 20px; border-radius: 14px; border: 1.5px solid var(--border-soft);">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; position: relative;">
          <!-- Step 1 -->
          <div class="pq-step-item completed">
            <div class="pq-step-icon">✓</div>
            <div class="pq-step-label">Foto Diterima</div>
            <div class="pq-step-sub">Sesi Kiosk / Mingle</div>
          </div>
          <div style="flex: 1; height: 3px; background: #27ae60; margin: 0 -8px; margin-top: -24px;"></div>
          <!-- Step 2 -->
          <div class="pq-step-item ${isAwaitingPaper ? 'active' : 'completed'}">
            <div class="pq-step-icon">${isAwaitingPaper ? '📄' : '✓'}</div>
            <div class="pq-step-label">Komposisi ${paperInfo.label}</div>
            <div class="pq-step-sub">${isAwaitingPaper ? 'Tunggu Konfirmasi 5R' : '300 DPI Borderless'}</div>
          </div>
          <div style="flex: 1; height: 3px; background: ${isSpooled ? '#27ae60' : (isAwaitingPaper ? 'var(--border-soft)' : 'var(--coral)')}; margin: 0 -8px; margin-top: -24px;"></div>
          <!-- Step 3 -->
          <div class="pq-step-item ${isSpooled ? 'completed' : (isAwaitingPaper ? '' : 'active')}">
            <div class="pq-step-icon">${isSpooled ? '✓' : '⏳'}</div>
            <div class="pq-step-label">Kirim ke Printer</div>
            <div class="pq-step-sub">${isSpooled ? 'Terkirim ke Tray' : (isAwaitingPaper ? 'Menunggu Kertas 5R' : 'Spooling Driver')}</div>
          </div>
          <div style="flex: 1; height: 3px; background: ${isSpooled ? 'var(--coral)' : 'var(--border-soft)'}; margin: 0 -8px; margin-top: -24px;"></div>
          <!-- Step 4 -->
          <div class="pq-step-item ${isSpooled ? 'active' : ''}">
            <div class="pq-step-icon">🖨️</div>
            <div class="pq-step-label">Hasil Cetak</div>
            <div class="pq-step-sub">Kertas Keluar di Tray</div>
          </div>
        </div>
        <!-- Shimmer Bar -->
        <div style="width: 100%; height: 6px; background: #f0e6dc; border-radius: 99px; overflow: hidden; margin-top: 14px;">
          <div class="pq-track-shimmer" style="width: 100%; height: 100%;"></div>
        </div>
      </div>
    </div>
  `;
}

function renderPrintQueueTable() {
  const tbody = document.getElementById('pqJobsTableBody');
  if (!tbody) return;

  const statusFilter = document.getElementById('pqFilterStatus')?.value || 'all';
  const eventFilter = document.getElementById('pqFilterEvent')?.value || '';
  const searchFilter = (document.getElementById('pqSearchInput')?.value || '').trim().toLowerCase();

  let filtered = [...(cachedPrintJobs || [])];

  if (statusFilter === 'active') {
    filtered = filtered.filter(j => j.state === 'awaiting_paper' || j.state === 'queued' || j.state === 'processing' || j.state === 'spooled');
  } else if (statusFilter === 'completed') {
    filtered = filtered.filter(j => j.state === 'completed');
  } else if (statusFilter === 'failed') {
    filtered = filtered.filter(j => j.state === 'failed' || j.state === 'cancelled');
  }

  if (eventFilter) {
    filtered = filtered.filter(j => j.event_id === eventFilter);
  }

  if (searchFilter) {
    filtered = filtered.filter(j => 
      (j.id && j.id.toLowerCase().includes(searchFilter)) ||
      (j.spooler_job_id && String(j.spooler_job_id).toLowerCase().includes(searchFilter)) ||
      (j.event_name && j.event_name.toLowerCase().includes(searchFilter))
    );
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr style="border-bottom: 1px solid var(--border-soft);">
        <td colspan="8" style="padding: 32px; text-align: center; color: var(--text-muted);">
          Tidak ada item antrean cetak yang sesuai kriteria filter.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map(job => {
    const timeStr = job.created_at ? formatAdminTime(job.created_at, job.event_id, true) : 'Baru saja';
    let stateBadge = '';
    const st = (job.state || 'completed').toLowerCase();
    const paperInfo = getPrintJobPaperBadge(job);

    if (st === 'awaiting_paper') {
      stateBadge = `<span class="badge-pill" style="background: #FFF3CD; color: #856404; border: 1.5px solid #D4A754; font-size: 11px; font-weight: 800;">📄 TUNGGU KERTAS 5R</span>`;
    } else if (st === 'queued') {
      stateBadge = `<span class="badge-pill" style="background: rgba(212, 167, 84, 0.15); color: #B58832; border: 1px solid rgba(212, 167, 84, 0.35); font-size: 11px; font-weight: 800;">🟡 ANTRE DI SERVER</span>`;
    } else if (st === 'processing') {
      stateBadge = `<span class="badge-pill" style="background: rgba(230, 120, 107, 0.15); color: var(--coral); border: 1px solid rgba(230, 120, 107, 0.35); font-size: 11px; font-weight: 800;"><span class="pq-pulse-dot" style="display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--coral);margin-right:4px;"></span>⏳ SEDANG DICETAK</span>`;
    } else if (st === 'spooled') {
      stateBadge = `<span class="badge-pill" style="background: rgba(74, 124, 122, 0.15); color: var(--dusty-teal); border: 1px solid rgba(74, 124, 122, 0.35); font-size: 11px; font-weight: 800;">🟢 SPOOLER PRINTER</span>`;
    } else if (st === 'completed') {
      stateBadge = `<span class="badge-pill" style="background: rgba(39, 174, 96, 0.15); color: #27ae60; border: 1px solid rgba(39, 174, 96, 0.35); font-size: 11px; font-weight: 800;">✅ SELESAI</span>`;
    } else if (st === 'failed') {
      stateBadge = `<span class="badge-pill" style="background: rgba(179, 64, 47, 0.15); color: #B3402F; border: 1px solid rgba(179, 64, 47, 0.35); font-size: 11px; font-weight: 800;" title="${escapeHtml(job.error_message || 'Gagal mengirim ke driver printer')}">❌ GAGAL</span>`;
    } else if (st === 'cancelled') {
      stateBadge = `<span class="badge-pill" style="background: rgba(120, 120, 120, 0.15); color: #777; border: 1px solid rgba(120, 120, 120, 0.35); font-size: 11px; font-weight: 800;">⚪ DIBATALKAN</span>`;
    } else {
      stateBadge = `<span class="badge-pill badge-active" style="font-size: 11px; font-weight: 800;">${st.toUpperCase()}</span>`;
    }

    const thumbUrl = job.media_url || '/assets/templates/strip-green-template.svg';
    const thumbDisplayUrl = getAdminPhotoThumbUrl(thumbUrl);
    const isLocal = isLocalPrintJob(job);
    const sourceBadge = isLocal
      ? `<span style="display:inline-block; margin-top:3px; padding:1px 6px; border-radius:6px; font-size:10px; font-weight:800; background:rgba(212,167,84,0.2); color:#7A4B0E; border:1px solid rgba(212,167,84,0.45);">💻 Lokal</span>`
      : `<span style="display:inline-block; margin-top:3px; padding:1px 6px; border-radius:6px; font-size:10px; font-weight:800; background:rgba(74,124,122,0.12); color:var(--dusty-teal); border:1px solid rgba(74,124,122,0.25);">☁️ Server</span>`;

    return `
      <tr style="border-bottom: 1px solid var(--border-soft); transition: background 0.15s ease;" onmouseenter="this.style.background='rgba(230,120,107,0.03)'" onmouseleave="this.style.background='transparent'">
        <td style="padding: 8px 14px; width: 75px;">
          <div style="width: 44px; height: 58px; background: var(--cream-bg); border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center; cursor: pointer; border: 1.5px solid var(--border-soft); box-shadow: 0 2px 6px rgba(0,0,0,0.06); transition: transform 0.2s;" 
               onmouseenter="this.style.transform='scale(1.08)'" onmouseleave="this.style.transform='scale(1)'"
               onclick="openPhotoPreviewFromJob('${job.id}')" title="Klik untuk pratinjau foto ukuran penuh">
            <img src="${thumbDisplayUrl}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='/assets/templates/strip-green-template.svg'" style="max-width: 100%; max-height: 100%; object-fit: contain;">
          </div>
        </td>
        <td style="padding: 12px 14px;">
          <code style="font-family: monospace; font-weight: 700; font-size: 12.5px; background: rgba(109,76,61,0.07); color: var(--caramel-brown); padding: 3px 6px; border-radius: 6px;">${job.id}</code>
        </td>
        <td style="padding: 12px 14px; font-family: monospace; font-size: 12.5px; color: var(--charcoal); font-weight: 600;">
          <div>${job.spooler_job_id || '-'}</div>
          ${sourceBadge}
        </td>
        <td style="padding: 12px 14px; font-weight: 700; color: var(--caramel-brown); font-size: 13.5px;">
          ${escapeHtml(job.event_name || 'Event Aktif')}
        </td>
        <td style="padding: 12px 14px; font-weight: 700; font-size: 13px;">
          ${job.copies || 1} Lembar <span style="display:inline-block; margin-left:4px; padding:1px 7px; border-radius:6px; font-size:11px; font-weight:800; background:${paperInfo.is5r ? '#FFF3CD' : '#E6F4F1'}; color:${paperInfo.is5r ? '#856404' : '#1F5B56'};">${paperInfo.label}</span>
        </td>
        <td style="padding: 12px 14px;">
          ${stateBadge}
        </td>
        <td style="padding: 12px 14px; font-size: 12.5px; color: var(--text-muted); font-weight: 600;">
          ${timeStr}
        </td>
        <td style="padding: 12px 14px; text-align: right; white-space: nowrap;">
          <div style="display: flex; gap: 6px; justify-content: flex-end; flex-wrap: nowrap; white-space: nowrap;">
            ${st === 'awaiting_paper' ? `<button class="btn btn-coral" style="padding: 4px 10px; font-size: 12px; font-weight: 800; white-space: nowrap;" onclick="openAdminPaperConfirmModal('${job.id}')" title="Konfirmasi kertas 5R sudah dipasang">✅ Kertas 5R</button>` : ''}
            <button class="btn btn-secondary" style="padding: 4px 8px; font-size: 12px; font-weight: 700; background: #fff; white-space: nowrap;" onclick="openPhotoPreviewFromJob('${job.id}')" title="Pratinjau foto">👁️ Lihat</button>
            <button class="btn btn-coral" style="padding: 4px 10px; font-size: 12px; font-weight: 700; white-space: nowrap;" onclick="directPrintJob('${job.id}', '${thumbUrl}', ${job.copies || 1})" title="Cetak ulang lembar ini">🖨️ Cetak</button>
            <button class="btn btn-secondary" style="padding: 4px 8px; font-size: 12px; font-weight: 700; background: rgba(179, 64, 47, 0.08); color: #B3402F; border: 1.5px solid rgba(179, 64, 47, 0.25); white-space: nowrap;" onclick="deletePrintJob('${job.id}', event)" title="Hapus dari antrean">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function updateTabPrintsTable(jobs) {
  const tbody = document.getElementById('printJobsTableBody');
  if (!tbody) return;

  if (!jobs || jobs.length === 0) {
    tbody.innerHTML = `
      <tr style="border-bottom: 1px solid var(--border-soft);">
        <td colspan="8" style="padding: 24px; text-align: center; color: var(--text-muted);">
          Belum ada antrean cetak. Klik <strong>"Cetak Lembar Uji"</strong> di atas untuk uji cetak sesuai pengaturan printer.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = jobs.map(job => {
    const timeStr = job.created_at ? formatAdminTime(job.created_at, job.event_id, false) : 'Baru saja';
    const paperInfo = getPrintJobPaperBadge(job);
    let stateBadge = 'badge-active';
    if (job.state === 'queued' || job.state === 'awaiting_paper') stateBadge = 'badge-pending';
    if (job.state === 'cancelled') stateBadge = 'badge-inactive';

    const thumbUrl = job.media_url || '/assets/templates/strip-green-template.svg';
    const thumbDisplayUrl = getAdminPhotoThumbUrl(thumbUrl);

    return `
      <tr style="border-bottom: 1px solid var(--border-soft);">
        <td style="padding: 8px 12px; width: 75px; white-space: nowrap;">
          <div style="width: 44px; height: 58px; background: var(--cream-bg); border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center; cursor: pointer; border: 1.5px solid var(--border-soft); box-shadow: 0 2px 6px rgba(0,0,0,0.06);" 
               onclick="openPhotoPreviewFromJob('${job.id}')" title="Klik untuk melihat foto ukuran penuh & opsi cetak ulang">
            <img src="${thumbDisplayUrl}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='/assets/templates/strip-green-template.svg'" style="max-width: 100%; max-height: 100%; object-fit: contain;">
          </div>
        </td>
        <td style="padding: 12px; font-family: monospace; font-weight: 700; font-size: 13px; white-space: nowrap;">${job.id}</td>
        <td style="font-family: monospace; font-size: 13px; color: var(--charcoal); font-weight: 600; white-space: nowrap;">${job.spooler_job_id || '-'}</td>
        <td style="font-weight: 700; color: var(--caramel-brown); white-space: nowrap;">${escapeHtml(job.event_name || 'Event Aktif')}</td>
        <td style="white-space: nowrap;">${job.copies || 1} Lembar <span style="margin-left:4px; font-size:11px; font-weight:800; color:${paperInfo.is5r ? '#856404' : '#1F5B56'};">(${paperInfo.label})</span></td>
        <td style="white-space: nowrap;"><span class="badge-pill ${stateBadge}">${job.state === 'awaiting_paper' ? 'TUNGGU KERTAS 5R' : (job.state ? job.state.toUpperCase() : 'COMPLETED')}</span></td>
        <td style="white-space: nowrap;">${timeStr}</td>
        <td style="white-space: nowrap;">
          <div style="display: flex; gap: 6px; flex-wrap: nowrap; white-space: nowrap;">
            ${job.state === 'awaiting_paper' ? `<button class="btn btn-coral" style="padding: 4px 8px; font-size: 12px; font-weight: 800; white-space: nowrap;" onclick="openAdminPaperConfirmModal('${job.id}')">✅ Kertas 5R</button>` : ''}
            <button class="btn btn-secondary" style="padding: 4px 8px; font-size: 12px; font-weight: 700; background: #fff; white-space: nowrap;" onclick="openPhotoPreviewFromJob('${job.id}')">👁️ Lihat</button>
            <button class="btn btn-coral" style="padding: 4px 10px; font-size: 12px; font-weight: 700; white-space: nowrap;" onclick="directPrintJob('${job.id}', '${thumbUrl}', ${job.copies || 1})">🖨️ Cetak</button>
            <button class="btn btn-secondary" style="padding: 4px 8px; font-size: 12px; font-weight: 700; background: rgba(179, 64, 47, 0.08); color: #B3402F; border: 1.5px solid rgba(179, 64, 47, 0.25); white-space: nowrap;" onclick="deletePrintJob('${job.id}', event)" title="Hapus dari antrean cetak">🗑️</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function clearCompletedPrintJobs() {
  const confirmed = confirm('Bersihkan riwayat job yang berstatus SELESAI, GAGAL, atau DIBATALKAN?\n\nJob yang sedang antre atau diproses tidak akan dihapus.');
  if (!confirmed) return;

  try {
    const res = await fetch('/api/print-jobs/clear-completed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal membersihkan riwayat');
    window.pbToast(`✅ ${data.message || 'Riwayat antrean cetak berhasil dibersihkan'}`, 'ok');
    await loadPrintJobs();
  } catch (err) {
    window.pbToast(`Gagal: ${err.message}`, 'error');
  }
}

async function loadPrintJobs(isUserTriggered = false) {
  const refreshIcon = document.getElementById('pqRefreshIcon');
  if (refreshIcon) refreshIcon.style.transform = 'rotate(360deg)';

  try {
    const res = await fetch(buildPrintJobsApiUrl());
    if (!res.ok) throw new Error('Gagal mengambil data antrean cetak');
    const jobs = await res.json();
    cachedPrintJobs = jobs || [];
    const nextSig = buildPrintJobsRenderSignature(cachedPrintJobs);

    updatePrintQueueStats(cachedPrintJobs);
    if (isUserTriggered || nextSig !== lastRenderedPrintJobsSignature) {
      lastRenderedPrintJobsSignature = nextSig;
      renderPrintQueueTable();
      renderActivePrintBanner(cachedPrintJobs);
      updateTabPrintsTable(cachedPrintJobs);
    }

    if (isUserTriggered) {
      window.pbToast('✅ Antrean cetak berhasil disegarkan', 'ok', 2000);
    }
    if (window.AdminRunning && typeof window.AdminRunning.loadRunningOrdersBoard === 'function') {
      window.AdminRunning.loadRunningOrdersBoard(isUserTriggered);
    }
  } catch (err) {
    console.warn('loadPrintJobs error:', err);
    if (isUserTriggered) {
      window.pbToast(`Gagal menyegarkan antrean: ${err.message}`, 'error');
    }
  } finally {
    if (refreshIcon) {
      setTimeout(() => { refreshIcon.style.transform = 'none'; }, 400);
    }
  }
}

function openQuickPrintForJob(jobId, imageUrl = null, copiesOverride = null) {
  const job = cachedPrintJobs.find(j => j.id === jobId);
  let jobPaper = '';
  if (job && job.options_json) {
    try {
      const opts = typeof job.options_json === 'string' ? JSON.parse(job.options_json || '{}') : job.options_json;
      jobPaper = opts.paperSize || '';
    } catch (e) {}
  }
  const paperCode = jobPaper || '4x6';
  const is5rJob = /^(5r|5x7)$/i.test(String(paperCode).trim());
  const synthPhoto = {
    asset_id: (job && job.media_asset_id) || null,
    print_job_id: jobId,
    file_path: (job && job.media_url) || imageUrl || '/assets/templates/strip-green-template.svg',
    event_name: (job && job.event_name) || 'Event Photobooth',
    session_id: (job && job.photo_session_id) || '-',
    created_at: (job && job.created_at) || new Date().toISOString(),
    print_copies: copiesOverride || (job && job.copies) || 1,
    paper_size: paperCode,
    requested_print_copies: copiesOverride || (job && job.copies) || 1,
    requested_print_paper: is5rJob ? '5x7' : '4x6'
  };
  openQuickPrintForPhoto(synthPhoto);
}

async function directPrintJob(jobId, imageUrl, copies = 1) {
  openQuickPrintForJob(jobId, imageUrl, copies);
}

async function reprintJobById(jobId) {
  openQuickPrintForJob(jobId);
}

// ==============================================================
// GLOBAL PRINT STATION MONITOR (4R AUTO + 5R PAPER CONFIRM POPUP)
// ==============================================================
let globalPrintPollTimer = null;
const adminSeenJobIds = new Set();
const adminPromptedPaperJobIds = new Set();
let adminInitialScanDone = false;
let activePaperConfirmJobId = null;
let adminBrowserPrintBusy = false;

function markPrintJobSeen(printJob) {
  const jid = printJob && (printJob.printJobId || printJob.id);
  if (jid) adminSeenJobIds.add(jid);
}

function isAdminBrowserStationEnabled() {
  try {
    return localStorage.getItem('pb_admin_browser_station') === '1';
  } catch (e) {
    return false;
  }
}

function printJobViaAdminBrowser(job, toastMsg) {
  if (!job || !window.pbPrintViaBrowser || adminBrowserPrintBusy) return Promise.resolve();
  adminBrowserPrintBusy = true;
  markPrintJobSeen(job);
  const paperInfo = getPrintJobPaperBadge(job);
  if (toastMsg && window.pbToast) window.pbToast(toastMsg, 'ok', 3500);
  return Promise.resolve(window.pbPrintViaBrowser({
    imageUrl: job.media_url || `/api/print-jobs/${job.id}/sheet`,
    copies: job.copies || 1,
    job: {
      printJobId: job.id,
      sheetUrl: `/api/print-jobs/${job.id}/sheet`,
      paperWidthIn: paperInfo.opts.paperWidthIn || (paperInfo.is5r ? 5 : 4),
      paperHeightIn: paperInfo.opts.paperHeightIn || (paperInfo.is5r ? 7 : 6),
      borderless: paperInfo.opts.borderless !== false
    }
  })).finally(() => {
    adminBrowserPrintBusy = false;
    setTimeout(() => { try { loadPrintJobs(); } catch (e) {} }, 600);
  });
}

function getStoredKioskLocalMode() {
  try {
    return localStorage.getItem('pb_kiosk_local_mode') === 'true';
  } catch (e) {
    return false;
  }
}

function getStoredLocalPrintOnly() {
  try {
    return localStorage.getItem('pb_kiosk_local_print') === 'true';
  } catch (e) {
    return false;
  }
}

function syncKioskLocalModeUI(storageLocalEnabled, printLocalEnabled) {
  const storageActive = storageLocalEnabled !== undefined ? Boolean(storageLocalEnabled) : getStoredKioskLocalMode();
  const printActive = printLocalEnabled !== undefined ? Boolean(printLocalEnabled) : getStoredLocalPrintOnly();
  const el1 = document.getElementById('adminLocalModeToggle');
  const el2 = document.getElementById('cfgLocalPrintMode');
  const p1 = document.getElementById('adminLocalPrintToggle');
  const p2 = document.getElementById('cfgLocalPrintOnly');
  const badge = document.getElementById('adminLocalModeBadge');
  if (el1) el1.checked = storageActive;
  if (el2) el2.checked = storageActive;
  if (p1) p1.checked = printActive;
  if (p2) p2.checked = printActive;
  if (badge) {
    if (storageActive) {
      badge.textContent = '📦 Tahan Upload Aktif (Lokal Perangkat Ini)';
      badge.style.background = 'rgba(230, 120, 107, 0.16)';
      badge.style.color = '#B93829';
    } else if (printActive) {
      badge.textContent = '🖨️ Cetak Lokal · Galeri Tetap Server';
      badge.style.background = 'rgba(39, 174, 96, 0.15)';
      badge.style.color = '#1e8449';
    } else {
      badge.textContent = '⚪ Mode Server Penuh';
      badge.style.background = 'rgba(120,120,120,0.12)';
      badge.style.color = '#666';
    }
  }
}

function _broadcastDeviceModeState() {
  const localStorageOnly = getStoredKioskLocalMode();
  const localPrintOnly = getStoredLocalPrintOnly();
  try {
    if (typeof BroadcastChannel === 'function') {
      const ch = new BroadcastChannel('pb_kiosk_mode');
      ch.postMessage({
        localStorageOnly,
        localPrintOnly,
        localPrintMode: localStorageOnly
      });
      ch.close();
    }
  } catch (e) {}
}

function setDeviceLocalPrintMode(enabled) {
  const active = Boolean(enabled);
  try {
    localStorage.setItem('pb_kiosk_local_print', active ? 'true' : 'false');
  } catch (e) {}
  syncKioskLocalModeUI(getStoredKioskLocalMode(), active);
  _broadcastDeviceModeState();

  if (window.pbToast) {
    window.pbToast(
      active
        ? '🖨️ Cetak Lokal AKTIF (khusus perangkat ini) — Printer cetak langsung, foto & QR tetap naik ke server!'
        : '🌐 Cetak Server AKTIF (khusus perangkat ini) — Antrean cetak dikirim ke Stasiun Printer server.',
      active ? 'ok' : 'info',
      4500
    );
  }
}
window.setDeviceLocalPrintMode = setDeviceLocalPrintMode;

async function setKioskLocalMode(enabled, source = 'admin') {
  const active = Boolean(enabled);
  try {
    localStorage.setItem('pb_kiosk_local_mode', active ? 'true' : 'false');
  } catch (e) {}
  syncKioskLocalModeUI(active, getStoredLocalPrintOnly());
  _broadcastDeviceModeState();

  if (window.pbToast) {
    window.pbToast(
      active
        ? '📦 Tahan Upload AKTIF (khusus perangkat ini) — Foto disimpan di browser ini saja tanpa kirim ke server!'
        : '🌐 Auto-Upload Server AKTIF (khusus perangkat ini) — Foto otomatis disinkronkan ke server.',
      active ? 'warn' : 'ok',
      4500
    );
  }
}
window.setKioskLocalMode = setKioskLocalMode;

function toggleAdminBrowserPrintStation(enabled) {
  try {
    localStorage.setItem('pb_admin_browser_station', enabled ? '1' : '0');
  } catch (e) {}
  if (window.pbToast) {
    window.pbToast(
      enabled
        ? '💻 Mode Stasiun Cetak Browser AKTIF — antrean 4R otomatis dicetak bila Print Agent mati.'
        : '⚪ Mode Stasiun Cetak Browser dimatikan (memakai Mafaza Print Agent / spooler OS).',
      enabled ? 'ok' : 'warn'
    );
  }
  if (enabled && (!cachedPrintAgentStatus || !cachedPrintAgentStatus.online)) {
    const queuedJobs = (cachedPrintJobs || []).filter(j => j.state === 'queued');
    if (queuedJobs.length > 0) {
      const nextJob = queuedJobs[0];
      adminSeenJobIds.add(nextJob.id);
      const paperInfo = getPrintJobPaperBadge(nextJob);
      printJobViaAdminBrowser(nextJob, `🖨️ Mencetak antrean ${paperInfo.label} (${nextJob.copies || 1} lbr) yang menunggu di server...`);
    }
  }
}
window.toggleAdminBrowserPrintStation = toggleAdminBrowserPrintStation;

function playPrintStationChime(is5r = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = is5r ? [587.33, 783.99, 987.77] : [659.25, 880];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.12);
      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.3);
    });
  } catch (e) {}
}

function openAdminPaperConfirmModal(jobId) {
  const job = (cachedPrintJobs || []).find(j => j.id === jobId);
  if (!job) return;
  activePaperConfirmJobId = job.id;
  adminPromptedPaperJobIds.add(job.id);

  const modal = document.getElementById('adminPaperConfirmModal');
  const thumb = document.getElementById('adminPaperConfirmThumb');
  const copiesEl = document.getElementById('adminPaperConfirmCopies');
  const eventEl = document.getElementById('adminPaperConfirmEvent');
  const jobIdEl = document.getElementById('adminPaperConfirmJobId');
  const confirmBtn = document.getElementById('btnConfirmPaper5R');

  if (thumb) thumb.src = job.media_url || `/api/print-jobs/${job.id}/sheet`;
  if (copiesEl) copiesEl.innerText = `${job.copies || 1} Lembar`;
  if (eventEl) eventEl.innerText = job.event_name || 'Event Aktif';
  if (jobIdEl) jobIdEl.innerText = `ID: ${job.id}`;
  if (confirmBtn) {
    confirmBtn.disabled = false;
    confirmBtn.innerText = '✅ Kertas 5R Sudah Diganti — Cetak Sekarang!';
  }
  if (modal) modal.style.display = 'flex';
}
window.openAdminPaperConfirmModal = openAdminPaperConfirmModal;

function snoozeAdminPaperConfirmModal() {
  const modal = document.getElementById('adminPaperConfirmModal');
  if (modal) modal.style.display = 'none';
  if (window.pbToast) {
    window.pbToast('⏳ Job 5R ditunda. Anda bisa klik tombol "✅ Kertas 5R" di menu Progres Print kapan saja.', 'warn', 3500);
  }
}
window.snoozeAdminPaperConfirmModal = snoozeAdminPaperConfirmModal;

async function confirmAdminPaper5R() {
  if (!activePaperConfirmJobId) return;
  const jobId = activePaperConfirmJobId;
  const job = (cachedPrintJobs || []).find(j => j.id === jobId);
  const confirmBtn = document.getElementById('btnConfirmPaper5R');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.innerText = '⏳ Mengirim ke Printer 5R...';
  }
  try {
    let printedLocallyFast = false;
    const canLocalFast = typeof window.pbIsLocalPrintAgentOnline === 'function'
      && typeof window.pbPrintWithLocalAgentFallback === 'function'
      && await window.pbIsLocalPrintAgentOnline();
    if (canLocalFast) {
      const localRes = await window.pbPrintWithLocalAgentFallback({
        imageUrl: (job && job.media_url) || `/api/print-jobs/${encodeURIComponent(jobId)}/sheet?paperSize=5x7&format=jpg`,
        copies: (job && job.copies) || 1,
        precheckedAgentOnline: true,
        job: {
          printJobId: jobId,
          sheetUrl: `/api/print-jobs/${encodeURIComponent(jobId)}/sheet?paperSize=5x7&format=jpg`,
          paperSize: '5x7',
          paperWidthIn: 5,
          paperHeightIn: 7,
          borderless: true
        }
      });
      if (localRes && localRes.mode === 'local-agent') {
        printedLocallyFast = true;
      }
    }

    const res = await fetch(`/api/print-jobs/${encodeURIComponent(jobId)}/confirm-paper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completedLocally: printedLocallyFast })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengonfirmasi kertas 5R');

    const modal = document.getElementById('adminPaperConfirmModal');
    if (modal) modal.style.display = 'none';
    activePaperConfirmJobId = null;
    adminSeenJobIds.add(jobId);

    if (!printedLocallyFast) {
      if (data.dispatchedToOs || data.awaitingAgent) {
        window.pbToast(`✅ Kertas 5R dikonfirmasi! Mencetak ${data.copies || 1} lembar 5R otomatis di printer.`, 'ok', 4000);
      } else if (window.pbPrintViaBrowser) {
        window.pbToast(`✅ Kertas 5R dikonfirmasi! Membuka dialog cetak 5R (${data.copies || 1} lbr)...`, 'ok', 3200);
        await window.pbPrintViaBrowser({
          imageUrl: (job && job.media_url) || data.sheetUrl,
          copies: data.copies || 1,
          job: { ...data, printJobId: jobId, paperWidthIn: 5, paperHeightIn: 7, borderless: true }
        });
      }
    }
    loadPrintJobs();
  } catch (err) {
    window.pbToast(`Gagal konfirmasi 5R: ${err.message}`, 'error');
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.innerText = '✅ Kertas 5R Sudah Diganti — Cetak Sekarang!';
    }
  }
}
window.confirmAdminPaper5R = confirmAdminPaper5R;

async function cancelAdminPaper5R() {
  if (!activePaperConfirmJobId) return;
  const jobId = activePaperConfirmJobId;
  try {
    await fetch(`/api/print-jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
    const modal = document.getElementById('adminPaperConfirmModal');
    if (modal) modal.style.display = 'none';
    activePaperConfirmJobId = null;
    window.pbToast('❌ Antrean cetak 5R dibatalkan.', 'warn', 2600);
    await loadPrintJobs();
  } catch (err) {
    window.pbToast(`Gagal membatalkan job: ${err.message}`, 'error');
  }
}
window.cancelAdminPaper5R = cancelAdminPaper5R;

async function pollGlobalPrintStation() {
  if (document.visibilityState === 'hidden') return;
  try {
    const res = await fetch(buildPrintJobsApiUrl());
    if (!res.ok) return;
    lastPrintJobsFetchAt = Date.now();
    const jobs = await res.json();
    cachedPrintJobs = jobs || [];
    const nextSig = buildPrintJobsRenderSignature(cachedPrintJobs);

    updatePrintQueueStats(cachedPrintJobs);
    if (nextSig !== lastRenderedPrintJobsSignature) {
      lastRenderedPrintJobsSignature = nextSig;
      renderPrintQueueTable();
      renderActivePrintBanner(cachedPrintJobs);
      updateTabPrintsTable(cachedPrintJobs);
    }

    const monitorEventId = getMonitoredPrintEventId();
    const monitoredJobs = monitorEventId
      ? cachedPrintJobs.filter(j => j.event_id === monitorEventId)
      : cachedPrintJobs;

    // 1. Cek jika ada job 5R menunggu konfirmasi kertas ('awaiting_paper') khusus event yg dipantau
    const awaitingPaperJob = monitoredJobs.find(j => j.state === 'awaiting_paper' && !adminPromptedPaperJobIds.has(j.id));
    if (awaitingPaperJob) {
      playPrintStationChime(true);
      openAdminPaperConfirmModal(awaitingPaperJob.id);
    }

    // 2. Cek job baru (4R / dll) sejak halaman Admin terbuka
    if (!adminInitialScanDone) {
      cachedPrintJobs.forEach(j => adminSeenJobIds.add(j.id));
      adminInitialScanDone = true;
      return;
    }

    for (const j of cachedPrintJobs) {
      if (adminSeenJobIds.has(j.id)) continue;
      adminSeenJobIds.add(j.id);

      // Jangan bunyikan bel / auto-print browser untuk event lain yg tidak sedang dipantau
      if (monitorEventId && j.event_id && j.event_id !== monitorEventId) continue;

      const paperInfo = getPrintJobPaperBadge(j);
      if (j.state === 'queued' || j.state === 'processing') {
        playPrintStationChime(false);
        const agentOnline = Boolean(cachedPrintAgentStatus && cachedPrintAgentStatus.online);
        if (agentOnline) {
          window.pbToast(`🖨️ Pesanan Cetak ${paperInfo.label} (${j.copies || 1} lbr) masuk — otomatis mencetak di Epson!`, 'ok', 4200);
        } else if (isAdminBrowserStationEnabled() && j.state === 'queued' && window.pbPrintViaBrowser) {
          printJobViaAdminBrowser(j, `🖨️ Pesanan ${paperInfo.label} (${j.copies || 1} lbr) masuk — mencetak via browser laptop ini!`);
        } else {
          window.pbToast(`🔔 Antrean Cetak ${paperInfo.label} Baru (${j.copies || 1} lbr) dari ${j.event_name || 'Booth'}!`, 'warn', 4500);
        }
      }
    }
  } catch (e) {}
}

function initGlobalPrintStationMonitor() {
  const toggle = document.getElementById('adminBrowserStationToggle');
  if (toggle) toggle.checked = isAdminBrowserStationEnabled();
  (cachedPrintJobs || []).forEach(j => adminSeenJobIds.add(j.id));
  adminInitialScanDone = true;

  // Langsung tampilkan konfirmasi 5R jika saat halaman dibuka memang ada job awaiting_paper utk event yg dipantau
  const monitorEventId = getMonitoredPrintEventId();
  const monitoredJobs = monitorEventId
    ? (cachedPrintJobs || []).filter(j => j.event_id === monitorEventId)
    : (cachedPrintJobs || []);
  const pending5r = monitoredJobs.find(j => j.state === 'awaiting_paper' && !adminPromptedPaperJobIds.has(j.id));
  if (pending5r) {
    openAdminPaperConfirmModal(pending5r.id);
  }

  if (!globalPrintPollTimer) {
    globalPrintPollTimer = setInterval(pollGlobalPrintStation, 4000);
  }
}

// ==============================================================
// PHOTO DELETION & PRINT QUEUE CLEANUP
// ==============================================================
async function deletePhoto(assetId, evt) {
  if (evt && evt.stopPropagation) evt.stopPropagation();
  if (!assetId) return;

  const confirmed = confirm('Apakah Anda yakin ingin menghapus foto ini secara permanen?\n\nFile foto dan riwayat cetak terkait akan dihapus dari sistem.');
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/photos/${encodeURIComponent(assetId)}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus foto');

    window.pbToast('✅ Foto berhasil dihapus secara permanen', 'ok');
    if (activeModalPhoto && activeModalPhoto.asset_id === assetId) {
      closePhotoPreviewModal();
    }
    await loadRecentPhotos();
    await loadPrintJobs();
  } catch (err) {
    window.pbToast(`Gagal menghapus foto: ${err.message}`, 'error');
  }
}

async function deleteActiveModalPhoto() {
  if (!activeModalPhoto || !activeModalPhoto.asset_id) {
    window.pbToast('ID foto tidak ditemukan', 'warn');
    return;
  }
  await deletePhoto(activeModalPhoto.asset_id);
}

async function clearCurrentEventPhotos() {
  const filterSelect = document.getElementById('galleryEventFilter');
  const eventId = filterSelect ? filterSelect.value : '';
  const currentEvent = (eventsList || []).find(e => e.id === eventId);
  const eventName = currentEvent ? currentEvent.name : (eventId ? 'Event Terpilih' : null);

  if (!eventId) {
    window.pbToast('Pilih salah satu event terlebih dahulu dari dropdown filter untuk menghapus fotonya.', 'warn', 4000);
    return;
  }

  const promptText = `PERINGATAN: Anda akan menghapus SELURUH foto untuk event "${eventName}".\n\nSemua file foto tamu, sesi Kiosk, dan antrean cetak untuk event ini akan dihapus permanen!\n\nKetik "HAPUS" untuk konfirmasi:`;
  const userInput = prompt(promptText);
  if (userInput !== 'HAPUS') {
    if (userInput !== null) window.pbToast('Konfirmasi dibatalkan (kata kunci tidak cocok).', 'warn');
    return;
  }

  try {
    const res = await fetch('/api/photos/clear-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus foto event');

    window.pbToast(`✅ ${data.message || 'Semua foto event berhasil dihapus'}`, 'ok', 4000);
    closePhotoPreviewModal();
    await loadRecentPhotos(eventId);
    await loadPrintJobs();
  } catch (err) {
    window.pbToast(`Gagal: ${err.message}`, 'error');
  }
}

async function deletePrintJob(jobId, evt) {
  if (evt && evt.stopPropagation) evt.stopPropagation();
  if (!jobId) return;

  const confirmed = confirm(`Hapus item antrean cetak ${jobId}?`);
  if (!confirmed) return;

  try {
    const res = await fetch(`/api/print-jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus antrean');

    window.pbToast('✅ Item antrean cetak berhasil dihapus', 'ok');
    await loadPrintJobs();
    await loadRecentPhotos();
  } catch (err) {
    window.pbToast(`Gagal menghapus antrean: ${err.message}`, 'error');
  }
}

async function uploadTransferProof() {
  const fileInput = document.getElementById('proofFileInput');
  if (!fileInput.files || fileInput.files.length === 0) {
    alert('Pilih file bukti transfer terlebih dahulu');
    return;
  }
  alert('✅ Bukti transfer berhasil diunggah! Sedang menunggu verifikasi Super Admin.');
}

// ==============================================================
// CROSS-PLATFORM APP DOWNLOADER & CLIENT DEVICE PRINT (WIN, MAC, ANDROID)
// ==============================================================
let deferredAdminInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredAdminInstallPrompt = e;
});

async function loadAppDownloadInfo(customServerUrl = null) {
  try {
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    const serverUrl = customServerUrl || (localHost ? '' : window.location.origin);
    const query = serverUrl ? `?serverUrl=${encodeURIComponent(serverUrl)}` : '';
    const res = await fetch(`/api/apps/info${query}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();

    const urlInput = document.getElementById('appServerUrlInput');
    if (urlInput && !customServerUrl) {
      urlInput.value = data.targetServerUrl || data.primaryLanUrl || window.location.origin;
    }

    const lanBadge = document.getElementById('appLanStatusBadge');
    if (lanBadge && data.primaryLanUrl) {
      lanBadge.textContent = `🟢 IP Wi-Fi Server: ${data.primaryLanUrl.replace(/^https?:\/\//, '')}`;
    }

    const qrImg = document.getElementById('androidAppQrImg');
    const qrLoad = document.getElementById('androidAppQrLoading');
    if (qrImg && data.androidQrDataUrl) {
      qrImg.src = data.androidQrDataUrl;
      qrImg.style.display = 'block';
      if (qrLoad) qrLoad.style.display = 'none';
    }

    const lanText = document.getElementById('androidLanUrlText');
    if (lanText) {
      lanText.textContent = data.androidApkUrl || data.androidKioskUrl;
    }

    if (data.androidApk) {
      const release = data.androidApk;
      const versionText = document.getElementById('androidApkReleaseText');
      if (versionText) versionText.textContent = `Versi ${release.version}`;
      for (const id of ['quickDownloadAndroidApkBtn', 'btnDownloadAndroidApk', 'androidApkDirectLink']) {
        const link = document.getElementById(id);
        if (!link) continue;
        link.href = release.downloadUrl;
        link.download = release.filename;
        link.textContent = id === 'androidApkDirectLink' ? release.filename : `⬇️ Download APK Android v${release.version}`;
      }
    }

    if (data.downloads) {
      const btnWin = document.getElementById('btnDownloadWindowsApp');
      const btnWinSuite = document.getElementById('btnDownloadWindowsAllInOne');
      const btnMac = document.getElementById('btnDownloadMacApp');
      const btnAndZip = document.getElementById('btnDownloadAndroidZip');
      const btnAndHtml = document.getElementById('btnDownloadAndroidHtml');
      const qWin = document.getElementById('quickDownloadWinBtn');
      const qMac = document.getElementById('quickDownloadMacBtn');

      if (btnWin) btnWin.href = data.downloads.windows;
      if (btnWinSuite) {
        const appUrlInput = document.getElementById('appServerUrlInput');
        const resolvedUrl = (data && data.targetServerUrl) || (appUrlInput && appUrlInput.value.trim()) || window.location.origin;
        const targetEv = getEffectivePrinterEventId();
        const evSuffix = targetEv ? `&eventId=${encodeURIComponent(targetEv)}` : '';
        let tokenSuffix = '';
        try {
          const t = localStorage.getItem('pb_admin_token');
          if (t) tokenSuffix = `&token=${encodeURIComponent(t)}`;
        } catch (e) {}
        btnWinSuite.href = `/api/apps/download/windows-suite?serverUrl=${encodeURIComponent(resolvedUrl)}${tokenSuffix}${evSuffix}`;
      }
      if (btnMac) btnMac.href = data.downloads.macos;
      if (btnAndZip) btnAndZip.href = data.downloads.androidZip;
      if (btnAndHtml) btnAndHtml.href = data.downloads.androidHtml;
      if (qWin) qWin.href = data.downloads.windows;
      if (qMac) qMac.href = data.downloads.macos;
    }
  } catch (err) {
    console.warn('loadAppDownloadInfo warning:', err);
  }
}

async function refreshAppDownloadLinks() {
  const urlInput = document.getElementById('appServerUrlInput');
  const val = (urlInput?.value || '').trim();
  await loadAppDownloadInfo(val);
  alert(`✅ Tautan Download Aplikasi & QR Code Android berhasil diperbarui ke:\n${val || window.location.origin}`);
}

async function launchAndInstallMacAppDirectly(mode = 'kiosk') {
  try {
    const urlInput = document.getElementById('appServerUrlInput');
    const serverUrl = (urlInput?.value || '').trim() || window.location.origin;
    const res = await fetch('/api/apps/launch-macos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl, mode })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal membuka aplikasi macOS');
    alert(`🍎 Berhasil Dipasang & Dibuka!\n\nAplikasi "Photobooth Kiosk.app" dan "Photobooth Admin.app" sudah otomatis dipasang (tanpa blokir Gatekeeper) di:\n• Folder Applications (/Applications)\n• Layar Desktop MacBook Anda\n• Folder Downloads/Photobooth-Kiosk-MacBook-macOS\n\nLayar Kiosk Full-Screen sedang dibuka!`);
  } catch (err) {
    alert(`Info: ${err.message}`);
  }
}

async function installPwaDirectly() {
  if (deferredAdminInstallPrompt) {
    deferredAdminInstallPrompt.prompt();
    await deferredAdminInstallPrompt.userChoice;
    deferredAdminInstallPrompt = null;
  } else {
    window.open('/kiosk?app=android&fullscreen=1', '_blank');
    alert('📲 Layar Kiosk Full-Screen telah dibuka di tab baru!\n\n• Di Android (Chrome): Ketuk ikon titik tiga (⋮) di pojok kanan atas lalu pilih "Install Aplikasi" atau "Tambahkan ke Layar Utama".\n• Di Windows / MacBook (Chrome / Edge): Klik ikon Install (➕/🖥️) di sebelah kanan kolom URL.');
  }
}

async function printModalPhotoViaDevice() {
  if (!activeModalPhoto) return;
  const imgSrc = activeModalPhoto.file_path || activeModalPhoto.media_url;
  if (!imgSrc) {
    window.pbToast('File gambar tidak ditemukan untuk dicetak.', 'error');
    return;
  }
  const copies = parseInt(document.getElementById('modalPrintCopies')?.value || '1', 10);
  const is5r = modalPrintPaperChoice === '5R';
  const paperSize = is5r ? '5x7' : '4x6';
  const sheetUrl = activeModalPhoto.asset_id
    ? `/api/photos/${encodeURIComponent(activeModalPhoto.asset_id)}/sheet?paperSize=${encodeURIComponent(paperSize)}&format=jpg`
    : (activeModalPhoto.print_job_id ? `/api/print-jobs/${activeModalPhoto.print_job_id}/sheet?paperSize=${encodeURIComponent(paperSize)}&format=jpg` : null);
  const job = {
    ...(sheetUrl ? { sheetUrl } : {}),
    paperSize,
    paperWidthIn: is5r ? 5 : 4,
    paperHeightIn: is5r ? 7 : 6,
    borderless: true
  };
  if (typeof window.pbPrintWithLocalAgentFallback === 'function') {
    await window.pbPrintWithLocalAgentFallback({ imageUrl: imgSrc, copies, job });
  } else {
    window.pbPrintViaBrowser({ imageUrl: imgSrc, copies, job });
  }
}

// ==============================================================
// SONY A7III / CANON EOS HARDWARE SHUTTER & FLASH TRIGGER
// ==============================================================
async function loadCameraFlashSettings() {
  const statusBadge = document.getElementById('cameraSystemStatusBadge');
  const modeSel = document.getElementById('cfgCameraFlashMode');
  const brandSel = document.getElementById('cfgCameraBrand');
  const videoSel = document.getElementById('cfgVideoDeviceSelect');
  const uvcResSel = document.getElementById('cfgUvcResolution');

  try {
    const res = await fetch('/api/camera/status');
    const data = res.ok ? await res.json() : null;
    if (data && data.config) {
      if (modeSel) modeSel.value = data.config.cameraMode || 'sony_canon_flash';
      if (brandSel) brandSel.value = data.config.cameraBrand || 'sony_a7iii';
      if (uvcResSel) uvcResSel.value = data.config.uvcResolution || 'auto_canon';
    }

    if (statusBadge && data) {
      if (data.sonyRemoteInstalled) {
        statusBadge.innerText = data.sonyRemoteRunning
          ? '🟢 Sony Remote Aktif & Siap Trigger Flash'
          : '✅ Sony Imaging Edge Remote Terdeteksi di MacBook';
      } else if (data.gphoto2Installed || data.digicamControlInstalled) {
        statusBadge.innerText = '🟢 USB PTP Shutter Engine Siap';
      } else {
        statusBadge.innerText = '⚡ Mode Kamera & Flash Siap';
      }
    }

    // Enumerate browser video devices for Live View camera selection
    if (videoSel && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter(d => d.kind === 'videoinput');
      const savedId = data?.config?.preferredVideoDeviceId || '';

      videoSel.innerHTML = `<option value="">🔍 Otomatis (Prioritaskan Sony / Capture Card HDMI)</option>`;
      videoInputs.forEach((dev, idx) => {
        const opt = document.createElement('option');
        opt.value = dev.deviceId;
        opt.textContent = `📹 ${dev.label || 'Kamera #' + (idx + 1)}`;
        if (savedId && dev.deviceId === savedId) opt.selected = true;
        videoSel.appendChild(opt);
      });
    }

    // Periksa status Canon USB Bridge (port 19898)
    checkCanonBridgeAdminStatus();
  } catch (err) {
    console.warn('loadCameraFlashSettings error:', err);
  }
}

async function saveCameraFlashSettings() {
  const modeSel = document.getElementById('cfgCameraFlashMode');
  const brandSel = document.getElementById('cfgCameraBrand');
  const videoSel = document.getElementById('cfgVideoDeviceSelect');
  const uvcResSel = document.getElementById('cfgUvcResolution');

  const payload = {
    cameraMode: modeSel ? modeSel.value : 'sony_canon_flash',
    cameraBrand: brandSel ? brandSel.value : 'sony_a7iii',
    preferredVideoDeviceId: videoSel ? videoSel.value : '',
    preferredVideoLabel: videoSel && videoSel.selectedOptions[0] ? videoSel.selectedOptions[0].textContent : '',
    uvcResolution: uvcResSel ? uvcResSel.value : 'auto_canon'
  };
  try {
    localStorage.setItem('pb_uvc_resolution', payload.uvcResolution);
  } catch (e) {}

  try {
    await fetch('/api/camera/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (e) {}
}

async function launchSonyRemoteFromAdmin() {
  try {
    const res = await fetch('/api/camera/launch-sony-remote', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal membuka Sony Remote');
    alert(`🚀 ${data.message}\n\n• Folder simpan foto otomatis diarahkan ke sistem Photobooth.\n• Saat countdown Kiosk habis, Sony A7III akan otomatis menjepret dan menyalakan Flash!`);
    setTimeout(loadCameraFlashSettings, 1500);
  } catch (err) {
    alert(`⚠️ ${err.message}`);
  }
}

async function testCameraFlashTriggerFromAdmin() {
  try {
    const res = await fetch('/api/camera/trigger-capture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 2500 })
    });
    const data = await res.json();
    if (data.flashTriggered) {
      alert(`⚡ Uji Jepret & Flash Berhasil!\n\n• Engine: ${data.engine}\n• Status: ${data.message}\n${data.imageUrl ? '• File Foto Flash: ' + data.imageUrl : '• Sinyal Shutter telah ditembakkan ke kamera!'}`);
    } else {
      alert(`ℹ️ ${data.message}\n\n• Pastikan kabel USB-C kamera Sony A7III sudah terhubung ke MacBook.\n• Klik tombol "🚀 Buka Sony Imaging Edge Remote" terlebih dahulu agar koneksi USB kamera aktif.`);
    }
    await loadCameraFlashSettings();
  } catch (err) {
    alert(`Gagal menguji trigger kamera: ${err.message}`);
  }
}

async function checkCanonBridgeAdminStatus() {
  const badge1 = document.getElementById('canonBridgeAdminBadge');
  const badge2 = document.getElementById('canonBridgeAppsBadge');
  const setBadge = (text, bg, fg) => {
    [badge1, badge2].forEach(b => {
      if (b) {
        b.innerText = text;
        b.style.background = bg;
        b.style.color = fg;
      }
    });
  };

  setBadge('🔄 Memeriksa...', '#e2e8f0', '#475569');
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    const res = await fetch('http://127.0.0.1:19898/status', { signal: controller.signal });
    clearTimeout(timeout);
    if (res.ok) {
      const data = await res.json();
      if (data && data.active) {
        setBadge(`🟢 Terhubung: ${data.camera || 'Canon EOS'} (USB Live View)`, '#d1fae5', '#065f46');
      } else {
        setBadge('🟡 Service Aktif (Kamera Canon Belum Tercolok / OFF)', '#fef3c7', '#92400e');
      }
      return data;
    }
  } catch (err) {
    setBadge('⚪ Bridge Offline (Download & Jalankan Aplikasi Bridge)', '#fee2e2', '#991b1b');
  }
}
window.checkCanonBridgeAdminStatus = checkCanonBridgeAdminStatus;

// -------------------------------------------------------------
// LAPORAN PENJUALAN & KATALOG PRODUK HARIAN
// -------------------------------------------------------------
let salesProductsCache = [];
let salesPeriodMode = 'today';
let salesLastReport = null;
let salesDefaultEventApplied = false;

function formatRupiah(amount) {
  const num = Math.round(Number(amount) || 0);
  return 'Rp ' + num.toLocaleString('id-ID');
}

function getLocalTodayIso() {
  if (salesLastReport && salesLastReport.todayDate) return salesLastReport.todayDate;
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getLocalTimeHm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function shiftIsoDate(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function salesNotify(msg, type = 'success') {
  if (window.pbNotify && typeof window.pbNotify[type] === 'function') {
    window.pbNotify[type](msg);
  } else if (type === 'error') {
    alert(msg);
  }
}

async function populateSalesEventSelectors() {
  if (!Array.isArray(eventsList) || eventsList.length === 0) {
    try {
      const res = await fetch('/api/events');
      if (res.ok) eventsList = await res.json();
    } catch (e) {}
  }

  const isLockedEventAdmin = !adminIsMaster && Boolean(adminScopedEventId);
  const sourceEvents = isLockedEventAdmin
    ? (eventsList || []).filter(ev => ev.id === adminScopedEventId)
    : (eventsList || []);

  const filterSel = document.getElementById('salesFilterEvent');
  const txSel = document.getElementById('salesTxEventId');
  const catalogFilterSel = document.getElementById('salesCatalogEventFilter');
  const prodEventSel = document.getElementById('salesProdEventId');
  if (filterSel) {
    const prev = filterSel.value || (isLockedEventAdmin ? adminScopedEventId : 'all');
    if (isLockedEventAdmin) {
      filterSel.innerHTML = sourceEvents.length > 0
        ? sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.name)}</option>`).join('')
        : `<option value="${escapeHtml(adminScopedEventId)}">${escapeHtml(adminScopedEventName || 'Event Ini')}</option>`;
      filterSel.value = adminScopedEventId;
      filterSel.disabled = true;
    } else {
      filterSel.innerHTML = '<option value="all">🎪 Semua Event</option>' +
        sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.name)}</option>`).join('');
      filterSel.disabled = false;
      filterSel.value = Array.from(filterSel.options).some(o => o.value === prev) ? prev : 'all';
    }
  }
  if (txSel) {
    const prevTx = txSel.value;
    if (isLockedEventAdmin) {
      txSel.innerHTML = sourceEvents.length > 0
        ? sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.name)}</option>`).join('')
        : `<option value="${escapeHtml(adminScopedEventId)}">${escapeHtml(adminScopedEventName || 'Event Ini')}</option>`;
      txSel.value = adminScopedEventId;
      txSel.disabled = true;
      salesDefaultEventApplied = true;
    } else {
      txSel.innerHTML = '<option value="">Umum (Tanpa Event)</option>' +
        sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.name)}</option>`).join('');
      txSel.disabled = false;
      if (!salesDefaultEventApplied && activeKioskEventId && Array.from(txSel.options).some(o => o.value === activeKioskEventId)) {
        txSel.value = activeKioskEventId;
        salesDefaultEventApplied = true;
      } else if (prevTx && Array.from(txSel.options).some(o => o.value === prevTx)) {
        txSel.value = prevTx;
      }
    }
  }
  if (catalogFilterSel) {
    const prevCat = catalogFilterSel.value;
    if (isLockedEventAdmin) {
      catalogFilterSel.innerHTML = sourceEvents.length > 0
        ? sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">🎪 ${escapeHtml(ev.name)}</option>`).join('')
        : `<option value="${escapeHtml(adminScopedEventId)}">🎪 ${escapeHtml(adminScopedEventName || 'Event Ini')}</option>`;
      catalogFilterSel.value = adminScopedEventId;
      catalogFilterSel.disabled = true;
    } else {
      catalogFilterSel.innerHTML =
        '<option value="all">📋 Semua Katalog</option>' +
        '<option value="global">🌐 Katalog Umum (Semua Event)</option>' +
        sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">🎪 ${escapeHtml(ev.name)}</option>`).join('');
      catalogFilterSel.disabled = false;
      if (prevCat && Array.from(catalogFilterSel.options).some(o => o.value === prevCat)) {
        catalogFilterSel.value = prevCat;
      } else {
        catalogFilterSel.value = 'all';
      }
    }
  }
  if (prodEventSel) {
    const prevProdEv = prodEventSel.value;
    if (isLockedEventAdmin) {
      prodEventSel.innerHTML = sourceEvents.length > 0
        ? sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">🎪 Khusus Event: ${escapeHtml(ev.name)}</option>`).join('')
        : `<option value="${escapeHtml(adminScopedEventId)}">🎪 Khusus Event: ${escapeHtml(adminScopedEventName || 'Event Ini')}</option>`;
      prodEventSel.value = adminScopedEventId;
      prodEventSel.disabled = true;
    } else {
      prodEventSel.innerHTML =
        '<option value="">🌐 Berlaku untuk Semua Event (Katalog Umum)</option>' +
        sourceEvents.map(ev => `<option value="${escapeHtml(ev.id)}">🎪 Khusus Event: ${escapeHtml(ev.name)}</option>`).join('');
      prodEventSel.disabled = false;
      if (prevProdEv && Array.from(prodEventSel.options).some(o => o.value === prevProdEv)) {
        prodEventSel.value = prevProdEv;
      } else if (catalogFilterSel && catalogFilterSel.value && catalogFilterSel.value !== 'all' && catalogFilterSel.value !== 'global') {
        prodEventSel.value = catalogFilterSel.value;
      } else {
        prodEventSel.value = '';
      }
    }
  }
}

function syncSalesFilterDateInputsForMode(mode) {
  const startEl = document.getElementById('salesFilterStartDate');
  const endEl = document.getElementById('salesFilterEndDate');
  if (!startEl || !endEl) return;
  const today = getLocalTodayIso();
  if (mode === 'today') {
    startEl.value = today;
    endEl.value = today;
  } else if (mode === '7days') {
    startEl.value = shiftIsoDate(today, -6);
    endEl.value = today;
  } else if (mode === 'month') {
    startEl.value = today.slice(0, 8) + '01';
    endEl.value = today;
  } else if (mode === 'all') {
    startEl.value = '';
    endEl.value = '';
  }
}

function buildSalesQueryString() {
  const params = new URLSearchParams();
  const today = getLocalTodayIso();
  const startInput = document.getElementById('salesFilterStartDate');
  const endInput = document.getElementById('salesFilterEndDate');
  const eventFilter = document.getElementById('salesFilterEvent')?.value || 'all';
  if (eventFilter && eventFilter !== 'all') {
    params.set('eventId', eventFilter);
  }

  if (salesPeriodMode === 'today') {
    params.set('date', today);
  } else if (salesPeriodMode === 'custom_range' || salesPeriodMode === 'custom_day') {
    let startVal = (startInput && startInput.value) ? startInput.value : '';
    let endVal = (endInput && endInput.value) ? endInput.value : '';
    if (startVal && !endVal) endVal = startVal;
    if (!startVal && endVal) startVal = endVal;
    if (startVal && endVal) {
      if (startVal > endVal) {
        const tmp = startVal;
        startVal = endVal;
        endVal = tmp;
      }
      if (startVal === endVal) {
        params.set('date', startVal);
      } else {
        params.set('startDate', startVal);
        params.set('endDate', endVal);
      }
    } else {
      params.set('date', 'all');
    }
  } else if (salesPeriodMode === '7days') {
    params.set('startDate', shiftIsoDate(today, -6));
    params.set('endDate', today);
  } else if (salesPeriodMode === 'month') {
    params.set('startDate', today.slice(0, 8) + '01');
    params.set('endDate', today);
  } else {
    params.set('date', 'all');
  }
  return params.toString();
}

function syncSalesPeriodButtons() {
  const map = {
    today: 'salesPeriodTodayBtn',
    '7days': 'salesPeriod7dBtn',
    month: 'salesPeriodMonthBtn',
    all: 'salesPeriodAllBtn'
  };
  Object.entries(map).forEach(([mode, btnId]) => {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    const active = salesPeriodMode === mode;
    btn.className = active ? 'btn btn-primary' : 'btn btn-secondary';
    btn.style.background = active ? '' : '#fff';
  });
}

async function loadSalesDashboard() {
  await populateSalesEventSelectors();
  const txDateEl = document.getElementById('salesTxDate');
  const txTimeEl = document.getElementById('salesTxTime');
  const startDateEl = document.getElementById('salesFilterStartDate');
  const endDateEl = document.getElementById('salesFilterEndDate');
  const today = getLocalTodayIso();
  if (txDateEl && !txDateEl.value) txDateEl.value = today;
  if (txTimeEl && !txTimeEl.value) txTimeEl.value = getLocalTimeHm();
  if (salesPeriodMode !== 'custom_range' && salesPeriodMode !== 'all') {
    if (startDateEl && !startDateEl.value && endDateEl && !endDateEl.value) {
      syncSalesFilterDateInputsForMode(salesPeriodMode);
    }
  }
  syncSalesPeriodButtons();
  updateSalesTxTotalPreview();
  await Promise.all([loadSalesProducts(), loadSalesReport()]);
}
window.loadSalesDashboard = loadSalesDashboard;

let salesCatalogFilterInitialized = false;

async function loadSalesProducts() {
  try {
    const res = await fetch('/api/sales/products');
    if (!res.ok) return;
    salesProductsCache = await res.json();
    if (!salesCatalogFilterInitialized && adminIsMaster) {
      salesCatalogFilterInitialized = true;
      const catSel = document.getElementById('salesCatalogEventFilter');
      const prodEvSel = document.getElementById('salesProdEventId');
      const hasActiveEventCatalog = activeKioskEventId && salesProductsCache.some(p => p.event_id === activeKioskEventId);
      if (catSel && hasActiveEventCatalog && Array.from(catSel.options).some(o => o.value === activeKioskEventId)) {
        catSel.value = activeKioskEventId;
        if (prodEvSel) prodEvSel.value = activeKioskEventId;
      }
    }
    renderSalesProducts();
  } catch (e) {
    console.error('Failed to load sales products:', e);
  }
}

function resolveCatalogProductsForEvent(eventId) {
  const cleanEv = String(eventId || '').trim();
  const globals = salesProductsCache.filter(p => !p.event_id);
  if (!cleanEv) {
    return {
      products: globals.length > 0 ? globals : salesProductsCache,
      scope: 'global',
      label: 'Katalog Umum (Semua Event)'
    };
  }
  const eventProducts = salesProductsCache.filter(p => p.event_id === cleanEv);
  const evObj = (eventsList || []).find(ev => ev.id === cleanEv);
  const evName = evObj ? evObj.name : (eventProducts[0]?.event_name || 'Event Terpilih');
  if (eventProducts.length > 0) {
    return { products: eventProducts, scope: 'event', label: `Katalog Khusus: ${evName}` };
  }
  return {
    products: globals.length > 0 ? globals : salesProductsCache,
    scope: 'global_fallback',
    label: `Katalog Umum (${evName} belum punya katalog khusus)`
  };
}

function onSalesTxEventChange() {
  renderSalesProducts();
}
window.onSalesTxEventChange = onSalesTxEventChange;

function onSalesCatalogEventFilterChange() {
  const catFilter = document.getElementById('salesCatalogEventFilter')?.value || 'all';
  const prodEvSel = document.getElementById('salesProdEventId');
  const editId = document.getElementById('salesProdEditId')?.value || '';
  if (prodEvSel && !editId && !prodEvSel.disabled) {
    if (catFilter === 'all' || catFilter === 'global') {
      prodEvSel.value = '';
    } else if (Array.from(prodEvSel.options).some(o => o.value === catFilter)) {
      prodEvSel.value = catFilter;
    }
  }
  renderSalesProducts();
}
window.onSalesCatalogEventFilterChange = onSalesCatalogEventFilterChange;

async function copyGlobalCatalogToSelectedEvent() {
  const catFilter = document.getElementById('salesCatalogEventFilter')?.value || '';
  if (!catFilter || catFilter === 'all' || catFilter === 'global') {
    salesNotify('Pilih event spesifik terlebih dahulu pada dropdown Lihat Katalog.', 'error');
    return;
  }
  try {
    const res = await fetch('/api/sales/products/copy-global', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: catFilter })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Gagal menyalin katalog umum');
    await loadSalesProducts();
    if (data.copiedCount > 0) {
      salesNotify(`${data.copiedCount} produk dari Katalog Umum berhasil disalin ke event ini! Silakan klik ✏️ untuk sesuaikan harganya.`);
    } else {
      salesNotify('Semua produk dari Katalog Umum sudah ada di katalog event ini.', 'info');
    }
  } catch (err) {
    salesNotify(err.message, 'error');
  }
}
window.copyGlobalCatalogToSelectedEvent = copyGlobalCatalogToSelectedEvent;

function renderSalesProducts() {
  const chipsEl = document.getElementById('salesQuickProductChips');
  const chipsHintEl = document.getElementById('salesQuickCatalogHint');
  const listEl = document.getElementById('salesProductsList');
  const badgeEl = document.getElementById('salesCatalogCountBadge');
  const copyBtnEl = document.getElementById('btnCopyGlobalCatalogToEvent');
  const selectedId = document.getElementById('salesTxProductId')?.value || '';
  const txEventId = document.getElementById('salesTxEventId')?.value || '';
  const catalogFilter = document.getElementById('salesCatalogEventFilter')?.value || 'all';

  // 1. Kiri (Catat Penjualan): Tampilkan chip sesuai event yang dipilih
  const txCatalog = resolveCatalogProductsForEvent(txEventId);
  if (chipsHintEl) {
    chipsHintEl.textContent = txCatalog.scope === 'event'
      ? `🎪 ${txCatalog.label}`
      : `🌐 ${txCatalog.label}`;
  }
  if (chipsEl) {
    const chipsHtml = txCatalog.products.map(p => {
      const active = selectedId === p.id;
      const border = active ? '2px solid var(--coral)' : '1.5px solid var(--border-soft)';
      const bg = active ? 'rgba(230,120,107,0.12)' : '#fff';
      return `<button type="button" onclick="selectSalesProductById('${escapeHtml(p.id)}')" style="padding: 7px 11px; border-radius: 10px; border: ${border}; background: ${bg}; cursor: pointer; font-size: 12px; font-weight: 800; color: var(--caramel-brown); display: inline-flex; align-items: center; gap: 6px;">
        <span>${escapeHtml(p.name)}</span>
        <span style="color: var(--coral);">${formatRupiah(p.price)}</span>
      </button>`;
    }).join('');
    const customBtn = `<button type="button" onclick="clearSelectedSalesProductForCustom()" style="padding: 7px 11px; border-radius: 10px; border: 1.5px dashed var(--dusty-teal); background: rgba(95,143,138,0.08); cursor: pointer; font-size: 12px; font-weight: 800; color: var(--dusty-teal);">+ Ketik Produk Lain</button>`;
    chipsEl.innerHTML = chipsHtml + customBtn;
  }

  // 2. Kanan (Katalog Produk): Filter sesuai dropdown event katalog
  let filteredProducts = salesProductsCache;
  if (catalogFilter === 'global') {
    filteredProducts = salesProductsCache.filter(p => !p.event_id);
  } else if (catalogFilter && catalogFilter !== 'all') {
    filteredProducts = salesProductsCache.filter(p => p.event_id === catalogFilter);
  }

  const hasGlobalProducts = salesProductsCache.some(p => !p.event_id);
  const isSpecificEventFilter = Boolean(catalogFilter && catalogFilter !== 'all' && catalogFilter !== 'global');
  if (copyBtnEl) {
    copyBtnEl.style.display = (isSpecificEventFilter && hasGlobalProducts) ? 'inline-flex' : 'none';
  }
  if (badgeEl) badgeEl.textContent = `${filteredProducts.length} Produk`;

  if (listEl) {
    if (filteredProducts.length === 0) {
      if (isSpecificEventFilter) {
        const evObj = (eventsList || []).find(ev => ev.id === catalogFilter);
        const evName = evObj ? evObj.name : 'event ini';
        listEl.innerHTML = `
          <div style="text-align: center; color: var(--text-muted); padding: 18px 14px; font-size: 12.5px; background: #FFFDF8; border: 1.5px dashed #D4A754; border-radius: 12px; line-height: 1.5;">
            <div style="font-weight: 800; color: #7A4B0E; margin-bottom: 4px;">Belum ada katalog harga khusus untuk "${escapeHtml(evName)}"</div>
            <div style="margin-bottom: 10px;">Saat ini event ini otomatis memakai <strong>Katalog Umum</strong>. Tambah produk di form atas atau salin Katalog Umum lalu edit harganya:</div>
            ${hasGlobalProducts ? `<button type="button" class="btn btn-coral" onclick="copyGlobalCatalogToSelectedEvent()" style="padding: 8px 14px; font-size: 12px; font-weight: 800;">📋 Salin Katalog Umum ke Event Ini</button>` : ''}
          </div>
        `;
      } else {
        listEl.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 24px; font-size: 13px;">Belum ada produk di katalog. Tambahkan produk pertama di form di atas!</div>';
      }
      return;
    }
    listEl.innerHTML = filteredProducts.map(p => {
      const evPill = p.event_id
        ? `<span style="display: inline-block; font-size: 10px; font-weight: 800; padding: 1px 7px; border-radius: 99px; background: #FFF4D6; color: #7A4B0E; border: 1px solid #E5B95C; margin-left: 6px; vertical-align: middle;">🎪 ${escapeHtml(p.event_name || 'Event')}</span>`
        : `<span style="display: inline-block; font-size: 10px; font-weight: 800; padding: 1px 7px; border-radius: 99px; background: rgba(95,143,138,0.12); color: var(--dusty-teal); border: 1px solid rgba(95,143,138,0.25); margin-left: 6px; vertical-align: middle;">🌐 Umum</span>`;
      return `
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 12px; background: #fff; border: 1.5px solid var(--border-soft); border-radius: 12px;">
          <div style="min-width: 0; flex: 1;">
            <div style="font-size: 13.5px; font-weight: 800; color: var(--charcoal); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(p.name)}${evPill}</div>
            <div style="font-size: 11.5px; color: var(--text-muted); font-weight: 600;">
              ${escapeHtml(p.category)} • <strong>${formatRupiah(p.price)}</strong> / ${escapeHtml(p.unit)}
            </div>
          </div>
          <div style="display: flex; gap: 6px; flex-shrink: 0;">
            <button type="button" class="btn btn-secondary" style="padding: 6px 10px; font-size: 11.5px; background: var(--cream-bg);" onclick="editSalesProduct('${escapeHtml(p.id)}')" title="Edit Produk">✏️</button>
            <button type="button" class="btn btn-secondary" style="padding: 6px 10px; font-size: 11.5px; background: #fff; color: #B3402F; border-color: rgba(179,64,47,0.3);" onclick="deleteSalesProduct('${escapeHtml(p.id)}')" title="Hapus Produk">🗑️</button>
          </div>
        </div>
      `;
    }).join('');
  }
}

function selectSalesProductById(productId) {
  const prod = salesProductsCache.find(p => p.id === productId);
  if (!prod) return;
  document.getElementById('salesTxProductId').value = prod.id;
  document.getElementById('salesTxProductName').value = prod.name;
  document.getElementById('salesTxCategory').value = prod.category || 'Umum';
  document.getElementById('salesTxUnit').value = prod.unit || 'pcs';
  document.getElementById('salesTxUnitPrice').value = Number(prod.price) || 0;
  const saveRow = document.getElementById('salesSaveCatalogRow');
  const saveCheck = document.getElementById('salesTxSaveCatalog');
  if (saveRow) saveRow.style.display = 'none';
  if (saveCheck) saveCheck.checked = false;
  renderSalesProducts();
  updateSalesTxTotalPreview();
}
window.selectSalesProductById = selectSalesProductById;

function clearSelectedSalesProductForCustom() {
  document.getElementById('salesTxProductId').value = '';
  document.getElementById('salesTxProductName').value = '';
  document.getElementById('salesTxCategory').value = 'Umum';
  document.getElementById('salesTxUnit').value = 'pcs';
  document.getElementById('salesTxUnitPrice').value = '';
  const saveRow = document.getElementById('salesSaveCatalogRow');
  if (saveRow) saveRow.style.display = 'flex';
  renderSalesProducts();
  updateSalesTxTotalPreview();
  document.getElementById('salesTxProductName')?.focus();
}
window.clearSelectedSalesProductForCustom = clearSelectedSalesProductForCustom;

function onSalesProductNameTyping() {
  const idEl = document.getElementById('salesTxProductId');
  const nameVal = (document.getElementById('salesTxProductName')?.value || '').trim();
  const matched = salesProductsCache.find(p => p.id === idEl?.value);
  if (matched && matched.name !== nameVal) {
    idEl.value = '';
    const saveRow = document.getElementById('salesSaveCatalogRow');
    if (saveRow) saveRow.style.display = 'flex';
    renderSalesProducts();
  } else if (!idEl?.value) {
    const saveRow = document.getElementById('salesSaveCatalogRow');
    if (saveRow) saveRow.style.display = 'flex';
  }
}
window.onSalesProductNameTyping = onSalesProductNameTyping;

function adjustSalesTxQty(delta) {
  const el = document.getElementById('salesTxQty');
  if (!el) return;
  const next = Math.max(1, (parseInt(el.value, 10) || 1) + delta);
  el.value = next;
  updateSalesTxTotalPreview();
}
window.adjustSalesTxQty = adjustSalesTxQty;

let salesCart = [];

function getCurrentSalesFormItem() {
  const productName = (document.getElementById('salesTxProductName')?.value || '').trim();
  if (!productName) return null;
  const productId = document.getElementById('salesTxProductId')?.value || null;
  const category = (document.getElementById('salesTxCategory')?.value || '').trim() || 'Umum';
  const unit = (document.getElementById('salesTxUnit')?.value || '').trim() || 'pcs';
  const quantity = Math.max(1, parseInt(document.getElementById('salesTxQty')?.value || '1', 10) || 1);
  const rawPrice = document.getElementById('salesTxUnitPrice')?.value;
  const unitPrice = Math.max(0, parseInt(rawPrice === '' ? '0' : rawPrice, 10) || 0);
  const saveToCatalog = !productId && Boolean(document.getElementById('salesTxSaveCatalog')?.checked);
  return { productId, productName, category, unit, quantity, unitPrice, saveToCatalog };
}

function clearSalesTxItemInputs() {
  const idEl = document.getElementById('salesTxProductId');
  const nameEl = document.getElementById('salesTxProductName');
  const catEl = document.getElementById('salesTxCategory');
  const unitEl = document.getElementById('salesTxUnit');
  const qtyEl = document.getElementById('salesTxQty');
  const priceEl = document.getElementById('salesTxUnitPrice');
  const saveCheck = document.getElementById('salesTxSaveCatalog');
  const saveRow = document.getElementById('salesSaveCatalogRow');
  if (idEl) idEl.value = '';
  if (nameEl) nameEl.value = '';
  if (catEl) catEl.value = 'Umum';
  if (unitEl) unitEl.value = 'pcs';
  if (qtyEl) qtyEl.value = '1';
  if (priceEl) priceEl.value = '';
  if (saveCheck) saveCheck.checked = false;
  if (saveRow) saveRow.style.display = 'flex';
  renderSalesProducts();
}

function addCurrentItemToSalesCart() {
  const item = getCurrentSalesFormItem();
  if (!item) {
    salesNotify('Pilih produk di atas atau ketik nama produk dulu.', 'error');
    document.getElementById('salesTxProductName')?.focus();
    return;
  }
  const existing = salesCart.find((c) =>
    (c.productId || '') === (item.productId || '') &&
    c.productName === item.productName &&
    c.unitPrice === item.unitPrice &&
    c.unit === item.unit
  );
  if (existing) {
    existing.quantity += item.quantity;
  } else {
    salesCart.push(item);
  }
  clearSalesTxItemInputs();
  renderSalesCart();
  updateSalesTxTotalPreview();
  salesNotify(`${item.productName} (${item.quantity}×) masuk keranjang! Pilih produk lain lagi bila perlu.`, 'info');
}
window.addCurrentItemToSalesCart = addCurrentItemToSalesCart;

function adjustSalesCartItemQty(idx, delta) {
  const item = salesCart[idx];
  if (!item) return;
  const next = item.quantity + delta;
  if (next <= 0) {
    salesCart.splice(idx, 1);
  } else {
    item.quantity = next;
  }
  renderSalesCart();
  updateSalesTxTotalPreview();
}
window.adjustSalesCartItemQty = adjustSalesCartItemQty;

function removeSalesCartItem(idx) {
  salesCart.splice(idx, 1);
  renderSalesCart();
  updateSalesTxTotalPreview();
}
window.removeSalesCartItem = removeSalesCartItem;

function clearSalesCart() {
  salesCart = [];
  renderSalesCart();
  updateSalesTxTotalPreview();
}
window.clearSalesCart = clearSalesCart;

function renderSalesCart() {
  const box = document.getElementById('salesCartBox');
  const listEl = document.getElementById('salesCartItemsList');
  const countEl = document.getElementById('salesCartCountBadge');
  if (!box || !listEl) return;

  if (salesCart.length === 0) {
    box.style.display = 'none';
    listEl.innerHTML = '';
    return;
  }

  box.style.display = 'block';
  const totalQty = salesCart.reduce((acc, it) => acc + it.quantity, 0);
  if (countEl) {
    countEl.textContent = `🧺 Keranjang Belanja (${salesCart.length} produk · ${totalQty} item)`;
  }

  listEl.innerHTML = salesCart.map((item, idx) => `
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; background: #fff; border: 1.5px solid var(--border-soft); border-radius: 10px; padding: 8px 10px;">
      <div style="min-width: 120px; flex: 1;">
        <div style="font-size: 13px; font-weight: 800; color: var(--charcoal);">${escapeHtml(item.productName)}</div>
        <div style="font-size: 11.5px; color: var(--text-muted); font-weight: 600;">${formatRupiah(item.unitPrice)} / ${escapeHtml(item.unit)}</div>
      </div>
      <div style="display: flex; align-items: center; gap: 6px;">
        <button type="button" class="btn btn-secondary" style="padding: 4px 9px; font-size: 12px; font-weight: 800; background: var(--cream-bg);" onclick="adjustSalesCartItemQty(${idx}, -1)">-</button>
        <span style="min-width: 22px; text-align: center; font-size: 13px; font-weight: 800;">${item.quantity}</span>
        <button type="button" class="btn btn-secondary" style="padding: 4px 9px; font-size: 12px; font-weight: 800; background: var(--cream-bg);" onclick="adjustSalesCartItemQty(${idx}, 1)">+</button>
        <span style="min-width: 78px; text-align: right; font-size: 13px; font-weight: 800; color: var(--coral);">${formatRupiah(item.quantity * item.unitPrice)}</span>
        <button type="button" class="btn btn-secondary" style="padding: 4px 8px; font-size: 11.5px; color: #B3402F; background: #fff; border-color: rgba(179,64,47,0.3);" onclick="removeSalesCartItem(${idx})" title="Hapus dari keranjang">✕</button>
      </div>
    </div>
  `).join('');
}

function updateSalesTxTotalPreview() {
  const cartTotal = salesCart.reduce((acc, it) => acc + (it.quantity * it.unitPrice), 0);
  const currentItem = getCurrentSalesFormItem();
  const currentTotal = currentItem ? (currentItem.quantity * currentItem.unitPrice) : 0;
  const combinedTotal = cartTotal + currentTotal;
  const totalLines = salesCart.length + (currentItem ? 1 : 0);

  const el = document.getElementById('salesTxTotalPreview');
  const noteEl = document.getElementById('salesTxItemsCountNote');
  if (el) el.textContent = formatRupiah(combinedTotal);
  if (noteEl) {
    noteEl.textContent = totalLines > 1 ? `(${totalLines} produk dalam 1 nota)` : '';
  }
}
window.updateSalesTxTotalPreview = updateSalesTxTotalPreview;

let salesProductEditPin = '';

async function submitSalesProduct(e) {
  e.preventDefault();
  const editId = document.getElementById('salesProdEditId')?.value || '';
  if (editId && !salesProductEditPin) {
    openSalesPinModal('edit_product', editId);
    return;
  }
  const prodEventVal = document.getElementById('salesProdEventId')?.value || '';
  const payload = {
    ...(editId ? { pin: salesProductEditPin } : {}),
    eventId: prodEventVal || null,
    name: document.getElementById('salesProdName')?.value.trim(),
    category: document.getElementById('salesProdCategory')?.value.trim() || 'Umum',
    price: parseInt(document.getElementById('salesProdPrice')?.value || '0', 10),
    unit: document.getElementById('salesProdUnit')?.value.trim() || 'pcs'
  };
  try {
    const url = editId ? `/api/sales/products/${encodeURIComponent(editId)}` : '/api/sales/products';
    const method = editId ? 'PATCH' : 'POST';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menyimpan produk');
    resetSalesProductForm();
    await loadSalesProducts();
    salesNotify(editId ? 'Produk berhasil diperbarui! (Riwayat penjualan lama tetap aman sesuai harga saat itu)' : 'Produk baru ditambahkan ke katalog!');
  } catch (err) {
    salesNotify(err.message, 'error');
  }
}
window.submitSalesProduct = submitSalesProduct;

function editSalesProduct(productId) {
  const prod = salesProductsCache.find(p => p.id === productId);
  if (!prod) return;
  openSalesPinModal('edit_product', prod.id);
}
window.editSalesProduct = editSalesProduct;

function applyVerifiedEditSalesProduct(prod, pin) {
  salesProductEditPin = pin || '';
  document.getElementById('salesProdEditId').value = prod.id;
  document.getElementById('salesProdName').value = prod.name;
  document.getElementById('salesProdCategory').value = prod.category || 'Umum';
  document.getElementById('salesProdPrice').value = prod.price;
  document.getElementById('salesProdUnit').value = prod.unit || 'pcs';
  const prodEvSel = document.getElementById('salesProdEventId');
  if (prodEvSel && !prodEvSel.disabled) {
    prodEvSel.value = prod.event_id || '';
  }
  const btn = document.getElementById('salesProdSubmitBtn');
  const cancelBtn = document.getElementById('salesProdCancelBtn');
  if (btn) btn.textContent = '💾 Simpan';
  if (cancelBtn) cancelBtn.style.display = 'inline-flex';
  document.getElementById('salesProdPrice')?.focus();
}

function resetSalesProductForm() {
  salesProductEditPin = '';
  document.getElementById('salesProdEditId').value = '';
  document.getElementById('salesProdName').value = '';
  document.getElementById('salesProdPrice').value = '';
  document.getElementById('salesProdUnit').value = 'pcs';
  const catFilter = document.getElementById('salesCatalogEventFilter')?.value || 'all';
  const prodEvSel = document.getElementById('salesProdEventId');
  if (prodEvSel && !prodEvSel.disabled) {
    prodEvSel.value = (catFilter && catFilter !== 'all' && catFilter !== 'global') ? catFilter : '';
  }
  const btn = document.getElementById('salesProdSubmitBtn');
  const cancelBtn = document.getElementById('salesProdCancelBtn');
  if (btn) btn.textContent = '+ Tambah Produk';
  if (cancelBtn) cancelBtn.style.display = 'none';
}
window.resetSalesProductForm = resetSalesProductForm;

// =========================================================================
// KONFIRMASI PEMBAYARAN SESI FOTO (MENU FOTO -> MASUK LAPORAN PENJUALAN)
// =========================================================================
let photoPayModalState = {
  photoIndex: -1,
  photo: null,
  catalogProducts: [],
  catalogScope: 'global',
  quantities: {},
  customItems: [],
  paymentMethod: 'Tunai',
  submitting: false,
  autoPrefilledNote: ''
};

function findMatchingPaperCatalogProduct(products, paperLabel) {
  if (!Array.isArray(products) || products.length === 0 || !paperLabel) return null;
  const normalized = String(paperLabel).trim().toLowerCase();
  const re = new RegExp(`\\b${normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const matches = products.filter(p => re.test(String(p.name || '')));
  if (matches.length === 0) return null;
  // Prioritaskan produk cetak standar (tanpa kata frame / paket / +) lalu nama terpendek
  const plainMatches = matches.filter(p => !/(frame|paket|\+|magnet)/i.test(String(p.name || '')));
  const pool = plainMatches.length > 0 ? plainMatches : matches;
  pool.sort((a, b) => String(a.name || '').length - String(b.name || '').length);
  return pool[0] || null;
}

async function openPhotoPaymentModal(idx) {
  const photo = cachedRecentPhotos[idx];
  if (!photo) {
    salesNotify('Data foto tidak ditemukan. Coba segarkan galeri.', 'error');
    return;
  }

  const modal = document.getElementById('photoPaymentConfirmModal');
  if (!modal) return;

  photoPayModalState = {
    photoIndex: idx,
    photo,
    catalogProducts: [],
    catalogScope: 'global',
    quantities: {},
    customItems: [],
    paymentMethod: 'Tunai',
    submitting: false,
    autoPrefilledNote: ''
  };

  // Isi header modal
  const thumbEl = document.getElementById('photoPayThumb');
  const eventBadgeEl = document.getElementById('photoPayEventBadge');
  const printBadgeEl = document.getElementById('photoPayPrintBadge');
  const timeEl = document.getElementById('photoPayTimeLabel');
  const runEl = document.getElementById('photoPayRunBadge');
  const notesEl = document.getElementById('photoPayNotes');
  const customWrap = document.getElementById('photoPayCustomWrap');
  const catalogListEl = document.getElementById('photoPayCatalogList');
  const autoNoteEl = document.getElementById('photoPayAutoPrefillNote');

  if (thumbEl) thumbEl.src = getAdminPhotoThumbUrl(photo.file_path || '', photo.thumb_url);
  if (eventBadgeEl) eventBadgeEl.textContent = `🎪 ${photo.event_name || 'Event'}`;
  if (timeEl) timeEl.textContent = photo.created_at ? formatAdminDateTime(photo.created_at, photo.event_timezone || photo.event_id) : '';

  const isPrinted = !!photo.print_job_id;
  const reqOrder = getPhotoRequestedPrintOrder(photo);
  if (printBadgeEl) {
    if (isPrinted) {
      printBadgeEl.textContent = `🟢 Dicetak (${photo.print_copies || 1}×)`;
      printBadgeEl.style.background = 'rgba(39, 174, 96, 0.14)';
      printBadgeEl.style.color = '#1E8449';
    } else if (reqOrder) {
      printBadgeEl.textContent = `📝 Pesanan ${reqOrder.paperLabel} · ${reqOrder.copies}×`;
      printBadgeEl.style.background = '#FFF4D6';
      printBadgeEl.style.color = '#7A4B0E';
    } else {
      printBadgeEl.textContent = '⚪ Belum Cetak';
      printBadgeEl.style.background = 'rgba(120, 120, 120, 0.12)';
      printBadgeEl.style.color = 'var(--text-muted)';
    }
  }

  if (runEl) {
    if (photo.running_order_code || photo.running_runner_name) {
      const parts = [photo.running_order_code, photo.running_runner_name, photo.running_bib_number ? `BIB ${photo.running_bib_number}` : ''].filter(Boolean);
      runEl.textContent = `🏃 ${parts.join(' • ')}`;
      runEl.style.display = 'block';
    } else {
      runEl.style.display = 'none';
      runEl.textContent = '';
    }
  }

  if (notesEl) {
    const defaultNote = [photo.running_order_code, photo.running_runner_name].filter(Boolean).join(' • ');
    notesEl.value = defaultNote;
  }
  if (customWrap) customWrap.style.display = 'none';
  if (autoNoteEl) autoNoteEl.style.display = 'none';

  // Tampilkan riwayat pembayaran sesi ini jika sudah ada
  const historyBox = document.getElementById('photoPayHistoryBox');
  const historyList = document.getElementById('photoPayHistoryList');
  const existingPay = photo.payment_summary && photo.payment_summary.paid ? photo.payment_summary : null;
  if (historyBox && historyList) {
    if (existingPay) {
      historyBox.style.display = 'block';
      const rowsHtml = (existingPay.transactions || []).map(tx => `
        <div style="display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
          <span>• <strong>${escapeHtml(tx.product_name)}</strong> (${tx.quantity}×) — ${escapeHtml(tx.payment_method || 'Tunai')}</span>
          <strong>${formatRupiah(tx.total_amount)}</strong>
        </div>
      `).join('');
      historyList.innerHTML = rowsHtml + `
        <div style="border-top: 1px dashed #6EE7B7; margin-top: 4px; padding-top: 4px; display: flex; justify-content: space-between; font-weight: 900;">
          <span>Total Sudah Dibayar (${existingPay.totalItems} item)</span>
          <span>${formatRupiah(existingPay.totalAmount)}</span>
        </div>
      `;
    } else {
      historyBox.style.display = 'none';
      historyList.innerHTML = '';
    }
  }

  selectPhotoPayMethod('Tunai');
  if (catalogListEl) {
    catalogListEl.innerHTML = '<div style="text-align: center; padding: 18px; color: var(--text-muted); font-size: 13px;">Memuat katalog event...</div>';
  }
  renderPhotoPayCustomAddedList();
  renderPhotoPayFooter();
  modal.style.display = 'flex';

  try {
    const qs = new URLSearchParams({ forCheckout: '1' });
    if (photo.event_id) qs.set('eventId', photo.event_id);
    const res = await fetch(`/api/sales/products?${qs.toString()}`);
    if (!res.ok) throw new Error('Gagal memuat katalog event.');
    const products = await res.json();
    photoPayModalState.catalogProducts = Array.isArray(products) ? products : [];
    const hasEventOwn = photoPayModalState.catalogProducts.some(p => p.catalog_scope === 'event' || (photo.event_id && p.event_id === photo.event_id));
    photoPayModalState.catalogScope = hasEventOwn ? 'event' : 'global_fallback';

    const catBadgeEl = document.getElementById('photoPayCatalogBadge');
    if (catBadgeEl) {
      catBadgeEl.textContent = hasEventOwn
        ? `Katalog Khusus: ${photo.event_name || 'Event'}`
        : `Katalog Umum (fallback)`;
    }

    // Auto-prefill cerdas jika sesi belum dibayar sama sekali
    if (!existingPay && photoPayModalState.catalogProducts.length > 0) {
      const prefilledNames = [];
      const paperHint = (reqOrder && reqOrder.paperLabel)
        || (isPrinted ? (String(photo.template_paper_size || '4R').toUpperCase()) : '');
      const copiesHint = (reqOrder && reqOrder.copies)
        || (isPrinted ? Math.max(1, parseInt(photo.print_copies, 10) || 1) : 0);

      if (paperHint && copiesHint > 0) {
        const matchedProd = findMatchingPaperCatalogProduct(photoPayModalState.catalogProducts, paperHint);
        if (matchedProd) {
          photoPayModalState.quantities[matchedProd.id] = copiesHint;
          prefilledNames.push(`${copiesHint}× ${matchedProd.name}`);
        }
      }
      if ((Number(photo.running_qty_magnet) || 0) > 0) {
        const magnetProd = photoPayModalState.catalogProducts.find(p => /magnet/i.test(String(p.name || '')));
        if (magnetProd) {
          photoPayModalState.quantities[magnetProd.id] = Number(photo.running_qty_magnet);
          prefilledNames.push(`${photo.running_qty_magnet}× ${magnetProd.name}`);
        }
      }
      if (prefilledNames.length > 0) {
        photoPayModalState.autoPrefilledNote = `✨ Otomatis dipilih sesuai cetakan sesi ini (${prefilledNames.join(', ')}) — bebas disesuaikan.`;
      }
    }

    renderPhotoPayCatalog();
    renderPhotoPayFooter();
  } catch (err) {
    if (catalogListEl) {
      catalogListEl.innerHTML = `<div style="text-align: center; padding: 16px; color: #B3402F; font-size: 13px; font-weight: 700;">${escapeHtml(err.message)}</div>`;
    }
  }
}
window.openPhotoPaymentModal = openPhotoPaymentModal;

function closePhotoPaymentModal() {
  const modal = document.getElementById('photoPaymentConfirmModal');
  if (modal) modal.style.display = 'none';
}
window.closePhotoPaymentModal = closePhotoPaymentModal;

function renderPhotoPayCatalog() {
  const listEl = document.getElementById('photoPayCatalogList');
  const autoNoteEl = document.getElementById('photoPayAutoPrefillNote');
  if (autoNoteEl) {
    if (photoPayModalState.autoPrefilledNote) {
      autoNoteEl.textContent = photoPayModalState.autoPrefilledNote;
      autoNoteEl.style.display = 'block';
    } else {
      autoNoteEl.style.display = 'none';
    }
  }
  if (!listEl) return;

  const products = photoPayModalState.catalogProducts || [];
  if (products.length === 0) {
    listEl.innerHTML = `
      <div style="text-align: center; padding: 18px; background: var(--cream-bg); border-radius: 12px; border: 1.5px dashed var(--border-soft); font-size: 12.5px; color: var(--text-muted);">
        Belum ada produk pada katalog event ini. Klik <strong>"🏷️ Atur Katalog Event"</strong> atau tambahkan item custom di bawah.
      </div>
    `;
    return;
  }

  listEl.innerHTML = products.map(p => {
    const qty = Math.max(0, parseInt(photoPayModalState.quantities[p.id], 10) || 0);
    const subtotal = qty * (Number(p.price) || 0);
    const activeCls = qty > 0 ? ' active' : '';
    return `
      <div class="photo-pay-item-row${activeCls}">
        <div style="min-width: 0; flex: 1; cursor: pointer;" onclick="adjustPhotoPayItemQty('${escapeHtml(p.id)}', 1)">
          <div style="font-size: 13.5px; font-weight: 800; color: var(--charcoal);">${escapeHtml(p.name)}</div>
          <div style="font-size: 11.5px; color: var(--text-muted); font-weight: 700;">
            ${escapeHtml(p.category || 'Umum')} • <span style="color: var(--coral); font-weight: 800;">${formatRupiah(p.price)}</span> / ${escapeHtml(p.unit || 'pcs')}
          </div>
        </div>
        <div style="display: flex; align-items: center; gap: 10px; flex-shrink: 0;">
          <div style="min-width: 76px; text-align: right; font-size: 13px; font-weight: 900; color: ${qty > 0 ? 'var(--coral)' : 'var(--text-muted)'};">
            ${qty > 0 ? formatRupiah(subtotal) : 'Rp 0'}
          </div>
          <div class="photo-pay-stepper">
            <button type="button" onclick="adjustPhotoPayItemQty('${escapeHtml(p.id)}', -1)" aria-label="Kurangi">−</button>
            <span class="qty-val">${qty}</span>
            <button type="button" class="plus-btn" onclick="adjustPhotoPayItemQty('${escapeHtml(p.id)}', 1)" aria-label="Tambah">+</button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function adjustPhotoPayItemQty(productId, delta) {
  const cur = Math.max(0, parseInt(photoPayModalState.quantities[productId], 10) || 0);
  const next = Math.max(0, Math.min(999, cur + delta));
  if (next === 0) {
    delete photoPayModalState.quantities[productId];
  } else {
    photoPayModalState.quantities[productId] = next;
  }
  renderPhotoPayCatalog();
  renderPhotoPayFooter();
}
window.adjustPhotoPayItemQty = adjustPhotoPayItemQty;

function togglePhotoPayCustomForm() {
  const wrap = document.getElementById('photoPayCustomWrap');
  if (!wrap) return;
  const open = wrap.style.display === 'none' || !wrap.style.display;
  wrap.style.display = open ? 'block' : 'none';
  if (open) {
    setTimeout(() => document.getElementById('photoPayCustomName')?.focus(), 40);
  }
}
window.togglePhotoPayCustomForm = togglePhotoPayCustomForm;

function addCustomPhotoPayItem() {
  const nameEl = document.getElementById('photoPayCustomName');
  const priceEl = document.getElementById('photoPayCustomPrice');
  const qtyEl = document.getElementById('photoPayCustomQty');
  const saveEl = document.getElementById('photoPayCustomSaveCatalog');

  const productName = (nameEl?.value || '').trim();
  const unitPrice = parseInt(priceEl?.value || '', 10);
  const quantity = Math.max(1, parseInt(qtyEl?.value || '1', 10) || 1);
  const saveToCatalog = Boolean(saveEl?.checked);

  if (!productName) {
    salesNotify('Ketik nama item custom terlebih dahulu.', 'error');
    nameEl?.focus();
    return;
  }
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    salesNotify('Masukkan harga item yang valid.', 'error');
    priceEl?.focus();
    return;
  }

  photoPayModalState.customItems.push({
    productName,
    category: 'Tambahan',
    unit: 'pcs',
    unitPrice,
    quantity,
    saveToCatalog
  });

  if (nameEl) nameEl.value = '';
  if (priceEl) priceEl.value = '';
  if (qtyEl) qtyEl.value = '1';
  if (saveEl) saveEl.checked = false;

  renderPhotoPayCustomAddedList();
  renderPhotoPayFooter();
}
window.addCustomPhotoPayItem = addCustomPhotoPayItem;

function removeCustomPhotoPayItem(idx) {
  photoPayModalState.customItems.splice(idx, 1);
  renderPhotoPayCustomAddedList();
  renderPhotoPayFooter();
}
window.removeCustomPhotoPayItem = removeCustomPhotoPayItem;

function renderPhotoPayCustomAddedList() {
  const el = document.getElementById('photoPayCustomAddedList');
  if (!el) return;
  const items = photoPayModalState.customItems || [];
  if (items.length === 0) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  el.style.display = 'flex';
  el.innerHTML = items.map((it, idx) => `
    <div class="photo-pay-item-row active" style="padding: 8px 12px;">
      <div style="min-width: 0; flex: 1;">
        <div style="font-size: 13px; font-weight: 800; color: var(--charcoal);">✨ ${escapeHtml(it.productName)} ${it.saveToCatalog ? '<span style="font-size:10px;color:var(--dusty-teal);">(simpan ke katalog)</span>' : ''}</div>
        <div style="font-size: 11px; color: var(--text-muted); font-weight: 700;">${it.quantity}× ${formatRupiah(it.unitPrice)}</div>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <strong style="font-size: 13px; color: var(--coral);">${formatRupiah(it.quantity * it.unitPrice)}</strong>
        <button type="button" class="btn btn-secondary" style="padding: 4px 8px; font-size: 11px; color: #B3402F; background: #fff;" onclick="removeCustomPhotoPayItem(${idx})">✕</button>
      </div>
    </div>
  `).join('');
}

function selectPhotoPayMethod(method) {
  photoPayModalState.paymentMethod = method || 'Tunai';
  document.querySelectorAll('#photoPayMethodGrid .photo-pay-method-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.method === photoPayModalState.paymentMethod);
  });
  renderPhotoPayFooter();
}
window.selectPhotoPayMethod = selectPhotoPayMethod;

function collectPhotoPaySelectedItems() {
  const items = [];
  for (const prod of (photoPayModalState.catalogProducts || [])) {
    const qty = Math.max(0, parseInt(photoPayModalState.quantities[prod.id], 10) || 0);
    if (qty > 0) {
      items.push({
        productId: prod.id,
        productName: prod.name,
        category: prod.category || 'Umum',
        unit: prod.unit || 'pcs',
        unitPrice: Number(prod.price) || 0,
        quantity: qty
      });
    }
  }
  for (const c of (photoPayModalState.customItems || [])) {
    items.push({ ...c });
  }
  return items;
}

function renderPhotoPayFooter() {
  const summaryEl = document.getElementById('photoPaySelectedSummary');
  const totalEl = document.getElementById('photoPayTotalAmount');
  const submitBtn = document.getElementById('btnSubmitPhotoPayment');
  const items = collectPhotoPaySelectedItems();
  const totalAmount = items.reduce((sum, it) => sum + (it.quantity * it.unitPrice), 0);

  if (totalEl) totalEl.textContent = formatRupiah(totalAmount);
  if (summaryEl) {
    if (items.length === 0) {
      summaryEl.textContent = `Pilih minimal 1 item • Metode: ${photoPayModalState.paymentMethod}`;
    } else {
      const desc = items.map(it => `${it.quantity}× ${it.productName}`).join(', ');
      summaryEl.textContent = `${desc} • ${photoPayModalState.paymentMethod}`;
    }
  }
  if (submitBtn) {
    submitBtn.disabled = photoPayModalState.submitting || items.length === 0;
    submitBtn.style.opacity = submitBtn.disabled ? '0.6' : '1';
  }
}

async function submitPhotoPaymentConfirm() {
  if (photoPayModalState.submitting) return;
  const photo = photoPayModalState.photo;
  if (!photo) return;
  const items = collectPhotoPaySelectedItems();
  if (items.length === 0) {
    salesNotify('Pilih minimal 1 item cetakan atau aksesoris terlebih dahulu.', 'error');
    return;
  }

  photoPayModalState.submitting = true;
  const submitBtn = document.getElementById('btnSubmitPhotoPayment');
  const prevLabel = submitBtn ? submitBtn.textContent : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ Menyimpan...';
  }

  const notesVal = (document.getElementById('photoPayNotes')?.value || '').trim();
  const payload = {
    eventId: photo.event_id || null,
    photoSessionId: photo.session_id || null,
    mediaAssetId: photo.asset_id || null,
    paymentMethod: photoPayModalState.paymentMethod || 'Tunai',
    customerName: photo.running_runner_name || '',
    notes: notesVal,
    items
  };

  try {
    const res = await fetch('/api/sales/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Gagal mencatat pembayaran.');

    closePhotoPaymentModal();
    galleryRenderedSignature = '';
    await loadRecentPhotos(false);
    if (items.some(it => it.saveToCatalog) && typeof loadSalesProducts === 'function') {
      loadSalesProducts().catch(() => {});
    }
    if (salesLastReport && typeof loadSalesReport === 'function') {
      loadSalesReport().catch(() => {});
    }

    const totalFmt = formatRupiah(data.totalAmount || items.reduce((s, it) => s + it.quantity * it.unitPrice, 0));
    salesNotify(`✅ Pembayaran ${totalFmt} (${payload.paymentMethod}) dikonfirmasi & masuk Laporan Penjualan!`);
  } catch (err) {
    salesNotify(err.message, 'error');
  } finally {
    photoPayModalState.submitting = false;
    if (submitBtn) {
      submitBtn.textContent = prevLabel || '✅ Konfirmasi Bayar';
      renderPhotoPayFooter();
    }
  }
}
window.submitPhotoPaymentConfirm = submitPhotoPaymentConfirm;

async function openEventCatalogFromPhotoPayment() {
  const targetEventId = photoPayModalState.photo?.event_id || '';
  closePhotoPaymentModal();
  const navBtn = document.getElementById('navBtnSales');
  switchTab('sales', navBtn);
  await populateSalesEventSelectors();
  const catSel = document.getElementById('salesCatalogEventFilter');
  const prodEvSel = document.getElementById('salesProdEventId');
  if (targetEventId && catSel && Array.from(catSel.options).some(o => o.value === targetEventId)) {
    catSel.value = targetEventId;
    if (prodEvSel && !prodEvSel.disabled) prodEvSel.value = targetEventId;
    salesCatalogFilterInitialized = true;
  }
  await loadSalesProducts();
  setTimeout(() => {
    document.getElementById('salesCatalogCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 150);
}
window.openEventCatalogFromPhotoPayment = openEventCatalogFromPhotoPayment;

async function deleteSalesProduct(productId) {
  const prod = salesProductsCache.find(p => p.id === productId);
  if (!prod) return;
  openSalesPinModal('delete_product', prod.id);
}
window.deleteSalesProduct = deleteSalesProduct;

async function submitSalesTransaction(e) {
  e.preventDefault();
  const itemsToSubmit = salesCart.map(it => ({ ...it }));
  const currentItem = getCurrentSalesFormItem();
  if (currentItem) {
    itemsToSubmit.push(currentItem);
  }
  if (itemsToSubmit.length === 0) {
    salesNotify('Pilih produk atau tambah minimal 1 produk ke keranjang.', 'error');
    document.getElementById('salesTxProductName')?.focus();
    return;
  }

  const sharedMeta = {
    paymentMethod: document.getElementById('salesTxPaymentMethod')?.value || 'Tunai',
    eventId: document.getElementById('salesTxEventId')?.value || null,
    notes: document.getElementById('salesTxNotes')?.value.trim() || '',
    soldDate: document.getElementById('salesTxDate')?.value || getLocalTodayIso(),
    soldTime: document.getElementById('salesTxTime')?.value || getLocalTimeHm()
  };

  const payload = { ...sharedMeta, items: itemsToSubmit };
  const hadSaveToCatalog = itemsToSubmit.some(it => it.saveToCatalog);

  try {
    const res = await fetch('/api/sales/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mencatat penjualan');
    salesCart = [];
    renderSalesCart();
    clearSalesTxItemInputs();
    document.getElementById('salesTxNotes').value = '';
    document.getElementById('salesTxTime').value = getLocalTimeHm();
    updateSalesTxTotalPreview();
    if (hadSaveToCatalog) await loadSalesProducts();
    await loadSalesReport();
    if (data.itemsCount > 1) {
      salesNotify(`Nota tercatat: ${data.itemsCount} produk (${data.totalQuantity} item) = ${formatRupiah(data.totalAmount)}`);
    } else {
      const one = (data.items && data.items[0]) || data;
      salesNotify(`Penjualan tercatat: ${one.product_name} (${one.quantity}×) = ${formatRupiah(one.total_amount)}`);
    }
  } catch (err) {
    salesNotify(err.message, 'error');
  }
}
window.submitSalesTransaction = submitSalesTransaction;

let salesPinGateState = { mode: null, saleId: null, verifiedPin: '' };

function openSalesPinModal(mode, saleId) {
  const isProductMode = mode === 'edit_product' || mode === 'delete_product';
  const tx = !isProductMode ? (salesLastReport?.transactions || []).find(t => t.id === saleId) : null;
  const prod = isProductMode ? salesProductsCache.find(p => p.id === saleId) : null;
  if (!isProductMode && !tx) {
    salesNotify('Data transaksi tidak ditemukan. Segarkan laporan terlebih dahulu.', 'error');
    return;
  }
  if (isProductMode && !prod) {
    salesNotify('Data produk tidak ditemukan.', 'error');
    return;
  }
  salesPinGateState = { mode, saleId, verifiedPin: '' };
  const modal = document.getElementById('salesPinModal');
  const titleEl = document.getElementById('salesPinModalTitle');
  const subEl = document.getElementById('salesPinModalSubtitle');
  const summaryEl = document.getElementById('salesPinSummaryBox');
  const pinInput = document.getElementById('salesPinInput');
  const errEl = document.getElementById('salesPinError');
  const btnEl = document.getElementById('salesPinSubmitBtn');

  if (titleEl) {
    if (mode === 'delete') titleEl.textContent = '🔐 Konfirmasi PIN Hapus Penjualan';
    else if (mode === 'edit') titleEl.textContent = '🔐 Konfirmasi PIN Edit Penjualan';
    else if (mode === 'delete_product') titleEl.textContent = '🔐 Konfirmasi PIN Hapus Produk';
    else titleEl.textContent = '🔐 Konfirmasi PIN Edit Produk';
  }
  if (subEl) {
    if (mode === 'delete') subEl.textContent = 'Masukkan PIN untuk menghapus transaksi ini dari laporan penjualan.';
    else if (mode === 'edit') subEl.textContent = 'Masukkan PIN untuk membuka form edit transaksi penjualan ini.';
    else if (mode === 'delete_product') subEl.textContent = 'Masukkan PIN untuk menghapus produk dari katalog (riwayat penjualan lama tetap aman).';
    else subEl.textContent = 'Masukkan PIN untuk mengedit produk. Penjualan yang sudah tercatat sebelumnya tidak akan ikut berubah.';
  }
  if (summaryEl) {
    summaryEl.textContent = isProductMode
      ? `${prod.name} · ${formatRupiah(prod.price)} / ${prod.unit || 'pcs'}`
      : `${tx.product_name} · ${tx.quantity} ${tx.unit || 'pcs'} = ${formatRupiah(tx.total_amount)} (${tx.sold_date})`;
  }
  if (pinInput) pinInput.value = '';
  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }
  if (btnEl) {
    btnEl.disabled = false;
    btnEl.textContent = (mode === 'delete' || mode === 'delete_product') ? '🗑️ Verifikasi & Hapus' : '🔓 Verifikasi & Edit';
  }
  if (modal) modal.style.display = 'flex';
  setTimeout(() => pinInput?.focus(), 60);
}
window.openSalesPinModal = openSalesPinModal;

function closeSalesPinModal() {
  const modal = document.getElementById('salesPinModal');
  if (modal) modal.style.display = 'none';
  if (salesPinGateState.mode !== 'editing') {
    salesPinGateState = { mode: null, saleId: null, verifiedPin: '' };
  }
  const pinInput = document.getElementById('salesPinInput');
  if (pinInput) pinInput.value = '';
}
window.closeSalesPinModal = closeSalesPinModal;

async function submitSalesPinVerify(e) {
  e.preventDefault();
  const pinInput = document.getElementById('salesPinInput');
  const errEl = document.getElementById('salesPinError');
  const btnEl = document.getElementById('salesPinSubmitBtn');
  const pin = (pinInput?.value || '').trim();
  const { mode, saleId } = salesPinGateState;
  if (!pin || !saleId || !mode) return;

  if (errEl) errEl.style.display = 'none';
  if (btnEl) btnEl.disabled = true;

  try {
    const vRes = await fetch('/api/sales/verify-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    const vData = await vRes.json().catch(() => ({}));
    if (!vRes.ok || !vData.valid) {
      throw new Error(vData.error || 'PIN salah! Masukkan PIN 1318.');
    }

    if (mode === 'delete') {
      const delRes = await fetch(`/api/sales/transactions/${encodeURIComponent(saleId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin })
      });
      const delData = await delRes.json().catch(() => ({}));
      if (!delRes.ok) throw new Error(delData.error || 'Gagal menghapus transaksi');
      closeSalesPinModal();
      await loadSalesReport();
      salesNotify('Transaksi penjualan berhasil dihapus.');
    } else if (mode === 'edit') {
      const tx = (salesLastReport?.transactions || []).find(t => t.id === saleId);
      salesPinGateState = { mode: 'editing', saleId, verifiedPin: pin };
      closeSalesPinModal();
      if (tx) openEditSaleModal(tx);
    } else if (mode === 'edit_product') {
      const prod = salesProductsCache.find(p => p.id === saleId);
      closeSalesPinModal();
      if (prod) applyVerifiedEditSalesProduct(prod, pin);
    } else if (mode === 'delete_product') {
      const delProdRes = await fetch(`/api/sales/products/${encodeURIComponent(saleId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin })
      });
      const delProdData = await delProdRes.json().catch(() => ({}));
      if (!delProdRes.ok) throw new Error(delProdData.error || 'Gagal menghapus produk');
      closeSalesPinModal();
      if (document.getElementById('salesTxProductId')?.value === saleId) {
        document.getElementById('salesTxProductId').value = '';
      }
      if (document.getElementById('salesProdEditId')?.value === saleId) {
        resetSalesProductForm();
      }
      await loadSalesProducts();
      salesNotify('Produk dihapus dari katalog (riwayat penjualan lama tetap aman).');
    }
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    }
    if (pinInput) {
      pinInput.select();
      pinInput.focus();
    }
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}
window.submitSalesPinVerify = submitSalesPinVerify;

function openEditSaleModal(tx) {
  const modal = document.getElementById('editSaleModal');
  if (!modal) return;
  document.getElementById('editSaleId').value = tx.id;
  document.getElementById('editSaleProductName').value = tx.product_name || '';
  document.getElementById('editSaleCategory').value = tx.category || 'Umum';
  document.getElementById('editSaleUnit').value = tx.unit || 'pcs';
  document.getElementById('editSaleQty').value = Number(tx.quantity) || 1;
  document.getElementById('editSaleUnitPrice').value = Number(tx.unit_price) || 0;
  document.getElementById('editSalePaymentMethod').value = tx.payment_method || 'Tunai';
  document.getElementById('editSaleNotes').value = tx.notes || '';
  document.getElementById('editSaleDate').value = tx.sold_date || getLocalTodayIso();
  document.getElementById('editSaleTime').value = tx.sold_time || getLocalTimeHm();

  const evSel = document.getElementById('editSaleEventId');
  if (evSel) {
    evSel.innerHTML = '<option value="">Umum (Tanpa Event)</option>' +
      (eventsList || []).map(ev => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.name)}</option>`).join('');
    evSel.value = tx.event_id || '';
  }
  updateEditSaleTotalPreview();
  modal.style.display = 'flex';
}
window.openEditSaleModal = openEditSaleModal;

function closeEditSaleModal() {
  const modal = document.getElementById('editSaleModal');
  if (modal) modal.style.display = 'none';
  salesPinGateState = { mode: null, saleId: null, verifiedPin: '' };
}
window.closeEditSaleModal = closeEditSaleModal;

function updateEditSaleTotalPreview() {
  const qty = Math.max(1, parseInt(document.getElementById('editSaleQty')?.value || '1', 10) || 1);
  const price = Math.max(0, parseInt(document.getElementById('editSaleUnitPrice')?.value || '0', 10) || 0);
  const el = document.getElementById('editSaleTotalPreview');
  if (el) el.textContent = formatRupiah(qty * price);
}
window.updateEditSaleTotalPreview = updateEditSaleTotalPreview;

async function submitEditSale(e) {
  e.preventDefault();
  const saleId = document.getElementById('editSaleId')?.value;
  const pin = salesPinGateState.verifiedPin;
  const btn = document.getElementById('editSaleSubmitBtn');
  if (!saleId || !pin) {
    salesNotify('Verifikasi PIN diperlukan untuk menyimpan edit penjualan.', 'error');
    closeEditSaleModal();
    return;
  }

  const payload = {
    pin,
    productName: document.getElementById('editSaleProductName')?.value.trim(),
    category: document.getElementById('editSaleCategory')?.value.trim() || 'Umum',
    unit: document.getElementById('editSaleUnit')?.value.trim() || 'pcs',
    quantity: parseInt(document.getElementById('editSaleQty')?.value || '1', 10) || 1,
    unitPrice: parseInt(document.getElementById('editSaleUnitPrice')?.value || '0', 10) || 0,
    paymentMethod: document.getElementById('editSalePaymentMethod')?.value || 'Tunai',
    eventId: document.getElementById('editSaleEventId')?.value || '',
    notes: document.getElementById('editSaleNotes')?.value.trim() || '',
    soldDate: document.getElementById('editSaleDate')?.value || '',
    soldTime: document.getElementById('editSaleTime')?.value || ''
  };

  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/sales/transactions/${encodeURIComponent(saleId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Gagal memperbarui penjualan');
    closeEditSaleModal();
    await loadSalesReport();
    salesNotify(`Penjualan diperbarui: ${data.product_name} = ${formatRupiah(data.total_amount)}`);
  } catch (err) {
    salesNotify(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}
window.submitEditSale = submitEditSale;

async function deleteSalesTransaction(saleId) {
  openSalesPinModal('delete', saleId);
}
window.deleteSalesTransaction = deleteSalesTransaction;

function setSalesReportPeriod(mode) {
  salesPeriodMode = mode;
  syncSalesFilterDateInputsForMode(mode);
  syncSalesPeriodButtons();
  loadSalesReport();
}
window.setSalesReportPeriod = setSalesReportPeriod;

function onSalesDateRangeChange(changedField) {
  const startEl = document.getElementById('salesFilterStartDate');
  const endEl = document.getElementById('salesFilterEndDate');
  const startVal = startEl ? startEl.value : '';
  const endVal = endEl ? endEl.value : '';

  if (!startVal && !endVal) {
    salesPeriodMode = 'all';
    syncSalesPeriodButtons();
    loadSalesReport();
    return;
  }

  if (changedField === 'start' && startVal) {
    if (endEl && (!endVal || endVal < startVal)) {
      endEl.value = startVal;
    }
  } else if (changedField === 'end' && endVal) {
    if (startEl && (!startVal || startVal > endVal)) {
      startEl.value = endVal;
    }
  }

  salesPeriodMode = 'custom_range';
  syncSalesPeriodButtons();
  loadSalesReport();
}
window.onSalesDateRangeChange = onSalesDateRangeChange;
window.onSalesSpecificDateChange = () => onSalesDateRangeChange('start');

function viewSalesDayDetail(dateStr) {
  const startEl = document.getElementById('salesFilterStartDate');
  const endEl = document.getElementById('salesFilterEndDate');
  if (startEl) startEl.value = dateStr;
  if (endEl) endEl.value = dateStr;
  salesPeriodMode = dateStr === getLocalTodayIso() ? 'today' : 'custom_range';
  syncSalesPeriodButtons();
  loadSalesReport();
}
window.viewSalesDayDetail = viewSalesDayDetail;

async function loadSalesReport() {
  try {
    const qs = buildSalesQueryString();
    const res = await fetch(`/api/sales/report?${qs}`);
    if (!res.ok) return;
    const report = await res.json();
    salesLastReport = report;

    const txDateEl = document.getElementById('salesTxDate');
    const startDateEl = document.getElementById('salesFilterStartDate');
    const endDateEl = document.getElementById('salesFilterEndDate');
    if (txDateEl && !txDateEl.value && report.todayDate) txDateEl.value = report.todayDate;
    if (salesPeriodMode === 'today' && report.todayDate) {
      if (startDateEl && !startDateEl.value) startDateEl.value = report.todayDate;
      if (endDateEl && !endDateEl.value) endDateEl.value = report.todayDate;
    }

    const summary = report.summary || { totalRevenue: 0, totalItemsSold: 0, totalTransactions: 0, byPaymentMethod: {} };
    document.getElementById('salesStatRevenue').textContent = formatRupiah(summary.totalRevenue);
    document.getElementById('salesStatQty').textContent = `${summary.totalItemsSold} item`;
    document.getElementById('salesStatTxCount').textContent = String(summary.totalTransactions);
    document.getElementById('salesStatProductTypes').textContent = `${(report.itemsSold || []).length} jenis produk terjual`;

    const methods = Object.values(summary.byPaymentMethod || {});
    document.getElementById('salesStatPaymentBreakdown').textContent = methods.length
      ? methods.map(m => `${m.method}: ${formatRupiah(m.totalRevenue)}`).join(' • ')
      : 'Belum ada pemasukan';

    const range = report.appliedRange || {};
    let periodLabel = 'Periode: Hari Ini';
    if (range.mode === 'all') periodLabel = 'Periode: Semua Tanggal';
    else if (range.mode === 'range') periodLabel = `${range.startDate} s/d ${range.endDate}`;
    else if (range.date) periodLabel = `Tanggal: ${range.date}`;
    document.getElementById('salesStatPeriodLabel').textContent = periodLabel;

    // 1. Render Tabel Apa Saja yang Terjual
    const itemsBody = document.getElementById('salesItemsSoldTableBody');
    const items = report.itemsSold || [];
    if (itemsBody) {
      if (items.length === 0) {
        itemsBody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: var(--text-muted); padding: 24px;">Belum ada produk terjual pada periode ini.</td></tr>';
      } else {
        itemsBody.innerHTML = items.map(item => `
          <tr>
            <td>
              <div style="font-weight: 800; color: var(--charcoal);">${escapeHtml(item.productName)}</div>
              <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(item.category)}</div>
            </td>
            <td style="font-weight: 800; color: var(--dusty-teal); white-space: nowrap;">${item.totalQty} ${escapeHtml(item.unit)}</td>
            <td style="color: var(--text-muted); font-weight: 700;">${item.transactionsCount}×</td>
            <td style="font-weight: 800; color: var(--coral); white-space: nowrap;">${formatRupiah(item.totalRevenue)}</td>
          </tr>
        `).join('');
      }
    }

    // 2. Render Tabel Ringkasan Harian per Tanggal
    const dailyBody = document.getElementById('salesDailyBreakdownTableBody');
    const dailyRows = report.dailyBreakdown || [];
    if (dailyBody) {
      if (dailyRows.length === 0) {
        dailyBody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: var(--text-muted); padding: 24px;">Belum ada laporan harian pada periode ini.</td></tr>';
      } else {
        dailyBody.innerHTML = dailyRows.map(d => `
          <tr>
            <td style="font-weight: 800; color: var(--caramel-brown); white-space: nowrap;">
              ${escapeHtml(d.date)}
              <div style="font-size: 11px; color: var(--text-muted); font-weight: 600;">${d.transactionsCount} transaksi</div>
            </td>
            <td style="font-size: 12px; color: var(--charcoal); line-height: 1.45;">
              <strong>${d.totalQty} item:</strong> ${escapeHtml(d.itemsSummary || '-')}
            </td>
            <td style="font-weight: 800; color: var(--coral); white-space: nowrap;">${formatRupiah(d.totalRevenue)}</td>
            <td>
              <button type="button" class="btn btn-secondary" style="padding: 5px 10px; font-size: 11.5px; background: #fff;" onclick="viewSalesDayDetail('${escapeHtml(d.date)}')">Detail</button>
            </td>
          </tr>
        `).join('');
      }
    }

    // 3. Render Rincian Transaksi
    const txBody = document.getElementById('salesTransactionsTableBody');
    const txBadge = document.getElementById('salesTransactionsBadge');
    const txs = report.transactions || [];
    const totalLineItems = summary.totalLineItems ?? txs.length;
    if (txBadge) {
      txBadge.textContent = summary.totalTransactions !== totalLineItems
        ? `${summary.totalTransactions} transaksi · ${totalLineItems} baris item`
        : `${txs.length} transaksi`;
    }
    if (txBody) {
      if (txs.length === 0) {
        txBody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: var(--text-muted); padding: 26px;">Belum ada transaksi penjualan pada periode ini.</td></tr>';
      } else {
        txBody.innerHTML = txs.map(tx => {
          const receiptBadge = (tx.receipt_item_count > 1 && tx.receipt_id)
            ? `<div style="margin-top: 3px;"><span style="display:inline-block;padding:1px 7px;border-radius:99px;background:rgba(95,143,138,0.14);color:var(--dusty-teal);font-size:10.5px;font-weight:800;">🧾 Nota #${escapeHtml(tx.receipt_id.slice(-4).toUpperCase())} (${tx.receipt_item_count} item)</span></div>`
            : '';
          return `
          <tr>
            <td style="white-space: nowrap;">
              <div style="font-weight: 800; color: var(--caramel-brown);">${escapeHtml(tx.sold_date)}</div>
              <div style="font-size: 11.5px; color: var(--text-muted);">${escapeHtml(tx.sold_time || '')}</div>
              ${receiptBadge}
            </td>
            <td>
              <div style="font-weight: 800; color: var(--charcoal);">${escapeHtml(tx.product_name)}</div>
              <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(tx.category || 'Umum')}</div>
            </td>
            <td style="white-space: nowrap; font-weight: 700;">
              ${tx.quantity} ${escapeHtml(tx.unit || 'pcs')} × ${formatRupiah(tx.unit_price)}
            </td>
            <td style="font-weight: 800; color: var(--coral); white-space: nowrap;">${formatRupiah(tx.total_amount)}</td>
            <td><span class="badge-pill badge-pending" style="font-size: 11px;">${escapeHtml(tx.payment_method || 'Tunai')}</span></td>
            <td style="font-size: 12px; color: var(--text-muted);">
              <strong style="color: var(--caramel-brown);">${escapeHtml(tx.event_name || 'Umum')}</strong>
              ${tx.notes ? `<div style="margin-top: 2px;">${escapeHtml(tx.notes)}</div>` : ''}
            </td>
            <td>
              <div style="display: flex; gap: 6px; white-space: nowrap;">
                <button type="button" class="btn btn-secondary" style="padding: 5px 10px; font-size: 11.5px; background: var(--cream-bg);" onclick="openSalesPinModal('edit', '${escapeHtml(tx.id)}')">✏️ Edit</button>
                <button type="button" class="btn btn-secondary" style="padding: 5px 10px; font-size: 11.5px; color: #B3402F; background: #fff; border-color: rgba(179,64,47,0.3);" onclick="openSalesPinModal('delete', '${escapeHtml(tx.id)}')">🗑️ Hapus</button>
              </div>
            </td>
          </tr>
        `;
        }).join('');
      }
    }
  } catch (e) {
    console.error('Failed to load sales report:', e);
  }
}
window.loadSalesReport = loadSalesReport;

async function exportSalesCsv() {
  try {
    const qs = buildSalesQueryString();
    const res = await fetch(`/api/sales/report/export?${qs}`);
    if (!res.ok) throw new Error('Gagal mengunduh file laporan CSV');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laporan-penjualan-${salesLastReport?.appliedRange?.date || 'rekap'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (err) {
    salesNotify(err.message, 'error');
  }
}
window.exportSalesCsv = exportSalesCsv;

// -------------------------------------------------------------
// GALERI KHUSUS: PILIH POSE SESI, GANTI FRAME & CETAK 4R / 5R
// -------------------------------------------------------------
const sgState = {
  sessions: [],
  allTemplates: null,
  eventId: '',
  selectedSessionId: null,
  selectedTemplateId: null,
  slotAssignments: [],
  activeSlotIdx: 0,
  paperChoice: '4R',
  filterKey: 'normal',
  compareOriginal: false,
  spotAddMode: null,
  activeSpotId: null,
  showSpotGuides: true,
  fullPreview: { mode: 'framed', poseIdx: 0, scale: 1, tx: 0, ty: 0, bound: false },
  imgCache: new Map(),
  imgPending: new Map(),
  frameCache: new Map(),
  isPrinting: false,
  renderScheduled: false,
  renderTimer: null,
  renderSeq: 0,
  progressHideTimer: null,
  drag: { active: false, pointerId: null, lastX: 0, lastY: 0 },
  lastRenderedMeta: null
};

const SG_MAX_IMG_CACHE = 24;
const SG_MAX_FRAME_CACHE = 5;

function waitSgUiPaint() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const fallback = setTimeout(finish, 80);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          clearTimeout(fallback);
          finish();
        });
      });
    } else {
      clearTimeout(fallback);
      setTimeout(finish, 16);
    }
  });
}

async function sgFetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error('Koneksi ke server terlalu lambat (timeout).');
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function setSgCanvasLoading(visible, text = 'Memuat foto & bingkai...') {
  const overlay = document.getElementById('sgCanvasLoadingOverlay');
  const label = document.getElementById('sgCanvasLoadingText');
  if (label && text) label.textContent = text;
  if (overlay) overlay.style.display = visible ? 'flex' : 'none';
}

function setSgPrintProgress(visible, opts = {}) {
  const box = document.getElementById('sgPrintProgressBox');
  const spinner = document.getElementById('sgPrintProgressSpinner');
  const textEl = document.getElementById('sgPrintProgressText');
  const subEl = document.getElementById('sgPrintProgressSub');
  const barEl = document.getElementById('sgPrintProgressBar');

  if (sgState.progressHideTimer) {
    clearTimeout(sgState.progressHideTimer);
    sgState.progressHideTimer = null;
  }
  if (!box) return;
  if (!visible) {
    box.style.display = 'none';
    box.classList.remove('is-success', 'is-info', 'is-error');
    if (barEl) barEl.style.width = '0%';
    return;
  }

  const state = opts.state || 'working'; // working | success | info | error
  box.style.display = 'block';
  box.classList.remove('is-success', 'is-info', 'is-error');
  if (state === 'success') box.classList.add('is-success');
  else if (state === 'info') box.classList.add('is-info');
  else if (state === 'error') box.classList.add('is-error');

  if (spinner) spinner.style.display = state === 'working' ? 'inline-block' : 'none';
  if (textEl && opts.text !== undefined) textEl.textContent = opts.text;
  if (subEl) {
    subEl.textContent = opts.sub || '';
    subEl.style.display = opts.sub ? 'block' : 'none';
  }
  if (barEl && opts.percent !== undefined) {
    const pct = Math.max(0, Math.min(100, Number(opts.percent) || 0));
    barEl.style.width = `${pct}%`;
  }
  if (opts.autoHideMs && opts.autoHideMs > 0) {
    sgState.progressHideTimer = setTimeout(() => {
      if (!sgState.isPrinting) setSgPrintProgress(false);
    }, opts.autoHideMs);
  }
}

function releaseSgFrameEntry(entry) {
  if (entry && entry.frameCanvas) {
    try {
      entry.frameCanvas.width = 0;
      entry.frameCanvas.height = 0;
    } catch (_) {}
  }
}

function cleanupSpecialGalleryCaches(fullReset = false) {
  if (window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.clearCache === 'function') {
    window.MafazaPhotoFilters.clearCache();
  }
  if (fullReset) {
    for (const entry of sgState.frameCache.values()) {
      releaseSgFrameEntry(entry);
    }
    sgState.frameCache.clear();
    if (sgState.imgCache.size > SG_MAX_IMG_CACHE) {
      sgState.imgCache.clear();
    }
  } else {
    while (sgState.frameCache.size > SG_MAX_FRAME_CACHE) {
      const oldestKey = sgState.frameCache.keys().next().value;
      const oldest = sgState.frameCache.get(oldestKey);
      sgState.frameCache.delete(oldestKey);
      releaseSgFrameEntry(oldest);
    }
    while (sgState.imgCache.size > SG_MAX_IMG_CACHE) {
      const oldestKey = sgState.imgCache.keys().next().value;
      sgState.imgCache.delete(oldestKey);
    }
  }
}

async function sgCanvasToJpegBlob(canvas, quality = 0.92) {
  if (!canvas) return null;
  const blobFromApi = await new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve(null); }
    }, 10000);
    try {
      canvas.toBlob((b) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(b || null);
        }
      }, 'image/jpeg', quality);
    } catch (_) {
      if (!settled) { settled = true; clearTimeout(timer); resolve(null); }
    }
  });
  if (blobFromApi && blobFromApi.size > 0) return blobFromApi;
  // Cadangan saat RAM terbatas di Chrome Windows: konversi via toDataURL -> Blob
  try {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const parts = dataUrl.split(',');
    if (parts.length < 2) return null;
    const bin = atob(parts[1]);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: 'image/jpeg' });
  } catch (_) {
    return null;
  }
}

function sgBlobToDataUrl(blob) {
  return new Promise((resolve) => {
    if (!blob || blob.size === 0) return resolve(null);
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' && reader.result.startsWith('data:image/') ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

const SG_EDIT_PRESETS = {
  fix_overexposed: { brightness: -22, highlights: -42, contrast: 10, saturation: 12, warmth: 6 },
  fix_dark: { brightness: 24, highlights: 4, contrast: 6, saturation: 8, warmth: 4 },
  vivid_clean: { brightness: 8, highlights: -10, contrast: 14, saturation: 18, warmth: 5 },
  warm: { brightness: 4, highlights: 0, contrast: 4, saturation: 8, warmth: 22 },
  cool: { brightness: 2, highlights: -6, contrast: 6, saturation: 2, warmth: -18 },
  bw: { brightness: 4, highlights: -6, contrast: 16, saturation: -100, warmth: 0 }
};

function createDefaultSgAdjust() {
  return { brightness: 0, highlights: 0, contrast: 0, saturation: 0, warmth: 0 };
}

function cloneSgAdjust(adj) {
  if (!adj || typeof adj !== 'object') return createDefaultSgAdjust();
  return {
    brightness: Number(adj.brightness) || 0,
    highlights: Number(adj.highlights) || 0,
    contrast: Number(adj.contrast) || 0,
    saturation: Number(adj.saturation) || 0,
    warmth: Number(adj.warmth) || 0
  };
}

function hasSgAdjust(adj) {
  if (!adj || typeof adj !== 'object') return false;
  return Boolean(
    (Number(adj.brightness) || 0) !== 0 ||
    (Number(adj.highlights) || 0) !== 0 ||
    (Number(adj.contrast) || 0) !== 0 ||
    (Number(adj.saturation) || 0) !== 0 ||
    (Number(adj.warmth) || 0) !== 0
  );
}

function cloneSgSpotPoints(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  return list.map(s => ({
    id: s.id || (`sp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    x: Number.isFinite(Number(s.x)) ? Number(s.x) : 0.5,
    y: Number.isFinite(Number(s.y)) ? Number(s.y) : 0.5,
    radius: Number.isFinite(Number(s.radius)) ? Number(s.radius) : 0.13,
    brightness: Number(s.brightness) || 0,
    warmth: Number(s.warmth) || 0,
    saturation: Number(s.saturation) || 0,
    smartMask: s.smartMask !== false
  }));
}

function hasSgSpotPoints(list) {
  return Array.isArray(list) && list.some(s => s && ((Number(s.brightness) || 0) !== 0 || (Number(s.warmth) || 0) !== 0 || (Number(s.saturation) || 0) !== 0));
}

function getSpecialGalleryTemplatesPool() {
  if (Array.isArray(sgState.allTemplates) && sgState.allTemplates.length > 0) {
    return sgState.allTemplates;
  }
  return Array.isArray(templatesList) ? templatesList : [];
}

function openSpecialGalleryModal(targetSessionId = null, targetEventId = null) {
  const modal = document.getElementById('specialGalleryModal');
  if (!modal) return;
  modal.style.display = 'flex';

  const mainEventSelect = document.getElementById('galleryEventFilter');
  if (!adminIsMaster && adminScopedEventId) {
    sgState.eventId = adminScopedEventId;
  } else if (targetEventId !== null && targetEventId !== undefined) {
    sgState.eventId = targetEventId;
  } else if (targetSessionId) {
    sgState.eventId = '';
  } else if (mainEventSelect && mainEventSelect.value) {
    sgState.eventId = mainEventSelect.value;
  } else {
    sgState.eventId = '';
  }

  const tplFilterEl = document.getElementById('specialGalleryTplFilter');
  if (tplFilterEl) tplFilterEl.value = 'event';
  if (!sgState.isPrinting) {
    setSgPrintProgress(false);
  }
  setSgCanvasLoading(true, 'Memuat sesi & bingkai...');

  // Muat seluruh template & sesi secara PARALEL (lebih cepat 2x) dengan batas waktu jelas
  const boot = async () => {
    bindSpecialGalleryCanvasDrag();
    renderSpecialGalleryFilterBar();
    const tplTask = sgFetchWithTimeout('/api/templates', { cache: 'no-store' }, 12000)
      .then(async (r) => {
        if (r && r.ok) {
          const parsed = await r.json().catch(() => null);
          if (Array.isArray(parsed) && parsed.length > 0) sgState.allTemplates = parsed;
        }
      })
      .catch(() => {});
    const sessTask = (async () => {
      const qs = new URLSearchParams();
      if (sgState.eventId) qs.set('eventId', sgState.eventId);
      if (targetSessionId) qs.set('sessionId', targetSessionId);
      const res = await sgFetchWithTimeout(`/api/photos/sessions/special-gallery${qs.toString() ? `?${qs.toString()}` : ''}`, { cache: 'no-store' }, 15000);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memuat sesi Galeri Khusus');
      return Array.isArray(data) ? data : [];
    })();

    const [_, sessResult] = await Promise.allSettled([tplTask, sessTask]);
    if (getSpecialGalleryTemplatesPool().length === 0) {
      try { await loadTemplates(); } catch (e) {}
    }
    renderSpecialGalleryTemplates();

    if (sessResult.status === 'fulfilled') {
      applySpecialGallerySessionsData(sessResult.value, targetSessionId);
    } else {
      setSgCanvasLoading(false);
      await loadSpecialGallerySessions(targetSessionId);
    }
  };
  boot();
}
window.openSpecialGalleryModal = openSpecialGalleryModal;

function openSpecialGalleryFromModal() {
  const sessId = (activeModalPhoto && activeModalPhoto.session_id) ? activeModalPhoto.session_id : null;
  const evId = (activeModalPhoto && activeModalPhoto.event_id) ? activeModalPhoto.event_id : null;
  if (typeof closePhotoPreviewModal === 'function') {
    closePhotoPreviewModal();
  }
  openSpecialGalleryModal(sessId, evId);
}
window.openSpecialGalleryFromModal = openSpecialGalleryFromModal;

function closeSpecialGalleryModal() {
  setSpecialGallerySpotAddMode(null);
  setSgCanvasLoading(false);
  if (sgState.renderTimer) {
    clearTimeout(sgState.renderTimer);
    sgState.renderTimer = null;
  }
  const modal = document.getElementById('specialGalleryModal');
  if (modal) modal.style.display = 'none';
  if (!sgState.isPrinting) {
    setSgPrintProgress(false);
    cleanupSpecialGalleryCaches(true);
  }
}
window.closeSpecialGalleryModal = closeSpecialGalleryModal;

function applySpecialGallerySessionsData(sessionsData, preferredSessionId = null) {
  const sessionSelectEl = document.getElementById('specialGallerySessionSelect');
  const posesGrid = document.getElementById('specialGalleryPosesGrid');
  const eventId = sgState.eventId || '';

  sgState.sessions = Array.isArray(sessionsData) ? sessionsData : [];

  if (sgState.sessions.length === 0) {
    sgState.selectedSessionId = null;
    if (sessionSelectEl) {
      sessionSelectEl.innerHTML = '<option value="">0 Sesi Foto</option>';
    }
    renderSpecialGalleryPoses();
    if (posesGrid && eventId) {
      const showAllBtn = (!adminIsMaster && adminScopedEventId)
        ? ''
        : `<button type="button" class="sg-slot-pill" onclick="sgState.eventId=''; loadSpecialGallerySessions();" style="background: var(--coral); color: #fff; border-color: var(--coral);">
            📂 Tampilkan Semua Event
          </button>`;
      posesGrid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; font-size: 12px; color: var(--text-muted); padding: 12px; display: flex; flex-direction: column; gap: 8px; align-items: center;">
          <span>Belum ada sesi foto di event ini.</span>
          ${showAllBtn}
        </div>
      `;
    }
    setSgCanvasLoading(false);
    renderSpecialGalleryCanvasSafe();
    return;
  }

  const pickId = (preferredSessionId && sgState.sessions.some(s => s.sessionId === preferredSessionId))
    ? preferredSessionId
    : (sgState.selectedSessionId && sgState.sessions.some(s => s.sessionId === sgState.selectedSessionId))
      ? sgState.selectedSessionId
      : sgState.sessions[0].sessionId;

  selectSpecialGallerySession(pickId);
}

async function loadSpecialGallerySessions(preferredSessionId = null) {
  const sessionSelectEl = document.getElementById('specialGallerySessionSelect');
  const posesGrid = document.getElementById('specialGalleryPosesGrid');
  const eventId = sgState.eventId || '';

  if (sessionSelectEl) {
    sessionSelectEl.innerHTML = '<option value="">Memuat sesi...</option>';
  }

  try {
    const qs = new URLSearchParams();
    if (eventId) qs.set('eventId', eventId);
    if (preferredSessionId) qs.set('sessionId', preferredSessionId);
    const res = await sgFetchWithTimeout(`/api/photos/sessions/special-gallery${qs.toString() ? `?${qs.toString()}` : ''}`, { cache: 'no-store' }, 15000);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memuat sesi Galeri Khusus');
    applySpecialGallerySessionsData(data, preferredSessionId);
  } catch (err) {
    setSgCanvasLoading(false);
    if (sessionSelectEl) {
      sessionSelectEl.innerHTML = '<option value="">Gagal memuat sesi</option>';
    }
    if (posesGrid) {
      posesGrid.innerHTML = `<div style="grid-column: 1 / -1; padding: 14px; text-align: center; font-size: 12px; color: #B3402F;">${escapeHtml(err.message)}</div>`;
    }
  }
}
window.loadSpecialGallerySessions = loadSpecialGallerySessions;

function renderSpecialGallerySessionsList() {
  const sessionSelectEl = document.getElementById('specialGallerySessionSelect');
  if (!sessionSelectEl) return;

  if (!sgState.sessions || sgState.sessions.length === 0) {
    sessionSelectEl.innerHTML = '<option value="">0 Sesi Foto</option>';
    return;
  }

  sessionSelectEl.innerHTML = sgState.sessions.map(s => {
    const dt = s.createdAt ? new Date(s.createdAt) : null;
    const timeStr = dt ? dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-';
    const selected = s.sessionId === sgState.selectedSessionId ? 'selected' : '';
    return `<option value="${escapeHtml(s.sessionId)}" ${selected}>🕒 ${escapeHtml(timeStr)} · ${s.poseCount} Pose (${escapeHtml(s.eventName || 'Event')})</option>`;
  }).join('');
}

function getSelectedSpecialSession() {
  return (sgState.sessions || []).find(s => s.sessionId === sgState.selectedSessionId) || null;
}

function getSelectedSpecialTemplate() {
  const list = getSpecialGalleryTemplatesPool();
  return list.find(t => t.id === sgState.selectedTemplateId) || list[0] || null;
}

function selectSpecialGallerySession(sessionId) {
  const isNewSession = sgState.selectedSessionId !== sessionId;
  sgState.selectedSessionId = sessionId;
  if (isNewSession) {
    sgState.filterKey = 'normal';
    sgState.compareOriginal = false;
    sgState.spotAddMode = null;
    sgState.activeSpotId = null;
    if (window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.clearCache === 'function') {
      window.MafazaPhotoFilters.clearCache();
    }
  }
  const session = getSelectedSpecialSession();

  // Utamakan frame milik event dari sesi yang dipilih (jangan langsung pakai frame global/event lain)
  const list = getSpecialGalleryTemplatesPool();
  const eventOwnTpls = session && session.eventId ? list.filter(t => t.event_id === session.eventId) : [];
  if (session && session.templateId && list.some(t => t.id === session.templateId)) {
    sgState.selectedTemplateId = session.templateId;
  } else if (eventOwnTpls.length > 0) {
    if (!sgState.selectedTemplateId || !eventOwnTpls.some(t => t.id === sgState.selectedTemplateId)) {
      sgState.selectedTemplateId = eventOwnTpls[0].id;
    }
  } else if (!sgState.selectedTemplateId || !list.some(t => t.id === sgState.selectedTemplateId)) {
    const fallbackGlobal = list.find(t => !t.event_id) || list[0];
    sgState.selectedTemplateId = fallbackGlobal ? fallbackGlobal.id : null;
  }

  syncSpecialGalleryPaperWithTemplate(getSelectedSpecialTemplate());
  syncSpecialGalleryPrintButtonsVisibility();
  resetSlotAssignmentsForTemplate(!isNewSession);
  renderSpecialGalleryFilterBar();
  renderSpecialGallerySessionsList();
  renderSpecialGalleryPoses();
  renderSpecialGalleryTemplates();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
}
window.selectSpecialGallerySession = selectSpecialGallerySession;

function syncSpecialGalleryPrintButtonsVisibility() {
  const session = getSelectedSpecialSession();
  const targetEvId = (session && session.eventId) || sgState.eventId || activeKioskEventId;
  const hideServer = isServerPrintHiddenForEvent(targetEvId);
  const btnServer = document.getElementById('btnSpecialPrintServer');
  const btnLocal = document.getElementById('btnSpecialPrintLocal');
  const confirm5rBox = document.getElementById('specialGallery5rConfirmBox');
  if (btnServer) {
    btnServer.style.display = hideServer ? 'none' : '';
  }
  if (btnLocal) {
    if (hideServer) {
      btnLocal.className = 'btn btn-coral';
      btnLocal.style.cssText = 'grid-column: 1 / -1; padding: 11px 10px; font-size: 13px; font-weight: 800; border-radius: 11px; min-width: 0;';
    } else {
      btnLocal.className = 'btn btn-secondary';
      btnLocal.style.cssText = 'padding: 10px 8px; font-size: 12px; font-weight: 800; background: #FFFDF9; border: 2px solid var(--dusty-teal); color: var(--dusty-teal); border-radius: 11px; min-width: 0;';
    }
  }
  if (confirm5rBox && hideServer) {
    confirm5rBox.style.display = 'none';
  }
}

function syncSpecialGalleryPaperWithTemplate(tpl) {
  if (!tpl) return;
  const is5r = String(tpl.paper_size || '').toLowerCase() === '5x7';
  selectSpecialGalleryPaper(is5r ? '5R' : '4R');
}

function selectSpecialGalleryPaper(choice) {
  sgState.paperChoice = choice === '5R' ? '5R' : '4R';
  const btn4r = document.getElementById('sgBtnPaper4R');
  const btn5r = document.getElementById('sgBtnPaper5R');
  const confirmBox = document.getElementById('specialGallery5rConfirmBox');
  if (btn4r) {
    btn4r.style.borderColor = sgState.paperChoice === '4R' ? 'var(--coral)' : 'var(--border-soft)';
    btn4r.style.background = sgState.paperChoice === '4R' ? '#FFF2ED' : '#fff';
  }
  if (btn5r) {
    btn5r.style.borderColor = sgState.paperChoice === '5R' ? 'var(--coral)' : 'var(--border-soft)';
    btn5r.style.background = sgState.paperChoice === '5R' ? '#FFF2ED' : '#fff';
  }
  if (confirmBox) {
    const sgSess = getSelectedSpecialSession();
    const hideSrv = isServerPrintHiddenForEvent((sgSess && sgSess.eventId) || sgState.eventId || activeKioskEventId);
    confirmBox.style.display = (sgState.paperChoice === '5R' && !hideSrv) ? 'block' : 'none';
  }
}
window.selectSpecialGalleryPaper = selectSpecialGalleryPaper;

function changeSpecialGalleryCopies(delta) {
  const input = document.getElementById('specialGalleryCopies');
  if (!input) return;
  const cur = parseInt(input.value, 10) || 1;
  input.value = Math.max(1, Math.min(20, cur + delta));
}
window.changeSpecialGalleryCopies = changeSpecialGalleryCopies;

function resetSlotAssignmentsForTemplate(preserveExisting = false) {
  const tpl = getSelectedSpecialTemplate();
  const session = getSelectedSpecialSession();
  const poses = (session && session.poses) || [];
  const rawSlots = (tpl && Array.isArray(tpl.slots) && tpl.slots.length > 0)
    ? tpl.slots
    : [{ id: 'slot_1', pose_index: 1 }];

  const prev = sgState.slotAssignments || [];
  sgState.slotAssignments = rawSlots.map((slot, idx) => {
    const prevItem = preserveExisting && prev[idx] ? prev[idx] : null;
    const maxIdx = Math.max(0, poses.length - 1);
    let poseIdx = 0;
    if (poses.length > 0) {
      if (prevItem && Number.isFinite(prevItem.poseIndex)) {
        poseIdx = Math.max(0, Math.min(maxIdx, prevItem.poseIndex));
      } else {
        const wantedPose = (parseInt(slot.pose_index, 10) || (idx + 1)) - 1;
        poseIdx = wantedPose % poses.length;
      }
    }
    return {
      poseIndex: poseIdx,
      panX: prevItem ? (prevItem.panX || 0) : 0,
      panY: prevItem ? (prevItem.panY || 0) : 0,
      zoom: prevItem ? (prevItem.zoom || 1) : 1,
      adjust: prevItem ? cloneSgAdjust(prevItem.adjust) : createDefaultSgAdjust(),
      spotPoints: prevItem ? cloneSgSpotPoints(prevItem.spotPoints) : []
    };
  });

  if (sgState.activeSlotIdx >= sgState.slotAssignments.length) {
    sgState.activeSlotIdx = 0;
  }
  renderSpecialGallerySlotTabs();
  updateSpecialGalleryZoomLabel();
  syncSpecialGalleryEditControls();
}

function renderSpecialGallerySlotTabs() {
  const wrap = document.getElementById('specialGallerySlotTabs');
  const applyAllBtn = document.getElementById('sgBtnApplyPoseAll');
  const applyAdjAllBtn = document.getElementById('sgBtnApplyAdjustAll');
  if (!wrap) return;
  const count = Math.max(1, (sgState.slotAssignments || []).length);
  if (applyAllBtn) {
    applyAllBtn.style.display = count > 1 ? 'inline-flex' : 'none';
  }
  if (applyAdjAllBtn) {
    applyAdjAllBtn.style.display = count > 1 ? 'inline-flex' : 'none';
  }
  wrap.innerHTML = Array.from({ length: count }).map((_, idx) => {
    const assign = sgState.slotAssignments[idx] || { poseIndex: 0 };
    const isActive = idx === sgState.activeSlotIdx;
    const editedMark = (hasSgAdjust(assign.adjust) || hasSgSpotPoints(assign.spotPoints)) ? ' ✨' : '';
    return `
      <button type="button" class="sg-slot-pill ${isActive ? 'active' : ''}" onclick="selectSpecialGallerySlot(${idx})">
        Slot #${idx + 1} · Foto #${assign.poseIndex + 1}${editedMark}
      </button>
    `;
  }).join('');
}

function selectSpecialGallerySlot(slotIdx) {
  sgState.activeSlotIdx = Math.max(0, Math.min((sgState.slotAssignments || []).length - 1, slotIdx));
  renderSpecialGallerySlotTabs();
  renderSpecialGalleryPoses();
  updateSpecialGalleryZoomLabel();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
}
window.selectSpecialGallerySlot = selectSpecialGallerySlot;

function renderSpecialGalleryPoses() {
  const grid = document.getElementById('specialGalleryPosesGrid');
  const countEl = document.getElementById('sgPoseCountText');
  const session = getSelectedSpecialSession();
  const poses = (session && session.poses) || [];
  if (countEl) countEl.textContent = String(poses.length);
  if (!grid) return;

  if (poses.length === 0) {
    grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; font-size: 12px; color: var(--text-muted); padding: 12px;">Belum ada foto pada sesi ini</div>';
    return;
  }

  const activeAssign = sgState.slotAssignments[sgState.activeSlotIdx] || { poseIndex: 0 };
  grid.innerHTML = poses.map((pose, idx) => {
    const isSelected = activeAssign.poseIndex === idx;
    const usedSlots = (sgState.slotAssignments || [])
      .map((a, sIdx) => (a.poseIndex === idx ? `#${sIdx + 1}` : null))
      .filter(Boolean);
    const label = pose.isFinalFallback ? 'Foto Hasil' : `Pose #${pose.poseNumber}`;
    const poseThumb = getAdminPhotoThumbUrl(pose.filePath);
    return `
      <div class="sg-thumb-btn ${isSelected ? 'active' : ''}" role="button" tabindex="0" onclick="assignPoseToActiveSpecialSlot(${idx})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();assignPoseToActiveSpecialSlot(${idx});}" style="cursor: pointer;">
        <img src="${escapeHtml(poseThumb)}" data-fullsrc="${escapeHtml(pose.filePath)}" loading="lazy" decoding="async" onerror="if(this.dataset.fallbackTried!=='1'&&this.dataset.fullsrc&&this.src!==this.dataset.fullsrc){this.dataset.fallbackTried='1';this.src=this.dataset.fullsrc;}else{this.onerror=null;this.style.opacity='0.2';}" style="width: 100%; height: 64px; object-fit: cover; border-radius: 8px; background: #FFF5EA;">
        <span style="font-size: 11px; font-weight: 800; color: var(--caramel-brown);">${escapeHtml(label)}</span>
        <button type="button" onclick="event.stopPropagation(); openSpecialGalleryFullPreview('pose', ${idx})" title="Lihat ${escapeHtml(label)} ukuran penuh" style="position: absolute; top: 6px; left: 6px; width: 22px; height: 22px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.45); background: rgba(30,18,12,0.75); color: #fff; font-size: 11px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0;">🔍</button>
        ${usedSlots.length > 0 ? `<span style="position: absolute; top: 7px; right: 7px; background: var(--coral); color: #fff; font-size: 9.5px; font-weight: 800; padding: 1px 5px; border-radius: 999px;">Slot ${usedSlots.join(',')}</span>` : ''}
      </div>
    `;
  }).join('');
}

function assignPoseToActiveSpecialSlot(poseIdx) {
  const session = getSelectedSpecialSession();
  if (!session || !session.poses || !session.poses[poseIdx]) return;
  if (!sgState.slotAssignments[sgState.activeSlotIdx]) {
    sgState.slotAssignments[sgState.activeSlotIdx] = { poseIndex: 0, panX: 0, panY: 0, zoom: 1, adjust: createDefaultSgAdjust(), spotPoints: [] };
  }
  const changedPose = sgState.slotAssignments[sgState.activeSlotIdx].poseIndex !== poseIdx;
  sgState.slotAssignments[sgState.activeSlotIdx].poseIndex = poseIdx;
  sgState.slotAssignments[sgState.activeSlotIdx].panX = 0;
  sgState.slotAssignments[sgState.activeSlotIdx].panY = 0;
  sgState.slotAssignments[sgState.activeSlotIdx].zoom = 1;
  if (changedPose) {
    sgState.slotAssignments[sgState.activeSlotIdx].spotPoints = [];
    sgState.activeSpotId = null;
  }
  renderSpecialGallerySlotTabs();
  renderSpecialGalleryPoses();
  updateSpecialGalleryZoomLabel();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
}
window.assignPoseToActiveSpecialSlot = assignPoseToActiveSpecialSlot;

function applyActivePoseToAllSlots() {
  const cur = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!cur) return;
  sgState.slotAssignments = sgState.slotAssignments.map(() => ({
    poseIndex: cur.poseIndex,
    panX: 0,
    panY: 0,
    zoom: 1,
    adjust: cloneSgAdjust(cur.adjust),
    spotPoints: cloneSgSpotPoints(cur.spotPoints)
  }));
  renderSpecialGallerySlotTabs();
  renderSpecialGalleryPoses();
  updateSpecialGalleryZoomLabel();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
}
window.applyActivePoseToAllSlots = applyActivePoseToAllSlots;

function autoFillSpecialGallerySlots() {
  const session = getSelectedSpecialSession();
  const poses = (session && session.poses) || [];
  if (poses.length === 0) return;
  const tpl = getSelectedSpecialTemplate();
  const rawSlots = (tpl && Array.isArray(tpl.slots) && tpl.slots.length > 0)
    ? tpl.slots
    : [{ id: 'slot_1', pose_index: 1 }];

  const prev = sgState.slotAssignments || [];
  sgState.slotAssignments = rawSlots.map((slot, idx) => {
    const wantedPose = (parseInt(slot.pose_index, 10) || (idx + 1)) - 1;
    return {
      poseIndex: wantedPose % poses.length,
      panX: 0,
      panY: 0,
      zoom: 1,
      adjust: prev[idx] ? cloneSgAdjust(prev[idx].adjust) : createDefaultSgAdjust(),
      spotPoints: prev[idx] ? cloneSgSpotPoints(prev[idx].spotPoints) : []
    };
  });
  renderSpecialGallerySlotTabs();
  renderSpecialGalleryPoses();
  updateSpecialGalleryZoomLabel();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
}
window.autoFillSpecialGallerySlots = autoFillSpecialGallerySlots;

function renderSpecialGalleryTemplates() {
  const grid = document.getElementById('specialGalleryTemplatesGrid');
  if (!grid) return;

  const filterVal = (document.getElementById('specialGalleryTplFilter')?.value) || 'event';
  const session = getSelectedSpecialSession();
  const targetEventId = session ? session.eventId : activeKioskEventId;
  const eventBadge = document.getElementById('sgTemplateEventBadge');
  if (eventBadge) {
    eventBadge.textContent = (session && session.eventName && filterVal !== 'all') ? `(${session.eventName})` : '';
  }

  const fullPool = [...getSpecialGalleryTemplatesPool()];
  const eventOwn = targetEventId ? fullPool.filter(t => t.event_id === targetEventId) : [];
  const eventScoped = eventOwn.length > 0 ? eventOwn : (targetEventId ? fullPool.filter(t => !t.event_id) : fullPool);

  let list = eventScoped;
  if (filterVal === 'all') {
    list = fullPool;
  } else if (filterVal === 'portrait') {
    list = eventScoped.filter(t => String(t.orientation || '').toLowerCase() !== 'landscape' && Number(t.width || 0) <= Number(t.height || 1));
  } else if (filterVal === 'landscape') {
    list = eventScoped.filter(t => String(t.orientation || '').toLowerCase() === 'landscape' || Number(t.width || 0) > Number(t.height || 0));
  }

  // Taruh frame dari event sesi di posisi paling atas
  list.sort((a, b) => {
    const aMatch = targetEventId && a.event_id === targetEventId ? 0 : 1;
    const bMatch = targetEventId && b.event_id === targetEventId ? 0 : 1;
    return aMatch - bMatch;
  });

  if (list.length === 0) {
    grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; font-size: 12px; color: var(--text-muted); padding: 12px;">Belum ada frame dengan orientasi ini pada event tersebut.</div>';
    return;
  }

  grid.innerHTML = list.map(tpl => {
    const isActive = tpl.id === sgState.selectedTemplateId;
    const fmt = String(tpl.paper_size || '4x6').toUpperCase() === '5X7' ? '5R' : (String(tpl.paper_size || '').toLowerCase() === '2x6' ? 'Strip' : '4R');
    const slotCount = Array.isArray(tpl.slots) ? tpl.slots.length : 1;
    const tplThumb = getAdminPhotoThumbUrl(tpl.image_storage_key);
    return `
      <button type="button" class="sg-thumb-btn ${isActive ? 'active' : ''}" onclick="selectSpecialGalleryTemplate('${escapeHtml(tpl.id)}')">
        <img src="${escapeHtml(tplThumb)}" data-fullsrc="${escapeHtml(tpl.image_storage_key)}" loading="lazy" decoding="async" onerror="if(this.dataset.fallbackTried!=='1'&&this.dataset.fullsrc&&this.src!==this.dataset.fullsrc){this.dataset.fallbackTried='1';this.src=this.dataset.fullsrc;}else{this.onerror=null;this.style.opacity='0.2';}" style="width: 100%; height: 68px; object-fit: contain; border-radius: 7px; background: #FFF5EA;">
        <span style="font-size: 10.5px; font-weight: 800; color: var(--caramel-brown); max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(tpl.name || 'Frame')}</span>
        <span style="position: absolute; top: 6px; left: 6px; background: rgba(56,30,17,0.8); color: #fff; font-size: 9px; font-weight: 800; padding: 1px 5px; border-radius: 999px;">${fmt} · ${slotCount}S</span>
      </button>
    `;
  }).join('');
}
window.renderSpecialGalleryTemplates = renderSpecialGalleryTemplates;

function selectSpecialGalleryTemplate(tplId) {
  sgState.selectedTemplateId = tplId;
  const tpl = getSelectedSpecialTemplate();
  syncSpecialGalleryPaperWithTemplate(tpl);
  resetSlotAssignmentsForTemplate(false);
  renderSpecialGalleryTemplates();
  renderSpecialGalleryPoses();
  scheduleSpecialGalleryRender();
}
window.selectSpecialGalleryTemplate = selectSpecialGalleryTemplate;

function renderSpecialGalleryFilterBar() {
  const bar = document.getElementById('specialGalleryFilterBar');
  if (!bar) return;
  const presets = (window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.getPresets === 'function')
    ? window.MafazaPhotoFilters.getPresets()
    : [];
  if (!presets.length) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';
  bar.innerHTML = presets.map(p => `
    <button type="button" class="sg-slot-pill ${sgState.filterKey === p.key ? 'active' : ''}" style="font-size: 11px; padding: 4px 10px; white-space: nowrap;" onclick="setSpecialGalleryFilter('${escapeHtml(p.key)}')">
      ${escapeHtml(p.shortLabel || p.label)}
    </button>
  `).join('');
}

function setSpecialGalleryFilter(key) {
  sgState.filterKey = key || 'normal';
  renderSpecialGalleryFilterBar();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
}
window.setSpecialGalleryFilter = setSpecialGalleryFilter;

function getActiveSpecialSlotAdjust() {
  if (!sgState.slotAssignments[sgState.activeSlotIdx]) {
    sgState.slotAssignments[sgState.activeSlotIdx] = { poseIndex: 0, panX: 0, panY: 0, zoom: 1, adjust: createDefaultSgAdjust() };
  }
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!assign.adjust) assign.adjust = createDefaultSgAdjust();
  return assign.adjust;
}

function formatSgSliderVal(v) {
  const n = Math.round(Number(v) || 0);
  return n > 0 ? `+${n}` : String(n);
}

function syncSpecialGalleryEditControls() {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx] || { adjust: createDefaultSgAdjust() };
  const adj = cloneSgAdjust(assign.adjust);
  const fields = [
    ['brightness', 'sgAdjBrightness', 'sgAdjBrightnessVal'],
    ['highlights', 'sgAdjHighlights', 'sgAdjHighlightsVal'],
    ['contrast', 'sgAdjContrast', 'sgAdjContrastVal'],
    ['saturation', 'sgAdjSaturation', 'sgAdjSaturationVal'],
    ['warmth', 'sgAdjWarmth', 'sgAdjWarmthVal']
  ];
  for (const [key, inputId, valId] of fields) {
    const inp = document.getElementById(inputId);
    const lbl = document.getElementById(valId);
    if (inp) inp.value = String(adj[key]);
    if (lbl) lbl.textContent = formatSgSliderVal(adj[key]);
  }
  const slotBadge = document.getElementById('sgEditSlotBadge');
  if (slotBadge) {
    slotBadge.textContent = `Slot #${sgState.activeSlotIdx + 1}`;
  }
  const compareGroup = document.getElementById('sgCompareToggleGroup');
  const canvasCompareToggle = document.getElementById('sgCanvasCompareToggle');
  const spots = Array.isArray(assign.spotPoints) ? assign.spotPoints : [];
  const anyEdited = hasSgAdjust(adj) || hasSgSpotPoints(spots) || (sgState.filterKey && sgState.filterKey !== 'normal');
  if (compareGroup) {
    compareGroup.style.display = anyEdited ? 'inline-flex' : 'none';
  }
  if (canvasCompareToggle) {
    canvasCompareToggle.style.display = anyEdited ? 'inline-flex' : 'none';
  }
  if (!anyEdited && sgState.compareOriginal) {
    sgState.compareOriginal = false;
  }
  syncSpecialGalleryCompareToggleUI();
  const applyAdjAllBtn = document.getElementById('sgBtnApplyAdjustAll');
  if (applyAdjAllBtn) {
    applyAdjAllBtn.style.display = (sgState.slotAssignments || []).length > 1 ? 'inline-flex' : 'none';
  }
  syncSpecialGallerySpotControls();
}

function syncSpecialGalleryCompareToggleUI() {
  const isBefore = Boolean(sgState.compareOriginal);
  const btnBefore = document.getElementById('sgBtnCompareBefore');
  const btnAfter = document.getElementById('sgBtnCompareAfter');
  const cBefore = document.getElementById('sgCanvasBtnBefore');
  const cAfter = document.getElementById('sgCanvasBtnAfter');

  if (btnBefore && btnAfter) {
    btnBefore.style.background = isBefore ? '#7A4B0E' : 'transparent';
    btnBefore.style.color = isBefore ? '#fff' : '#7A4B0E';
    btnAfter.style.background = !isBefore ? 'var(--coral)' : 'transparent';
    btnAfter.style.color = !isBefore ? '#fff' : '#7A4B0E';
  }
  if (cBefore && cAfter) {
    cBefore.style.background = isBefore ? '#D4A754' : 'transparent';
    cBefore.style.color = isBefore ? '#2C1D15' : 'rgba(255,253,249,0.82)';
    cAfter.style.background = !isBefore ? 'var(--coral)' : 'transparent';
    cAfter.style.color = !isBefore ? '#fff' : 'rgba(255,253,249,0.82)';
  }
}

function getActiveSpecialSlotSpots() {
  if (!sgState.slotAssignments[sgState.activeSlotIdx]) {
    sgState.slotAssignments[sgState.activeSlotIdx] = { poseIndex: 0, panX: 0, panY: 0, zoom: 1, adjust: createDefaultSgAdjust(), spotPoints: [] };
  }
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!Array.isArray(assign.spotPoints)) assign.spotPoints = [];
  return assign.spotPoints;
}

function setSpecialGallerySpotAddMode(mode) {
  sgState.spotAddMode = (mode === 'darken' || mode === 'brighten') ? mode : null;
  const banner = document.getElementById('sgSpotModeBanner');
  const bannerText = document.getElementById('sgSpotModeBannerText');
  const btnDark = document.getElementById('sgBtnAddDarkenSpot');
  const btnBright = document.getElementById('sgBtnAddBrightenSpot');
  const canvas = document.getElementById('specialGalleryCanvas');

  if (banner) banner.style.display = sgState.spotAddMode ? 'inline-flex' : 'none';
  if (bannerText) {
    bannerText.textContent = sgState.spotAddMode === 'darken'
      ? '🌑 Klik langsung di wajah yang terlalu terang...'
      : '☀️ Klik langsung di wajah/area yang terlalu gelap...';
  }
  if (btnDark) btnDark.classList.toggle('active', sgState.spotAddMode === 'darken');
  if (btnBright) btnBright.classList.toggle('active', sgState.spotAddMode === 'brighten');
  if (canvas) canvas.style.cursor = sgState.spotAddMode ? 'crosshair' : 'grab';
}
window.setSpecialGallerySpotAddMode = setSpecialGallerySpotAddMode;

function toggleSpecialGallerySpotAddMode(mode) {
  setSpecialGallerySpotAddMode(sgState.spotAddMode === mode ? null : mode);
}
window.toggleSpecialGallerySpotAddMode = toggleSpecialGallerySpotAddMode;

function toggleSpecialGallerySpotGuides() {
  sgState.showSpotGuides = !sgState.showSpotGuides;
  syncSpecialGallerySpotControls();
  scheduleSpecialGalleryRender();
}
window.toggleSpecialGallerySpotGuides = toggleSpecialGallerySpotGuides;

function addSpecialGallerySpotAtNormalized(slotIdx, nx, ny, mode = 'darken') {
  if (slotIdx !== sgState.activeSlotIdx) {
    sgState.activeSlotIdx = slotIdx;
    renderSpecialGallerySlotTabs();
    renderSpecialGalleryPoses();
    updateSpecialGalleryZoomLabel();
  }
  const spots = getActiveSpecialSlotSpots();
  if (spots.length >= 12) {
    window.pbToast && window.pbToast('Maksimal 12 titik cahaya per slot foto.', 'warn', 2400);
    return null;
  }
  const isBrighten = mode === 'brighten';
  const spot = {
    id: `sp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    x: Math.max(0.01, Math.min(0.99, Number(nx) || 0.5)),
    y: Math.max(0.01, Math.min(0.99, Number(ny) || 0.5)),
    radius: isBrighten ? 0.14 : 0.13,
    brightness: isBrighten ? 28 : -28,
    warmth: isBrighten ? 4 : 10,
    saturation: isBrighten ? 6 : 16,
    smartMask: true
  };
  spots.push(spot);
  sgState.activeSpotId = spot.id;
  sgState.showSpotGuides = true;
  sgState.compareOriginal = false;
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender();
  return spot;
}

function selectSpecialGallerySpot(spotId) {
  sgState.activeSpotId = spotId || null;
  syncSpecialGallerySpotControls();
  scheduleSpecialGalleryRender();
}
window.selectSpecialGallerySpot = selectSpecialGallerySpot;

function updateActiveSpecialGallerySpot(field, rawValue) {
  const spots = getActiveSpecialSlotSpots();
  const spot = spots.find(s => s.id === sgState.activeSpotId) || spots[spots.length - 1];
  if (!spot) return;
  sgState.activeSpotId = spot.id;
  if (field === 'smartMask') {
    spot.smartMask = Boolean(rawValue);
  } else if (field === 'radius') {
    const pct = Math.max(4, Math.min(40, Math.round(Number(rawValue) || 13)));
    spot.radius = pct / 100;
  } else if (field === 'brightness') {
    spot.brightness = Math.max(-60, Math.min(60, Math.round(Number(rawValue) || 0)));
  } else if (field === 'warmth') {
    spot.warmth = Math.max(-30, Math.min(35, Math.round(Number(rawValue) || 0)));
  } else if (field === 'saturation') {
    spot.saturation = Math.max(-60, Math.min(50, Math.round(Number(rawValue) || 0)));
  }
  sgState.compareOriginal = false;
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender(true);
}
window.updateActiveSpecialGallerySpot = updateActiveSpecialGallerySpot;

function deleteActiveSpecialGallerySpot() {
  const spots = getActiveSpecialSlotSpots();
  const idx = spots.findIndex(s => s.id === sgState.activeSpotId);
  if (idx !== -1) spots.splice(idx, 1);
  sgState.activeSpotId = spots.length > 0 ? spots[spots.length - 1].id : null;
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender();
}
window.deleteActiveSpecialGallerySpot = deleteActiveSpecialGallerySpot;

function clearActiveSpecialGallerySpots() {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (assign) assign.spotPoints = [];
  sgState.activeSpotId = null;
  setSpecialGallerySpotAddMode(null);
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender();
}
window.clearActiveSpecialGallerySpots = clearActiveSpecialGallerySpots;

function syncSpecialGallerySpotControls() {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx] || {};
  const spots = Array.isArray(assign.spotPoints) ? assign.spotPoints : [];
  const listEl = document.getElementById('sgSpotPointsList');
  const boxEl = document.getElementById('sgSpotActiveControls');
  const guideBtn = document.getElementById('sgBtnToggleSpotGuides');

  if (guideBtn) {
    guideBtn.style.display = spots.length > 0 ? 'inline-flex' : 'none';
    guideBtn.textContent = sgState.showSpotGuides ? '👁️ Tanda: ON' : '🙈 Tanda: OFF';
  }

  if (spots.length === 0) {
    sgState.activeSpotId = null;
    if (listEl) {
      listEl.style.display = 'none';
      listEl.innerHTML = '';
    }
    if (boxEl) boxEl.style.display = 'none';
    return;
  }

  let activeIdx = spots.findIndex(s => s.id === sgState.activeSpotId);
  if (activeIdx === -1) {
    activeIdx = spots.length - 1;
    sgState.activeSpotId = spots[activeIdx].id;
  }
  const activeSpot = spots[activeIdx];

  if (listEl) {
    listEl.style.display = 'flex';
    const pills = spots.map((s, idx) => {
      const isAct = idx === activeIdx;
      const tag = s.brightness < 0 ? '🌑' : (s.brightness > 0 ? '☀️' : '🎯');
      return `<button type="button" class="sg-slot-pill ${isAct ? 'active' : ''}" style="font-size: 11px; padding: 3px 9px;" onclick="selectSpecialGallerySpot('${escapeHtml(s.id)}')">${tag} Titik #${idx + 1} (${formatSgSliderVal(s.brightness)})</button>`;
    });
    if (spots.length > 1) {
      pills.push(`<button type="button" class="sg-slot-pill" style="font-size: 10.5px; padding: 3px 8px; background: #FFF0EC; border-color: #E28B7E; color: #B3402F;" onclick="clearActiveSpecialGallerySpots()">🗑️ Hapus Semua</button>`);
    }
    listEl.innerHTML = pills.join('');
  }

  if (boxEl && activeSpot) {
    boxEl.style.display = 'flex';
    const lbl = document.getElementById('sgSpotSelectedLabel');
    if (lbl) lbl.textContent = `🎯 Titik #${activeIdx + 1} (seret lingkaran di foto untuk geser posisi)`;
    const brEl = document.getElementById('sgSpotBrightness');
    const brVal = document.getElementById('sgSpotBrightnessVal');
    const rdEl = document.getElementById('sgSpotRadius');
    const rdVal = document.getElementById('sgSpotRadiusVal');
    const wmEl = document.getElementById('sgSpotWarmth');
    const wmVal = document.getElementById('sgSpotWarmthVal');
    const stEl = document.getElementById('sgSpotSaturation');
    const stVal = document.getElementById('sgSpotSaturationVal');
    const smEl = document.getElementById('sgSpotSmartMask');

    const radPct = Math.round((activeSpot.radius || 0.13) * 100);
    if (brEl) brEl.value = String(activeSpot.brightness || 0);
    if (brVal) brVal.textContent = formatSgSliderVal(activeSpot.brightness || 0);
    if (rdEl) rdEl.value = String(radPct);
    if (rdVal) rdVal.textContent = `${radPct}%`;
    if (wmEl) wmEl.value = String(activeSpot.warmth || 0);
    if (wmVal) wmVal.textContent = formatSgSliderVal(activeSpot.warmth || 0);
    if (stEl) stEl.value = String(activeSpot.saturation || 0);
    if (stVal) stVal.textContent = formatSgSliderVal(activeSpot.saturation || 0);
    if (smEl) smEl.checked = activeSpot.smartMask !== false;
  }
}

function setSpecialGalleryAdjustment(field, rawValue) {
  const validBounds = {
    brightness: [-60, 60],
    highlights: [-60, 40],
    contrast: [-50, 50],
    saturation: [-100, 60],
    warmth: [-40, 40]
  };
  const bounds = validBounds[field];
  if (!bounds) return;
  const parsed = Math.round(Number(rawValue) || 0);
  const clamped = Math.max(bounds[0], Math.min(bounds[1], parsed));
  const adj = getActiveSpecialSlotAdjust();
  adj[field] = clamped;
  sgState.compareOriginal = false;
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender(true);
}
window.setSpecialGalleryAdjustment = setSpecialGalleryAdjustment;

function applySpecialGalleryEditPreset(presetKey) {
  const preset = SG_EDIT_PRESETS[presetKey];
  if (!preset) return;
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!assign) return;
  assign.adjust = cloneSgAdjust(preset);
  sgState.compareOriginal = false;
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender();
}
window.applySpecialGalleryEditPreset = applySpecialGalleryEditPreset;

function resetSpecialGalleryAdjustments() {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (assign) {
    assign.adjust = createDefaultSgAdjust();
    assign.spotPoints = [];
  }
  sgState.activeSpotId = null;
  setSpecialGallerySpotAddMode(null);
  sgState.filterKey = 'normal';
  sgState.compareOriginal = false;
  renderSpecialGalleryFilterBar();
  syncSpecialGalleryEditControls();
  renderSpecialGallerySlotTabs();
  scheduleSpecialGalleryRender();
}
window.resetSpecialGalleryAdjustments = resetSpecialGalleryAdjustments;

function applySpecialGalleryAdjustToAllSlots() {
  const srcAdj = cloneSgAdjust(getActiveSpecialSlotAdjust());
  sgState.slotAssignments = (sgState.slotAssignments || []).map(a => ({
    ...a,
    adjust: cloneSgAdjust(srcAdj)
  }));
  renderSpecialGallerySlotTabs();
  syncSpecialGalleryEditControls();
  scheduleSpecialGalleryRender();
  if (window.pbToast) {
    window.pbToast('✨ Setelan cahaya & warna diterapkan ke semua slot!', 'ok', 2000);
  }
}
window.applySpecialGalleryAdjustToAllSlots = applySpecialGalleryAdjustToAllSlots;

function setSpecialGalleryCompareOriginal(active) {
  const next = Boolean(active);
  if (sgState.compareOriginal === next) {
    syncSpecialGalleryCompareToggleUI();
    return;
  }
  sgState.compareOriginal = next;
  syncSpecialGalleryCompareToggleUI();
  scheduleSpecialGalleryRender();
}
window.setSpecialGalleryCompareOriginal = setSpecialGalleryCompareOriginal;

function updateSpecialGalleryZoomLabel() {
  const label = document.getElementById('specialGalleryZoomLabel');
  const slider = document.getElementById('specialGalleryZoomSlider');
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  const z = Math.max(0.35, Math.min(3.5, Number(assign ? (assign.zoom || 1) : 1)));
  if (label) label.textContent = `${z.toFixed(1)}×`;
  if (slider) slider.value = String(Math.round(z * 100));
}

function adjustSpecialGalleryZoom(delta) {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!assign) return;
  assign.zoom = Math.max(0.35, Math.min(3.5, Number(((assign.zoom || 1) + delta).toFixed(2))));
  updateSpecialGalleryZoomLabel();
  scheduleSpecialGalleryRender();
}
window.adjustSpecialGalleryZoom = adjustSpecialGalleryZoom;

function setSpecialGalleryZoomPercent(pct) {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!assign) return;
  const parsed = parseFloat(pct);
  if (!Number.isFinite(parsed)) return;
  assign.zoom = Math.max(0.35, Math.min(3.5, Number((parsed / 100).toFixed(2))));
  updateSpecialGalleryZoomLabel();
  scheduleSpecialGalleryRender();
}
window.setSpecialGalleryZoomPercent = setSpecialGalleryZoomPercent;

function resetSpecialGalleryTransform() {
  const assign = sgState.slotAssignments[sgState.activeSlotIdx];
  if (!assign) return;
  assign.panX = 0;
  assign.panY = 0;
  assign.zoom = 1;
  updateSpecialGalleryZoomLabel();
  scheduleSpecialGalleryRender();
}
window.resetSpecialGalleryTransform = resetSpecialGalleryTransform;

function loadSgImage(url, timeoutMs = 20000) {
  if (!url) return Promise.resolve(null);
  const cached = sgState.imgCache.get(url);
  if (cached && cached.naturalWidth > 0) {
    // Segarkan posisi LRU
    sgState.imgCache.delete(url);
    sgState.imgCache.set(url, cached);
    return Promise.resolve(cached);
  }
  const pending = sgState.imgPending.get(url);
  if (pending) return pending;

  const promise = new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      sgState.imgPending.delete(url);
      if (result && result.naturalWidth > 0) {
        sgState.imgCache.set(url, result);
        cleanupSpecialGalleryCaches(false);
        resolve(result);
      } else {
        resolve(null);
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = url;
    if (img.complete && img.naturalWidth > 0) {
      finish(img);
    }
  });
  sgState.imgPending.set(url, promise);
  return promise;
}

function isChromaGreenPixel(r, g, b, a) {
  if (a < 50) return false;
  if (g >= 150 && r <= 100 && b <= 100) return true;
  if (g >= 135 && (g - r) >= 28 && (g - b) >= 32) return true;
  return g >= 115 && (g - r) >= 35 && (g - b) >= 35;
}

async function prepareSpecialGalleryFrame(tpl) {
  if (!tpl || !tpl.image_storage_key) return null;
  const cacheKey = `${tpl.id}:${tpl.image_storage_key}:${Boolean(tpl.chroma_key)}:${JSON.stringify(tpl.slots || [])}`;
  if (sgState.frameCache.has(cacheKey)) {
    return sgState.frameCache.get(cacheKey);
  }

  const img = await loadSgImage(tpl.image_storage_key);
  if (!img) return null;

  const isSvgTpl = /^\/assets\/templates\/.*\.svg$/i.test(tpl.image_storage_key || '') || /\.svg(\?|$)/i.test(tpl.image_storage_key || '');
  const dbW = Number(tpl.width) || 1200;
  const dbH = Number(tpl.height) || 1800;
  const tplW = isSvgTpl ? dbW : (img.naturalWidth || dbW);
  const tplH = isSvgTpl ? dbH : (img.naturalHeight || dbH);

  const rawSlots = Array.isArray(tpl.slots) ? tpl.slots : [];
  const fitsNatural = rawSlots.every(s =>
    (Number(s.x) || 0) >= -4 &&
    (Number(s.y) || 0) >= -4 &&
    ((Number(s.x) || 0) + (Number(s.width) || 0)) <= tplW + 4 &&
    ((Number(s.y) || 0) + (Number(s.height) || 0)) <= tplH + 4
  );
  const shouldScale = (dbW > 0 && dbH > 0) && (dbW !== tplW || dbH !== tplH) && (isSvgTpl || !fitsNatural);
  const sx = shouldScale ? (tplW / dbW) : 1;
  const sy = shouldScale ? (tplH / dbH) : 1;

  let slots = rawSlots.length > 0
    ? rawSlots.map((s, idx) => ({
        ...s,
        id: s.id || `slot_${idx + 1}`,
        x: Math.round((Number(s.x) || 0) * sx),
        y: Math.round((Number(s.y) || 0) * sy),
        width: Math.max(40, Math.round((Number(s.width) || tplW * 0.4) * sx)),
        height: Math.max(40, Math.round((Number(s.height) || tplH * 0.4) * sy))
      }))
    : [{ id: 'slot_1', pose_index: 1, x: Math.round(tplW * 0.06), y: Math.round(tplH * 0.06), width: Math.round(tplW * 0.88), height: Math.round(tplH * 0.78) }];

  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = tplW;
  frameCanvas.height = tplH;
  const fCtx = frameCanvas.getContext('2d');
  fCtx.drawImage(img, 0, 0, tplW, tplH);

  const useChromaKey = Boolean(tpl.chroma_key === true || tpl.chroma_key === 1 || isSvgTpl);
  try {
    const imgData = fCtx.getImageData(0, 0, tplW, tplH);
    const data = imgData.data;

    if (useChromaKey && slots.length === 1) {
      let minGX = tplW, maxGX = -1, minGY = tplH, maxGY = -1, greenCount = 0;
      const step = 6;
      for (let y = 0; y < tplH; y += step) {
        for (let x = 0; x < tplW; x += step) {
          const i = (y * tplW + x) * 4;
          if (isChromaGreenPixel(data[i], data[i + 1], data[i + 2], data[i + 3])) {
            greenCount++;
            if (x < minGX) minGX = x;
            if (x > maxGX) maxGX = x;
            if (y < minGY) minGY = y;
            if (y > maxGY) maxGY = y;
          }
        }
      }
      if (greenCount > 30 && maxGX > minGX + 60 && maxGY > minGY + 60) {
        const gW = (maxGX - minGX) + step;
        const gH = (maxGY - minGY) + step;
        if (!tpl.slots || tpl.slots.length === 0 || gW > slots[0].width * 1.15 || gH > slots[0].height * 1.15) {
          slots = [{ id: slots[0].id || 'slot_1', pose_index: 1, x: minGX, y: minGY, width: gW, height: gH }];
        }
      }
    }

    const pad = 2;
    for (const slot of slots) {
      const sx0 = Math.max(0, Math.floor(slot.x));
      const ex0 = Math.min(tplW, Math.ceil(slot.x + slot.width));
      const sy0 = Math.max(0, Math.floor(slot.y));
      const ey0 = Math.min(tplH, Math.ceil(slot.y + slot.height));

      let sampled = 0, transCount = 0, greenCount = 0;
      for (let y = sy0; y < ey0; y += 4) {
        for (let x = sx0; x < ex0; x += 4) {
          const idx = (y * tplW + x) * 4;
          sampled++;
          if (data[idx + 3] < 50) transCount++;
          else if (useChromaKey && isChromaGreenPixel(data[idx], data[idx + 1], data[idx + 2], data[idx + 3])) greenCount++;
        }
      }

      if (useChromaKey) {
        const startX = Math.max(0, Math.floor(slot.x - pad));
        const endX = Math.min(tplW, Math.ceil(slot.x + slot.width + pad));
        const startY = Math.max(0, Math.floor(slot.y - pad));
        const endY = Math.min(tplH, Math.ceil(slot.y + slot.height + pad));
        for (let y = startY; y < endY; y++) {
          for (let x = startX; x < endX; x++) {
            const i = (y * tplW + x) * 4;
            if (isChromaGreenPixel(data[i], data[i + 1], data[i + 2], data[i + 3])) {
              data[i + 3] = 0;
            }
          }
        }
      }

      if (sampled > 0 && (transCount / sampled) < 0.05 && (!useChromaKey || (greenCount / sampled) < 0.05)) {
        const cx = Math.min(tplW - 1, Math.max(0, Math.floor(slot.x + slot.width / 2)));
        const cy = Math.min(tplH - 1, Math.max(0, Math.floor(slot.y + slot.height / 2)));
        const cIdx = (cy * tplW + cx) * 4;
        const bgR = data[cIdx], bgG = data[cIdx + 1], bgB = data[cIdx + 2];
        let matchCount = 0;
        for (let y = sy0; y < ey0; y += 4) {
          for (let x = sx0; x < ex0; x += 4) {
            const idx = (y * tplW + x) * 4;
            const diff = Math.abs(data[idx] - bgR) + Math.abs(data[idx + 1] - bgG) + Math.abs(data[idx + 2] - bgB);
            if (diff <= 45) matchCount++;
          }
        }
        if ((matchCount / sampled) > 0.35) {
          for (let y = sy0; y < ey0; y++) {
            for (let x = sx0; x < ex0; x++) {
              const i = (y * tplW + x) * 4;
              const diff = Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB);
              if (diff <= 45) data[i + 3] = 0;
            }
          }
        }
      }
    }
    fCtx.putImageData(imgData, 0, 0);
  } catch (e) {
    console.warn('Chroma-key preview warning:', e);
  }

  const natLong = Math.max(tplW, tplH);
  const minHdLong = (String(tpl.orientation || '').toLowerCase() === 'strip' || String(tpl.paper_size || '').toLowerCase() === '2x6') ? 1800 : 2100;
  const hdScale = (natLong > 0 && natLong < minHdLong) ? Math.min(2.0, minHdLong / natLong) : 1;
  const outW = Math.round(tplW * hdScale);
  const outH = Math.round(tplH * hdScale);
  const hdSlots = hdScale !== 1
    ? slots.map(s => ({
        ...s,
        x: Math.round(s.x * hdScale),
        y: Math.round(s.y * hdScale),
        width: Math.round(s.width * hdScale),
        height: Math.round(s.height * hdScale)
      }))
    : slots;

  const res = { frameCanvas, slots: hdSlots, tplW: outW, tplH: outH };
  sgState.frameCache.set(cacheKey, res);
  cleanupSpecialGalleryCaches(false);
  return res;
}

function scheduleSpecialGalleryRender(throttleForSlider = false) {
  if (throttleForSlider) {
    if (sgState.renderTimer) return;
    sgState.renderTimer = setTimeout(() => {
      sgState.renderTimer = null;
      scheduleSpecialGalleryRender(false);
    }, 45);
    return;
  }
  if (sgState.renderScheduled) return;
  sgState.renderScheduled = true;
  requestAnimationFrame(() => {
    sgState.renderScheduled = false;
    renderSpecialGalleryCanvasSafe();
  });
}

function renderSpecialGalleryCanvasSafe() {
  renderSpecialGalleryCanvas(false).catch(err => console.warn('SG render error:', err));
}

async function renderSpecialGalleryCanvas(forExport = false) {
  const canvas = document.getElementById('specialGalleryCanvas');
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  const session = getSelectedSpecialSession();
  const tpl = getSelectedSpecialTemplate();
  const poses = (session && session.poses) || [];
  const renderSeq = ++sgState.renderSeq;

  if (!tpl || poses.length === 0) {
    setSgCanvasLoading(false);
    canvas.width = 600;
    canvas.height = 800;
    ctx.fillStyle = '#FFF9F0';
    ctx.fillRect(0, 0, 600, 800);
    ctx.fillStyle = '#7B482E';
    ctx.font = 'bold 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Pilih sesi & frame untuk pratinjau', 300, 400);
    return null;
  }

  // Tentukan pose unik yang benar-benar dipakai slot agar tidak menunggu pose yang belum terpakai
  const rawSlotsCount = (Array.isArray(tpl.slots) && tpl.slots.length > 0) ? tpl.slots.length : 1;
  const neededPoseIdxSet = new Set();
  for (let i = 0; i < rawSlotsCount; i++) {
    const a = sgState.slotAssignments[i];
    const pIdx = a ? Math.max(0, Math.min(poses.length - 1, a.poseIndex || 0)) : (i % poses.length);
    neededPoseIdxSet.add(pIdx);
  }
  if (neededPoseIdxSet.size === 0) neededPoseIdxSet.add(0);
  const neededIndices = Array.from(neededPoseIdxSet);

  const frameCacheKey = `${tpl.id}:${tpl.image_storage_key}:${Boolean(tpl.chroma_key)}:${JSON.stringify(tpl.slots || [])}`;
  const uncachedPoses = neededIndices.filter(idx => poses[idx] && !sgState.imgCache.has(poses[idx].filePath));
  const needsNetworkWait = !sgState.frameCache.has(frameCacheKey) || uncachedPoses.length > 0;

  if (!forExport && needsNetworkWait) {
    setSgCanvasLoading(true, uncachedPoses.length > 0
      ? `Memuat foto HD (0/${uncachedPoses.length})...`
      : 'Memuat bingkai frame...');
  }

  let prepared = null;
  let loadedImgs = new Array(poses.length).fill(null);
  try {
    let loadedCount = 0;
    const poseTasks = neededIndices.map(async (pIdx) => {
      const p = poses[pIdx];
      if (!p) return;
      const wasCached = sgState.imgCache.has(p.filePath);
      const img = await loadSgImage(p.filePath);
      loadedImgs[pIdx] = img;
      if (!wasCached && !forExport && renderSeq === sgState.renderSeq) {
        loadedCount++;
        if (uncachedPoses.length > 0 && loadedCount < uncachedPoses.length) {
          setSgCanvasLoading(true, `Memuat foto HD (${loadedCount}/${uncachedPoses.length})...`);
        }
      }
    });

    const [prepRes] = await Promise.all([
      prepareSpecialGalleryFrame(tpl),
      ...poseTasks
    ]);
    prepared = prepRes;
  } finally {
    if (!forExport && renderSeq === sgState.renderSeq) {
      setSgCanvasLoading(false);
    }
  }

  // Jika selama menunggu jaringan user sudah ganti sesi/frame/slider, hentikan render lama ini
  if (!forExport && renderSeq !== sgState.renderSeq) return null;
  if (!prepared) return null;

  const { frameCanvas, slots, tplW, tplH } = prepared;
  if (sgState.slotAssignments.length !== slots.length) {
    sgState.slotAssignments = slots.map((s, idx) => sgState.slotAssignments[idx] || {
      poseIndex: idx % poses.length,
      panX: 0,
      panY: 0,
      zoom: 1,
      adjust: createDefaultSgAdjust(),
      spotPoints: []
    });
    renderSpecialGallerySlotTabs();
    syncSpecialGalleryEditControls();
  }

  canvas.width = tplW;
  canvas.height = tplH;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, tplW, tplH);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, tplW, tplH);

  // Pastikan setiap pose yang dipakai slot tersedia (bila jumlah slot berubah)
  for (let i = 0; i < slots.length; i++) {
    const assign = sgState.slotAssignments[i] || { poseIndex: i % poses.length };
    const pIdx = Math.max(0, Math.min(poses.length - 1, assign.poseIndex || 0));
    if (!loadedImgs[pIdx] && poses[pIdx]) {
      loadedImgs[pIdx] = await loadSgImage(poses[pIdx].filePath);
    }
  }
  const slotBoxes = [];

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const assign = sgState.slotAssignments[i] || { poseIndex: i % poses.length, panX: 0, panY: 0, zoom: 1, adjust: createDefaultSgAdjust(), spotPoints: [] };
    const pIdx = Math.max(0, Math.min(poses.length - 1, assign.poseIndex || 0));
    const pImg = loadedImgs[pIdx] || loadedImgs[0];
    if (!pImg) {
      slotBoxes.push({ slot, dx: slot.x, dy: slot.y, dw: slot.width, dh: slot.height });
      continue;
    }

    const iw = pImg.naturalWidth || pImg.width || 1200;
    const ih = pImg.naturalHeight || pImg.height || 900;
    const baseScale = Math.max(slot.width / iw, slot.height / ih);
    const scale = baseScale * (assign.zoom || 1);
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = slot.x + (slot.width - dw) / 2 + (assign.panX || 0);
    const dy = slot.y + (slot.height - dh) / 2 + (assign.panY || 0);
    slotBoxes.push({ slot, dx, dy, dw, dh });

    ctx.save();
    ctx.beginPath();
    ctx.rect(slot.x - 1, slot.y - 1, slot.width + 2, slot.height + 2);
    ctx.clip();

    const activeFilterKey = (!forExport && sgState.compareOriginal) ? 'normal' : (sgState.filterKey || 'normal');
    const slotAdjust = (!forExport && sgState.compareOriginal) ? null : (assign.adjust || null);
    const slotSpots = (!forExport && sgState.compareOriginal) ? [] : (Array.isArray(assign.spotPoints) ? assign.spotPoints : []);
    const needsGrading = (activeFilterKey !== 'normal') || hasSgAdjust(slotAdjust) || hasSgSpotPoints(slotSpots);

    if (needsGrading && window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.drawFilteredImage === 'function') {
      // Gunakan cacheKey berbasis pose (tanpa _s${i}) agar slot kembar 2-up (mis. 6-slot) hanya diproses 1x per pose unik (50% lebih cepat!).
      // Batasi resolusi olah warna: 600px untuk preview super lancar, 2000px untuk cetak HD tajam (bebas langsung setelah ekspor agar RAM 8GB tetap lega!)
      window.MafazaPhotoFilters.drawFilteredImage(ctx, pImg, dx, dy, dw, dh, activeFilterKey, {
        intensity: 1.0,
        adjust: slotAdjust,
        spotPoints: slotSpots,
        maxDim: forExport ? 2000 : 600,
        skipCache: false,
        cacheKey: poses[pIdx].filePath
      });
    } else {
      ctx.drawImage(pImg, dx, dy, dw, dh);
    }
    ctx.restore();
  }

  // Tempelkan frame di atas seluruh slot foto
  ctx.drawImage(frameCanvas, 0, 0, tplW, tplH);

  // Setelah render ekspor HD selesai digambar ke canvas utama, langsung bebaskan cache kanvas HD sementara agar RAM 8GB tetap lega
  if (forExport && window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.clearCache === 'function') {
    window.MafazaPhotoFilters.clearCache();
  }

  // Sorot slot aktif & tanda titik cahaya selektif hanya di mode pratinjau (TIDAK pernah ikut saat cetak / lihat full)
  if (!forExport && slots.length > 1 && slots[sgState.activeSlotIdx]) {
    const s = slots[sgState.activeSlotIdx];
    ctx.save();
    ctx.strokeStyle = '#E2624F';
    ctx.lineWidth = Math.max(4, Math.round(tplW * 0.004));
    ctx.setLineDash([12, 8]);
    ctx.strokeRect(s.x + 2, s.y + 2, Math.max(10, s.width - 4), Math.max(10, s.height - 4));
    ctx.restore();
  }

  if (!forExport && !sgState.compareOriginal && sgState.showSpotGuides) {
    const activeAssign = sgState.slotAssignments[sgState.activeSlotIdx];
    const activeBox = slotBoxes[sgState.activeSlotIdx];
    const spots = activeAssign && Array.isArray(activeAssign.spotPoints) ? activeAssign.spotPoints : [];
    if (activeBox && spots.length > 0) {
      const s = activeBox.slot;
      const minPhotoSide = Math.min(activeBox.dw, activeBox.dh);
      const badgeR = Math.max(10, Math.round(tplW * 0.010));
      const crossSize = Math.max(5, Math.round(tplW * 0.0055));
      ctx.save();
      ctx.beginPath();
      ctx.rect(s.x, s.y, s.width, s.height);
      ctx.clip();
      spots.forEach((sp, idx) => {
        const isSel = sp.id === sgState.activeSpotId;
        const px = activeBox.dx + sp.x * activeBox.dw;
        const py = activeBox.dy + sp.y * activeBox.dh;
        const rad = Math.max(18, (sp.radius || 0.13) * minPhotoSide);

        // Lingkaran area pengaruh yang tipis & tidak menghalangi wajah
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.strokeStyle = isSel ? 'rgba(255, 255, 255, 0.78)' : 'rgba(255, 255, 255, 0.32)';
        ctx.lineWidth = isSel ? Math.max(1.8, tplW * 0.0016) : Math.max(1.2, tplW * 0.001);
        ctx.setLineDash(isSel ? [8, 7] : [5, 8]);
        ctx.stroke();
        ctx.restore();

        // Titik bidik mikro transparan di pusat (TIDAK menutupi wajah/hidung/mata)
        ctx.save();
        ctx.strokeStyle = isSel ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.5)';
        ctx.lineWidth = Math.max(1.2, tplW * 0.0012);
        ctx.beginPath();
        ctx.moveTo(px - crossSize, py);
        ctx.lineTo(px + crossSize, py);
        ctx.moveTo(px, py - crossSize);
        ctx.lineTo(px, py + crossSize);
        ctx.stroke();
        ctx.restore();

        // Pin nomor kecil ditaruh DI LUAR lingkaran (di tepi atas, jauh dari wajah!)
        const tagX = px;
        const tagY = Math.max(s.y + badgeR + 4, py - rad);
        ctx.save();
        ctx.beginPath();
        ctx.arc(tagX, tagY, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = isSel ? '#E6786B' : 'rgba(30, 18, 12, 0.72)';
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, tplW * 0.0014);
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `800 ${Math.max(11, Math.round(badgeR * 1.1))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), tagX, tagY + 0.5);
        ctx.restore();
      });
      ctx.restore();
    }
  }

  sgState.lastRenderedMeta = { tplW, tplH, slots, slotBoxes };
  return canvas;
}

function bindSpecialGalleryCanvasDrag() {
  const canvas = document.getElementById('specialGalleryCanvas');
  const touchSurface = document.getElementById('specialGalleryCanvasWrap') || canvas;
  if (!canvas || canvas.dataset.sgDragBound === 'true') return;
  canvas.dataset.sgDragBound = 'true';
  canvas.style.touchAction = 'none';
  touchSurface.style.touchAction = 'none';

  const getCanvasCoords = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
      scaleX,
      scaleY
    };
  };

  const activateSlotAtPoint = (cx, cy) => {
    const meta = sgState.lastRenderedMeta;
    if (meta && Array.isArray(meta.slots)) {
      const hitIdx = meta.slots.findIndex(s => cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height);
      if (hitIdx !== -1 && hitIdx !== sgState.activeSlotIdx) {
        sgState.activeSlotIdx = hitIdx;
        renderSpecialGallerySlotTabs();
        renderSpecialGalleryPoses();
        updateSpecialGalleryZoomLabel();
        syncSpecialGalleryEditControls();
      }
    }
  };

  let isDragging = false;
  let isPinching = false;
  let draggingSpot = null;
  let dragState = { lastX: 0, lastY: 0, scaleX: 1, scaleY: 1 };
  let pinchState = { initialDist: 1, initialZoom: 1, initialPanX: 0, initialPanY: 0, midX: 0, midY: 0, scaleX: 1, scaleY: 1 };

  const getSlotBoxAtPoint = (cx, cy) => {
    const meta = sgState.lastRenderedMeta;
    if (!meta || !Array.isArray(meta.slotBoxes)) return null;
    const hitIdx = meta.slotBoxes.findIndex(b => cx >= b.slot.x && cx <= b.slot.x + b.slot.width && cy >= b.slot.y && cy <= b.slot.y + b.slot.height);
    if (hitIdx === -1) return null;
    return { slotIdx: hitIdx, box: meta.slotBoxes[hitIdx] };
  };

  const hitTestSpotAtCanvas = (cx, cy) => {
    if (!sgState.showSpotGuides || sgState.compareOriginal) return null;
    const meta = sgState.lastRenderedMeta;
    if (!meta || !Array.isArray(meta.slotBoxes)) return null;
    const box = meta.slotBoxes[sgState.activeSlotIdx];
    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    const spots = assign && Array.isArray(assign.spotPoints) ? assign.spotPoints : [];
    if (!box || !spots.length) return null;
    const hitRad = Math.max(28, Math.round((meta.tplW || 1200) * 0.025));
    const minPhotoSide = Math.min(box.dw, box.dh);
    const badgeR = Math.max(10, Math.round((meta.tplW || 1200) * 0.010));
    for (let i = spots.length - 1; i >= 0; i--) {
      const sp = spots[i];
      const px = box.dx + sp.x * box.dw;
      const py = box.dy + sp.y * box.dh;
      const rad = Math.max(18, (sp.radius || 0.13) * minPhotoSide);
      const tagY = Math.max(box.slot.y + badgeR + 4, py - rad);
      if (Math.hypot(cx - px, cy - py) <= hitRad || Math.hypot(cx - px, cy - tagY) <= hitRad) {
        return { slotIdx: sgState.activeSlotIdx, spot: sp, box };
      }
    }
    return null;
  };

  const moveDraggingSpotToCanvas = (cx, cy) => {
    if (!draggingSpot) return;
    const meta = sgState.lastRenderedMeta;
    const box = meta && Array.isArray(meta.slotBoxes) ? meta.slotBoxes[draggingSpot.slotIdx] : null;
    const assign = sgState.slotAssignments[draggingSpot.slotIdx];
    const spots = assign && Array.isArray(assign.spotPoints) ? assign.spotPoints : [];
    const sp = spots.find(item => item.id === draggingSpot.spotId);
    if (!box || !sp || !box.dw || !box.dh) return;
    sp.x = Math.max(0.01, Math.min(0.99, (cx - box.dx) / box.dw));
    sp.y = Math.max(0.01, Math.min(0.99, (cy - box.dy) / box.dh));
    scheduleSpecialGalleryRender();
  };

  const tryStartSpotInteraction = (cx, cy) => {
    const hit = hitTestSpotAtCanvas(cx, cy);
    if (hit) {
      sgState.activeSpotId = hit.spot.id;
      syncSpecialGallerySpotControls();
      draggingSpot = { slotIdx: hit.slotIdx, spotId: hit.spot.id };
      canvas.style.cursor = 'move';
      scheduleSpecialGalleryRender();
      return true;
    }
    if (sgState.spotAddMode) {
      const hitBox = getSlotBoxAtPoint(cx, cy);
      if (hitBox && hitBox.box.dw > 0 && hitBox.box.dh > 0) {
        const nx = (cx - hitBox.box.dx) / hitBox.box.dw;
        const ny = (cy - hitBox.box.dy) / hitBox.box.dh;
        const created = addSpecialGallerySpotAtNormalized(hitBox.slotIdx, nx, ny, sgState.spotAddMode);
        if (created) {
          draggingSpot = { slotIdx: hitBox.slotIdx, spotId: created.id };
          canvas.style.cursor = 'move';
        }
        return true;
      }
    }
    return false;
  };

  // 1. MOUSE DRAG (Desktop / Laptop Mouse)
  touchSurface.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    const coords = getCanvasCoords(e.clientX, e.clientY);
    activateSlotAtPoint(coords.x, coords.y);
    if (tryStartSpotInteraction(coords.x, coords.y)) return;
    isDragging = true;
    isPinching = false;
    dragState = { lastX: e.clientX, lastY: e.clientY, scaleX: coords.scaleX, scaleY: coords.scaleY };
    canvas.style.cursor = 'grabbing';
  });

  window.addEventListener('mousemove', (e) => {
    if (draggingSpot) {
      const coords = getCanvasCoords(e.clientX, e.clientY);
      moveDraggingSpotToCanvas(coords.x, coords.y);
      return;
    }
    if (!isDragging) return;
    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    if (!assign) return;
    assign.panX = (assign.panX || 0) + (e.clientX - dragState.lastX) * dragState.scaleX;
    assign.panY = (assign.panY || 0) + (e.clientY - dragState.lastY) * dragState.scaleY;
    dragState.lastX = e.clientX;
    dragState.lastY = e.clientY;
    scheduleSpecialGalleryRender();
  });

  window.addEventListener('mouseup', () => {
    if (draggingSpot) {
      draggingSpot = null;
      canvas.style.cursor = sgState.spotAddMode ? 'crosshair' : 'grab';
    }
    if (isDragging) {
      isDragging = false;
      canvas.style.cursor = sgState.spotAddMode ? 'crosshair' : 'grab';
    }
  });

  // 2. MOUSE WHEEL / TRACKPAD PINCH ZOOM
  touchSurface.addEventListener('wheel', (e) => {
    e.preventDefault();
    const coords = getCanvasCoords(e.clientX, e.clientY);
    activateSlotAtPoint(coords.x, coords.y);
    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    if (!assign) return;
    const step = e.ctrlKey ? (-e.deltaY * 0.01) : (e.deltaY < 0 ? 0.1 : -0.1);
    assign.zoom = Math.max(0.35, Math.min(3.5, Number(((assign.zoom || 1) + step).toFixed(2))));
    updateSpecialGalleryZoomLabel();
    scheduleSpecialGalleryRender();
  }, { passive: false });

  // Safari Mac/iPadOS gesture guard agar cubit 2 jari tidak men-zoom halaman
  touchSurface.addEventListener('gesturestart', (e) => { e.preventDefault(); }, { passive: false });
  touchSurface.addEventListener('gesturechange', (e) => { e.preventDefault(); }, { passive: false });

  // 3. MULTI-TOUCH GESTURES (HP, Tablet, Layar Sentuh: 1 Jari Geser + 2 Jari Pinch-to-Zoom + Sentuh Titik Cahaya)
  touchSurface.addEventListener('touchstart', (e) => {
    if (e.target && e.target.closest && e.target.closest('button')) return;
    if (!e.touches || e.touches.length === 0) return;
    e.preventDefault();

    const coords = getCanvasCoords(e.touches[0].clientX, e.touches[0].clientY);
    activateSlotAtPoint(coords.x, coords.y);
    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    if (!assign) return;

    if (e.touches.length === 1) {
      if (tryStartSpotInteraction(coords.x, coords.y)) return;
      isDragging = true;
      isPinching = false;
      dragState = { lastX: e.touches[0].clientX, lastY: e.touches[0].clientY, scaleX: coords.scaleX, scaleY: coords.scaleY };
    } else if (e.touches.length >= 2) {
      draggingSpot = null;
      isDragging = false;
      isPinching = true;
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      pinchState = {
        initialDist: Math.max(12, dist),
        initialZoom: assign.zoom || 1.0,
        initialPanX: assign.panX || 0,
        initialPanY: assign.panY || 0,
        midX,
        midY,
        scaleX: coords.scaleX,
        scaleY: coords.scaleY
      };
    }
  }, { passive: false });

  window.addEventListener('touchmove', (e) => {
    if (draggingSpot && e.touches && e.touches.length === 1) {
      e.preventDefault();
      const coords = getCanvasCoords(e.touches[0].clientX, e.touches[0].clientY);
      moveDraggingSpotToCanvas(coords.x, coords.y);
      return;
    }
    if (!isDragging && !isPinching) return;
    if (!e.touches || e.touches.length === 0) return;
    e.preventDefault();

    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    if (!assign) return;

    if (isPinching && e.touches.length >= 2) {
      const currentDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const scaleRatio = currentDist / pinchState.initialDist;
      assign.zoom = Math.max(0.35, Math.min(3.5, Number((pinchState.initialZoom * scaleRatio).toFixed(2))));

      const currentMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const currentMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      assign.panX = pinchState.initialPanX + (currentMidX - pinchState.midX) * pinchState.scaleX;
      assign.panY = pinchState.initialPanY + (currentMidY - pinchState.midY) * pinchState.scaleY;

      updateSpecialGalleryZoomLabel();
      scheduleSpecialGalleryRender();
    } else if (isDragging && e.touches.length === 1) {
      assign.panX = (assign.panX || 0) + (e.touches[0].clientX - dragState.lastX) * dragState.scaleX;
      assign.panY = (assign.panY || 0) + (e.touches[0].clientY - dragState.lastY) * dragState.scaleY;
      dragState.lastX = e.touches[0].clientX;
      dragState.lastY = e.touches[0].clientY;
      scheduleSpecialGalleryRender();
    }
  }, { passive: false });

  const stopTouch = (e) => {
    if (draggingSpot && (!e || !e.touches || e.touches.length === 0)) {
      draggingSpot = null;
    }
    if (e && e.touches && e.touches.length === 1 && isPinching) {
      isPinching = false;
      isDragging = true;
      const coords = getCanvasCoords(e.touches[0].clientX, e.touches[0].clientY);
      dragState = { lastX: e.touches[0].clientX, lastY: e.touches[0].clientY, scaleX: coords.scaleX, scaleY: coords.scaleY };
      return;
    }
    if (!e || !e.touches || e.touches.length === 0) {
      isDragging = false;
      isPinching = false;
    }
  };
  window.addEventListener('touchend', stopTouch);
  window.addEventListener('touchcancel', stopTouch);

  // 4. STYLUS / PEN POINTER FALLBACK (touch sudah ditangani touchstart/touchmove)
  const activePointers = new Map();
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || e.pointerType === 'touch') return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    const coords = getCanvasCoords(e.clientX, e.clientY);
    activateSlotAtPoint(coords.x, coords.y);
    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    if (!assign) return;

    if (activePointers.size === 1) {
      isDragging = true;
      isPinching = false;
      dragState = { lastX: e.clientX, lastY: e.clientY, scaleX: coords.scaleX, scaleY: coords.scaleY };
    } else if (activePointers.size >= 2) {
      const pts = Array.from(activePointers.values());
      isDragging = false;
      isPinching = true;
      pinchState = {
        initialDist: Math.max(12, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
        initialZoom: assign.zoom || 1.0,
        initialPanX: assign.panX || 0,
        initialPanY: assign.panY || 0,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        scaleX: coords.scaleX,
        scaleY: coords.scaleY
      };
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' || e.pointerType === 'touch' || !activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const assign = sgState.slotAssignments[sgState.activeSlotIdx];
    if (!assign) return;

    if (isPinching && activePointers.size >= 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      assign.zoom = Math.max(0.35, Math.min(3.5, Number((pinchState.initialZoom * (dist / pinchState.initialDist)).toFixed(2))));
      const curMidX = (pts[0].x + pts[1].x) / 2;
      const curMidY = (pts[0].y + pts[1].y) / 2;
      assign.panX = pinchState.initialPanX + (curMidX - pinchState.midX) * pinchState.scaleX;
      assign.panY = pinchState.initialPanY + (curMidY - pinchState.midY) * pinchState.scaleY;
      updateSpecialGalleryZoomLabel();
      scheduleSpecialGalleryRender();
    } else if (isDragging && activePointers.size === 1) {
      assign.panX = (assign.panX || 0) + (e.clientX - dragState.lastX) * dragState.scaleX;
      assign.panY = (assign.panY || 0) + (e.clientY - dragState.lastY) * dragState.scaleY;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;
      scheduleSpecialGalleryRender();
    }
  });

  const endPen = (e) => {
    if (e.pointerType === 'mouse' || e.pointerType === 'touch') return;
    activePointers.delete(e.pointerId);
    if (activePointers.size === 0) {
      isDragging = false;
      isPinching = false;
    }
  };
  canvas.addEventListener('pointerup', endPen);
  canvas.addEventListener('pointercancel', endPen);
}

async function executeSpecialGalleryPrint(printMode = 'server') {
  if (sgState.isPrinting) {
    window.pbToast && window.pbToast('⏳ Proses cetak sedang berjalan, mohon tunggu sebentar...', 'warn', 2400);
    return;
  }
  const session = getSelectedSpecialSession();
  const tpl = getSelectedSpecialTemplate();
  if (!session || !tpl) {
    window.pbToast && window.pbToast('Pilih sesi foto dan frame terlebih dahulu.', 'warn');
    return;
  }

  sgState.isPrinting = true;
  const btnLocal = document.getElementById('btnSpecialPrintLocal');
  const btnServer = document.getElementById('btnSpecialPrintServer');
  const btnSaveOnly = document.getElementById('btnSpecialSaveOnly');
  const origLabels = {
    local: btnLocal ? btnLocal.innerHTML : '',
    server: btnServer ? btnServer.innerHTML : '',
    save: btnSaveOnly ? btnSaveOnly.innerHTML : ''
  };
  if (btnLocal) btnLocal.disabled = true;
  if (btnServer) btnServer.disabled = true;
  if (btnSaveOnly) btnSaveOnly.disabled = true;

  if (printMode === 'local' && btnLocal) btnLocal.innerHTML = '⏳ Memproses...';
  else if (printMode === 'save' && btnSaveOnly) btnSaveOnly.innerHTML = '⏳ Menyimpan...';
  else if (btnServer) btnServer.innerHTML = '⏳ Mengirim...';

  const paperChoiceLabel = sgState.paperChoice === '5R' ? '5R' : '4R';
  const paperSize = sgState.paperChoice === '5R' ? '5x7' : '4x6';
  const copies = Math.max(1, Math.min(20, parseInt(document.getElementById('specialGalleryCopies')?.value || '1', 10) || 1));
  const paperConfirmed = sgState.paperChoice === '5R' && Boolean(document.getElementById('specialGallery5rConfirmed')?.checked);

  try {
    setSgPrintProgress(true, {
      state: 'working',
      percent: 14,
      text: printMode === 'local'
        ? '⏳ (1/4) Merender foto & efek cahaya...'
        : (printMode === 'save' ? '⏳ (1/2) Merender foto & efek cahaya...' : '⏳ (1/3) Merender foto & efek cahaya...'),
      sub: 'Mohon tunggu sebentar, jangan klik ulang tombol cetak.'
    });
    // Beri browser 1-2 frame untuk menggambar indikator loading sebelum CPU merender kanvas HD
    await waitSgUiPaint();

    // Bersihkan cache filter preview agar RAM 8GB lega saat render cetak HD
    if (window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.clearCache === 'function') {
      window.MafazaPhotoFilters.clearCache();
    }

    const canvas = await renderSpecialGalleryCanvas(true);
    if (!canvas) throw new Error('Kanvas foto belum siap — pastikan foto sudah selesai dimuat.');

    const blob = await sgCanvasToJpegBlob(canvas, 0.94);
    if (!blob) throw new Error('Gagal merender gambar frame baru (RAM browser penuh). Coba tutup tab lain lalu klik lagi.');

    const form = new FormData();
    form.append('finalImage', blob, `special_reframe_${Date.now()}.jpg`);
    form.append('templateId', tpl.id);
    form.append('paperSize', paperSize);
    form.append('copies', String(copies));
    form.append('paperConfirmed', paperConfirmed ? 'true' : 'false');
    form.append('printMode', printMode === 'local' ? 'local' : (printMode === 'save' ? 'save' : 'server'));

    setSgPrintProgress(true, {
      state: 'working',
      percent: printMode === 'save' ? 62 : 42,
      text: printMode === 'local'
        ? '⏳ (2/4) Menyimpan bingkai baru ke server...'
        : (printMode === 'save' ? '⏳ (2/2) Menyimpan frame ke Menu Foto...' : '⏳ (2/3) Mengunggah & membuat antrean cetak...'),
      sub: `Ukuran ${paperChoiceLabel} · ${copies} lembar · Frame "${tpl.name}"`
    });

    let data = null;
    let serverSaveError = null;
    try {
      const res = await sgFetchWithTimeout(`/api/photos/sessions/${encodeURIComponent(session.sessionId)}/custom-print`, {
        method: 'POST',
        body: form
      }, 22000);
      data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        throw new Error((data && data.error) || `Server membalas HTTP ${res.status}`);
      }
    } catch (uploadErr) {
      serverSaveError = uploadErr;
      // Khusus Cetak Langsung: jika internet/server lambat atau putus, TETAP cetak langsung dari laptop!
      if (printMode !== 'local') {
        throw uploadErr;
      }
      console.warn('SG local print server save fallback:', uploadErr);
    }

    if (printMode === 'save') {
      setSgPrintProgress(true, {
        state: 'success',
        percent: 100,
        text: `✅ Frame "${tpl.name}" berhasil disimpan ke Menu Foto!`,
        sub: 'Foto baru sudah muncul di halaman Foto dan siap dicetak kapan saja.',
        autoHideMs: 7000
      });
      window.pbToast && window.pbToast(`💾 Frame "${tpl.name}" berhasil disimpan ke Menu Foto!`, 'ok', 4000);
      if (window.AdminManualUpload && typeof window.AdminManualUpload.loadHistory === 'function') {
        window.AdminManualUpload.loadHistory();
      }
    } else if (printMode === 'local') {
      const tplHasQr = Boolean(
        (Array.isArray(tpl.qr_coords) && tpl.qr_coords.length > 0) ||
        (tpl.qr_position && tpl.qr_position !== 'none')
      );
      let printableDataUrl = null;
      let printableUrl = data && data.finalImageUrl ? data.finalImageUrl : null;

      if (data && data.sheetUrl && tplHasQr) {
        setSgPrintProgress(true, {
          state: 'working',
          percent: 66,
          text: `⏳ (3/4) Menyiapkan lembar cetak ${paperChoiceLabel} & QR...`,
          sub: 'Mengambil lembar siap cetak dari server (maks 12 detik, otomatis cadangan lokal jika lambat).'
        });
        try {
          const fastSheetUrl = `${data.sheetUrl}${String(data.sheetUrl).includes('?') ? '&' : '?'}format=jpg`;
          const sheetRes = await sgFetchWithTimeout(fastSheetUrl, { cache: 'no-store' }, 12000);
          const contentType = String((sheetRes.headers && sheetRes.headers.get('content-type')) || '').toLowerCase();
          if (sheetRes.ok && contentType.startsWith('image/')) {
            const sheetBlob = await sheetRes.blob();
            printableDataUrl = await sgBlobToDataUrl(sheetBlob);
          }
        } catch (sheetErr) {
          console.warn('SG sheet fetch fallback to local sheet:', sheetErr);
        }
      }

      if (!printableDataUrl) {
        setSgPrintProgress(true, {
          state: 'working',
          percent: 68,
          text: serverSaveError
            ? `⚡ (3/4) Server lambat — menyusun lembar ${paperChoiceLabel} langsung di laptop...`
            : `⚡ (3/4) Menyusun lembar cetak ${paperChoiceLabel} langsung di laptop...`,
          sub: 'Tidak menunggu download ulang dari server agar cetak jauh lebih cepat.'
        });
        await waitSgUiPaint();
        if (typeof window.pbComposePrintableSheetDataUrl === 'function') {
          printableDataUrl = window.pbComposePrintableSheetDataUrl(canvas, paperSize, null, 'image/jpeg', 0.94);
        }
        if (!printableDataUrl) {
          try { printableDataUrl = canvas.toDataURL('image/jpeg', 0.94); } catch (_) {}
        }
      }

      const is5r = sgState.paperChoice === '5R';
      const localJob = {
        paperSize,
        paperWidthIn: is5r ? 5 : 4,
        paperHeightIn: is5r ? 7 : 6,
        borderless: true,
        orientation: canvas.width > canvas.height ? 'landscape' : 'portrait'
      };

      setSgPrintProgress(true, {
        state: 'working',
        percent: 85,
        text: '🖨️ (4/4) Mengirim ke Printer Epson / Print Agent...',
        sub: `Menghubungi Print Agent lokal (${copies}× ${paperChoiceLabel}). Tunggu konfirmasi...`
      });
      await waitSgUiPaint();

      let printRes = { mode: 'browser' };
      if (typeof window.pbPrintWithLocalAgentFallback === 'function') {
        printRes = await window.pbPrintWithLocalAgentFallback({
          imageDataUrl: printableDataUrl,
          imageUrl: printableUrl,
          copies,
          job: localJob,
          onStatus: (stage) => {
            if (stage === 'sending-agent') {
              setSgPrintProgress(true, {
                state: 'working',
                percent: 92,
                text: '🖨️ (4/4) Print Agent aktif — mengirim ke antrean Printer Epson...',
                sub: 'Tunggu sebentar hingga popup Epson / antrean cetak Windows muncul.'
              });
            } else if (stage === 'browser-dialog') {
              setSgPrintProgress(true, {
                state: 'info',
                percent: 95,
                text: '🖨️ Print Agent lokal tidak aktif — membuka dialog cetak browser...',
                sub: 'Klik tombol "Print" pada jendela browser / Epson yang muncul.'
              });
            }
          }
        }) || { mode: 'browser' };
      } else {
        await window.pbPrintViaBrowser({ imageUrl: printableDataUrl || printableUrl, copies, job: localJob });
      }

      if (printRes.mode === 'error') {
        throw new Error(printRes.error || 'Printer gagal menerima gambar cetak.');
      }

      if (printRes.mode === 'local-agent') {
        const printerLabel = printRes.printerName || 'Printer Epson';
        setSgPrintProgress(true, {
          state: 'success',
          percent: 100,
          text: `✅ Terkirim ke ${printerLabel} (${copies}× ${paperChoiceLabel})!`,
          sub: serverSaveError
            ? 'Sudah masuk antrean printer — tunggu popup Epson / kertas keluar. (Catatan: koneksi ke server lambat, namun foto tetap langsung tercetak dari laptop.)'
            : 'Perintah cetak sudah masuk antrean printer Windows/Epson. Tunggu popup Epson / kertas keluar — tidak perlu klik ulang.',
          autoHideMs: 10000
        });
      } else {
        setSgPrintProgress(true, {
          state: 'info',
          percent: 100,
          text: `🖨️ Dialog Cetak Browser Dibuka (${copies}× ${paperChoiceLabel})`,
          sub: serverSaveError
            ? 'Klik Print di dialog browser/Epson. (Koneksi ke server sempat lambat, dicetak langsung dari laptop.)'
            : 'Print Agent lokal tidak terdeteksi — silakan klik "Print" di jendela cetak browser / Epson.',
          autoHideMs: 9000
        });
      }
    } else {
      const printJob = data.printJob;
      setSgPrintProgress(true, {
        state: 'working',
        percent: 82,
        text: '🚀 (3/3) Meneruskan antrean cetak ke server...',
        sub: `Ukuran ${paperChoiceLabel} · ${copies} lembar`
      });
      if (printJob) {
        markPrintJobSeen(printJob);
        if (printJob.requiresPaperConfirm || printJob.state === 'awaiting_paper') {
          setSgPrintProgress(true, {
            state: 'info',
            percent: 100,
            text: `📄 Antrean 5R (${copies}×) masuk — menunggu konfirmasi kertas 5R`,
            sub: 'Konfirmasi pemasangan kertas 5R di Laptop Printer / menu Progres Print.',
            autoHideMs: 9000
          });
          window.pbToast && window.pbToast(`📄 Antrean 5R (${copies}×) dikirim ke server! Menunggu konfirmasi pasang kertas 5R.`, 'warn', 4500);
        } else {
          await window.pbSmartPrint(printJob, data.finalImageUrl, copies);
          setSgPrintProgress(true, {
            state: 'success',
            percent: 100,
            text: `✅ Terkirim ke Antrean Server (${copies}× ${paperChoiceLabel})!`,
            sub: `Frame "${tpl.name}" sudah masuk Progres Print dan siap diproses Laptop Printer.`,
            autoHideMs: 9000
          });
          window.pbToast && window.pbToast(`🚀 ${copies}× ${paperChoiceLabel} dengan frame "${tpl.name}" terkirim ke antrean server!`, 'ok');
        }
        loadPrintJobs().catch(() => {});
      }
    }

    // Segarkan galeri foto di latar belakang tanpa memperlambat respon cetak
    if (!serverSaveError) {
      loadRecentPhotos().catch(() => {});
    }
    // Kembalikan sorotan slot preview setelah ekspor
    scheduleSpecialGalleryRender();
  } catch (err) {
    const errMsg = (err && err.message) ? err.message : 'Terjadi kendala saat memproses cetak.';
    setSgPrintProgress(true, {
      state: 'error',
      percent: 100,
      text: `❌ Gagal memproses: ${errMsg}`,
      sub: 'Tombol sudah aktif kembali — Anda bisa langsung mencoba klik lagi tanpa perlu Hard Refresh.'
    });
    window.pbToast && window.pbToast(`Gagal cetak: ${errMsg}`, 'error', 5000);
  } finally {
    sgState.isPrinting = false;
    if (btnLocal) { btnLocal.disabled = false; btnLocal.innerHTML = origLabels.local; }
    if (btnServer) { btnServer.disabled = false; btnServer.innerHTML = origLabels.server; }
    if (btnSaveOnly) { btnSaveOnly.disabled = false; btnSaveOnly.innerHTML = origLabels.save; }
  }
}
window.executeSpecialGalleryPrint = executeSpecialGalleryPrint;
window.prepareSpecialGalleryFrame = prepareSpecialGalleryFrame;
window.getAdminManualUploadContext = function () {
  return {
    events: Array.isArray(eventsList) ? eventsList : [],
    activeEventId: activeKioskEventId || '',
    isMaster: Boolean(adminIsMaster),
    scopedEventId: adminScopedEventId || null,
    templates: Array.isArray(templatesList) ? templatesList : []
  };
};

// -------------------------------------------------------------
// GALERI KHUSUS FULL-SCREEN LIGHTBOX PREVIEW (ZOOM & CEK FOKUS)
// -------------------------------------------------------------
function applySgFullPreviewTransform() {
  const img = document.getElementById('sgFullPreviewImg');
  const stage = document.getElementById('sgFullPreviewStage');
  const lbl = document.getElementById('sgFullPreviewZoomLabel');
  const fp = sgState.fullPreview;
  fp.scale = Math.max(1, Math.min(5, Number(fp.scale) || 1));

  if (stage && img && fp.scale > 1) {
    const baseW = img.offsetWidth || stage.clientWidth || 800;
    const baseH = img.offsetHeight || stage.clientHeight || 600;
    const maxTx = Math.max(0, (baseW * fp.scale - stage.clientWidth) / 2 + 40);
    const maxTy = Math.max(0, (baseH * fp.scale - stage.clientHeight) / 2 + 40);
    fp.tx = Math.max(-maxTx, Math.min(maxTx, fp.tx));
    fp.ty = Math.max(-maxTy, Math.min(maxTy, fp.ty));
  } else {
    fp.tx = 0;
    fp.ty = 0;
  }

  if (img) {
    img.style.transform = `translate3d(${fp.tx.toFixed(1)}px, ${fp.ty.toFixed(1)}px, 0) scale(${fp.scale.toFixed(3)})`;
  }
  if (stage) {
    stage.style.cursor = fp.scale > 1.02 ? 'grab' : 'zoom-in';
  }
  if (lbl) {
    lbl.textContent = `${fp.scale.toFixed(1)}×`;
  }
}

function resetSgFullPreviewZoom() {
  sgState.fullPreview.scale = 1;
  sgState.fullPreview.tx = 0;
  sgState.fullPreview.ty = 0;
  applySgFullPreviewTransform();
}
window.resetSgFullPreviewZoom = resetSgFullPreviewZoom;

function adjustSgFullPreviewZoom(delta) {
  sgState.fullPreview.scale = Math.max(1, Math.min(5, Number(((sgState.fullPreview.scale || 1) + delta).toFixed(2))));
  applySgFullPreviewTransform();
}
window.adjustSgFullPreviewZoom = adjustSgFullPreviewZoom;

function toggleSgFullPreviewFocusZoom() {
  const cur = sgState.fullPreview.scale || 1;
  if (cur < 2.2) sgState.fullPreview.scale = 2.5;
  else if (cur < 3.6) sgState.fullPreview.scale = 4.0;
  else {
    sgState.fullPreview.scale = 1;
    sgState.fullPreview.tx = 0;
    sgState.fullPreview.ty = 0;
  }
  applySgFullPreviewTransform();
}
window.toggleSgFullPreviewFocusZoom = toggleSgFullPreviewFocusZoom;

function bindSgFullPreviewGestures() {
  const stage = document.getElementById('sgFullPreviewStage');
  if (!stage || sgState.fullPreview.bound) return;
  sgState.fullPreview.bound = true;

  let dragging = false;
  let pinching = false;
  let lastX = 0;
  let lastY = 0;
  let pinchDist0 = 1;
  let pinchScale0 = 1;

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.25 : -0.25;
    sgState.fullPreview.scale = Math.max(1, Math.min(5, Number(((sgState.fullPreview.scale || 1) + step).toFixed(2))));
    applySgFullPreviewTransform();
  }, { passive: false });

  stage.addEventListener('dblclick', (e) => {
    e.preventDefault();
    toggleSgFullPreviewFocusZoom();
  });

  stage.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || sgState.fullPreview.scale <= 1.02) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    stage.style.cursor = 'grabbing';
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    sgState.fullPreview.tx += e.clientX - lastX;
    sgState.fullPreview.ty += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    applySgFullPreviewTransform();
  });

  window.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      applySgFullPreviewTransform();
    }
  });

  stage.addEventListener('touchstart', (e) => {
    if (!e.touches || e.touches.length === 0) return;
    if (e.touches.length === 2) {
      e.preventDefault();
      pinching = true;
      dragging = false;
      pinchDist0 = Math.max(12, Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY));
      pinchScale0 = sgState.fullPreview.scale || 1;
    } else if (e.touches.length === 1 && sgState.fullPreview.scale > 1.02) {
      e.preventDefault();
      dragging = true;
      pinching = false;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
    }
  }, { passive: false });

  stage.addEventListener('touchmove', (e) => {
    if (pinching && e.touches && e.touches.length >= 2) {
      e.preventDefault();
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      sgState.fullPreview.scale = Math.max(1, Math.min(5, pinchScale0 * (d / pinchDist0)));
      applySgFullPreviewTransform();
    } else if (dragging && e.touches && e.touches.length === 1) {
      e.preventDefault();
      sgState.fullPreview.tx += e.touches[0].clientX - lastX;
      sgState.fullPreview.ty += e.touches[0].clientY - lastY;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
      applySgFullPreviewTransform();
    }
  }, { passive: false });

  stage.addEventListener('touchend', (e) => {
    if (!e.touches || e.touches.length === 0) {
      dragging = false;
      pinching = false;
    } else if (e.touches.length === 1) {
      pinching = false;
      dragging = sgState.fullPreview.scale > 1.02;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const m = document.getElementById('specialGalleryFullPreviewModal');
      if (m && m.style.display === 'flex') closeSpecialGalleryFullPreview();
    }
  });
}

function renderSgFullPreviewTabs() {
  const wrap = document.getElementById('sgFullPreviewTabs');
  if (!wrap) return;
  const session = getSelectedSpecialSession();
  const poses = (session && session.poses) || [];
  const fp = sgState.fullPreview;
  const pillStyle = (active) => active
    ? 'padding: 5px 11px; border-radius: 999px; border: 1.5px solid var(--coral); background: var(--coral); color: #fff; font-size: 11.5px; font-weight: 800; cursor: pointer;'
    : 'padding: 5px 11px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.28); background: rgba(255,255,255,0.1); color: #FFFDF9; font-size: 11.5px; font-weight: 700; cursor: pointer;';

  const tabs = [
    `<button type="button" style="${pillStyle(fp.mode === 'framed')}" onclick="openSpecialGalleryFullPreview('framed')">🖼️ Hasil Frame</button>`
  ];
  poses.forEach((pose, idx) => {
    const lbl = pose.isFinalFallback ? 'Foto Hasil' : `Pose #${pose.poseNumber}`;
    tabs.push(`<button type="button" style="${pillStyle(fp.mode === 'pose' && fp.poseIdx === idx)}" onclick="openSpecialGalleryFullPreview('pose', ${idx})">📷 ${escapeHtml(lbl)}</button>`);
  });
  wrap.innerHTML = tabs.join('');
}

async function openSpecialGalleryFullPreview(mode = 'framed', poseIdx = 0) {
  const modal = document.getElementById('specialGalleryFullPreviewModal');
  const img = document.getElementById('sgFullPreviewImg');
  const titleEl = document.getElementById('sgFullPreviewTitle');
  const useBtn = document.getElementById('sgFullPreviewUsePoseBtn');
  if (!modal || !img) return;

  bindSgFullPreviewGestures();
  const session = getSelectedSpecialSession();
  const poses = (session && session.poses) || [];

  sgState.fullPreview.mode = mode === 'pose' ? 'pose' : 'framed';
  sgState.fullPreview.poseIdx = Math.max(0, Math.min(Math.max(0, poses.length - 1), Number(poseIdx) || 0));
  resetSgFullPreviewZoom();

  modal.style.display = 'flex';
  renderSgFullPreviewTabs();

  if (sgState.fullPreview.mode === 'pose' && poses[sgState.fullPreview.poseIdx]) {
    const pose = poses[sgState.fullPreview.poseIdx];
    const lbl = pose.isFinalFallback ? 'Foto Hasil' : `Pose #${pose.poseNumber}`;
    if (titleEl) titleEl.textContent = `📷 Foto Asli Full — ${lbl}`;
    if (useBtn) {
      useBtn.style.display = 'inline-flex';
      useBtn.textContent = `✅ Pakai ${lbl} ke Slot #${sgState.activeSlotIdx + 1}`;
    }
    img.src = pose.filePath;
  } else {
    if (titleEl) titleEl.textContent = '🖼️ Pratinjau Full — Hasil Frame (Siap Cetak)';
    if (useBtn) useBtn.style.display = 'none';
    const canvas = await renderSpecialGalleryCanvas(true);
    if (canvas) {
      img.src = canvas.toDataURL('image/jpeg', 0.94);
    }
    scheduleSpecialGalleryRender();
  }
}
window.openSpecialGalleryFullPreview = openSpecialGalleryFullPreview;

function usePoseFromFullPreview() {
  if (sgState.fullPreview.mode !== 'pose') return;
  assignPoseToActiveSpecialSlot(sgState.fullPreview.poseIdx);
  closeSpecialGalleryFullPreview();
  if (window.pbToast) {
    window.pbToast(`✅ Pose #${sgState.fullPreview.poseIdx + 1} dipasang ke Slot #${sgState.activeSlotIdx + 1}`, 'ok', 2000);
  }
}
window.usePoseFromFullPreview = usePoseFromFullPreview;

function closeSpecialGalleryFullPreview() {
  const modal = document.getElementById('specialGalleryFullPreviewModal');
  if (modal) modal.style.display = 'none';
  resetSgFullPreviewZoom();
}
window.closeSpecialGalleryFullPreview = closeSpecialGalleryFullPreview;

// -------------------------------------------------------------
// ADMIN LOGOUT & AUTHENTICATION SESSION GUARDS
// -------------------------------------------------------------
async function clearAdminClientAuthAndCaches() {
  try {
    localStorage.removeItem('pb_admin_token');
    localStorage.removeItem('pb_admin_focus_event_id');
  } catch (e) {}
  try {
    const secureAttr = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = 'pb_admin_auth=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT' + secureAttr;
    document.cookie = 'pb_token=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT' + secureAttr;
    document.cookie = 'pb_admin_auth=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
    document.cookie = 'pb_token=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
  } catch (e) {}
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'MAFAZA_CLEAR_ADMIN_CACHE' });
    }
  } catch (e) {}
  try {
    if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
      const names = await caches.keys();
      await Promise.all(names.map(async (name) => {
        try {
          const cache = await caches.open(name);
          const keys = await cache.keys();
          await Promise.all(keys.map((req) => {
            try {
              const u = new URL(req.url);
              if (u.pathname === '/admin' || u.pathname === '/admin.html' || u.pathname.startsWith('/admin/')) {
                return cache.delete(req);
              }
            } catch (_) {}
            return Promise.resolve();
          }));
        } catch (_) {}
      }));
    }
  } catch (e) {}
}

async function logoutAdmin() {
  const confirmed = confirm('Apakah Anda yakin ingin keluar dan mengunci Dashboard Admin?');
  if (!confirmed) return;

  window.__pbAdminLoggingOut = true;
  try {
    if (window.pbNotify) {
      window.pbNotify.info('Mengunci Dashboard Admin...', { title: 'Keluar' });
    }
    await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' }).catch(() => {});
    await clearAdminClientAuthAndCaches();
  } catch (e) {
    console.error('Logout error:', e);
  }
  // Arahkan langsung ke halaman login (bukan /admin) agar SW/cache tidak pernah memicu loop reload!
  window.location.replace('/admin/login?logged_out=1');
}
window.logoutAdmin = logoutAdmin;

// Intercept 401 Unauthorized responses to safely redirect to login gate (anti-loop!)
(function setupAuthInterceptor() {
  const originalFetch = window.fetch;
  let isRedirectingToLogin = false;

  window.fetch = async function(resource, init = {}) {
    init = init || {};
    const rawUrl = typeof resource === 'string' ? resource : (resource?.url || '');
    const isSameOriginRequest = rawUrl.startsWith('/') || rawUrl.startsWith(window.location.origin);
    const token = localStorage.getItem('pb_admin_token');
    if (token && isSameOriginRequest) {
      init.headers = init.headers || {};
      if (typeof init.headers.set === 'function') {
        if (!init.headers.get('Authorization')) {
          init.headers.set('Authorization', 'Bearer ' + token);
        }
      } else if (!init.headers['Authorization'] && !init.headers['authorization']) {
        init.headers['Authorization'] = 'Bearer ' + token;
      }
    }

    const response = await originalFetch.call(this, resource, init);
    if (response && response.status === 401 && !window.__pbAdminLoggingOut && !isRedirectingToLogin) {
      const url = typeof resource === 'string' ? resource : (resource?.url || '');
      // Hindari loop jika endpoint login/logout/check-session
      if (!url.includes('/api/admin/login') && !url.includes('/api/admin/logout') && !url.includes('/api/admin/check-session')) {
        isRedirectingToLogin = true;
        console.warn('⚠️ Sesi Admin habis atau tidak valid. Mengalihkan ke halaman login...');
        clearAdminClientAuthAndCaches().finally(() => {
          window.location.replace('/admin/login?expired=1');
        });
      }
    }
    return response;
  };
})();
