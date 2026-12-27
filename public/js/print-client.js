// ============================================================================
// MAFAZA — PRINT CLIENT (dipakai Admin & Kiosk di Windows, MacBook, Android, iPad)
//
// Urutan cetak:
//  1) Print Agent aktif di komputer studio  -> cetak OTOMATIS sesuai pengaturan, tanpa popup
//  2) Server berjalan di komputer yang sama dengan printer -> langsung ke printer
//  3) Cadangan: dialog cetak browser dengan ukuran kertas sesuai pengaturan
//     (Chrome/Edge yang dibuka dengan --kiosk-printing akan mencetak tanpa dialog)
// ============================================================================
(function initMafazaPrintClient() {
  if (window.pbSmartPrint) return;

  const PAPERS = {
    '2x6': { w: 4, h: 6 },
    '4x6': { w: 4, h: 6 },
    '5x7': { w: 5, h: 7 },
    '6x8': { w: 6, h: 8 },
    'A4': { w: 8.27, h: 11.69 }
  };

  function ensureStyles() {
    if (document.getElementById('pb-print-client-styles')) return;
    const style = document.createElement('style');
    style.id = 'pb-print-client-styles';
    style.textContent = `
      .pb-print-toast {
        position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 20px);
        z-index: 1000000; max-width: min(92vw, 520px);
        background: #381E11; color: #FFFBF5; border: 2px solid #D4A754;
        padding: 12px 20px; border-radius: 999px; font-weight: 700; font-size: 14px; line-height: 1.4;
        box-shadow: 0 12px 32px rgba(56, 30, 17, 0.35); opacity: 0;
        transition: opacity .25s ease, transform .25s ease; text-align: center;
        font-family: inherit; pointer-events: none;
      }
      .pb-print-toast.pb-show { opacity: 1; transform: translate(-50%, 0); }
      .pb-print-toast.pb-warn { background: #7B482E; }
      .pb-print-toast.pb-error { background: #B3402F; border-color: #fff; }
    `;
    document.head.appendChild(style);
  }

  let toastTimer = null;
  function toast(message, kind = 'ok', ms = 4200) {
    ensureStyles();
    let el = document.getElementById('pbPrintToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pbPrintToast';
      document.body.appendChild(el);
    }
    el.className = 'pb-print-toast' + (kind === 'warn' ? ' pb-warn' : kind === 'error' ? ' pb-error' : '');
    el.textContent = message;
    requestAnimationFrame(() => el.classList.add('pb-show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('pb-show'), ms);
  }

  let cachedProfile = null;
  let cachedProfileEventKey = null;
  function resolveClientEventId() {
    try {
      if (window.kiosk && window.kiosk.eventId) return String(window.kiosk.eventId);
      if (window.mingle && window.mingle.eventId) return String(window.mingle.eventId);
      if (typeof window.getEffectiveAdminEventId === 'function') {
        const aev = window.getEffectiveAdminEventId();
        if (aev) return String(aev);
      }
      const locked = localStorage.getItem('pb_device_locked_event_id');
      if (locked) return locked;
      const params = new URLSearchParams(window.location.search);
      const qEv = params.get('eventId') || params.get('event');
      if (qEv) return qEv;
    } catch (e) {}
    return '';
  }

  async function getProfile() {
    const evId = resolveClientEventId();
    const cacheKey = evId ? `pb_printer_profile_cache_${evId}` : 'pb_printer_profile_cache';
    if (cachedProfile && cachedProfileEventKey === cacheKey) return cachedProfile;
    try {
      const localMode = localStorage.getItem('pb_kiosk_local_mode') === 'true';
      const autoLocal = navigator.onLine === false
        || Boolean(window.pbOfflineStore && typeof window.pbOfflineStore.isAutoLocalMode === 'function' && window.pbOfflineStore.isAutoLocalMode());
      const lsCache = localStorage.getItem(cacheKey) || localStorage.getItem('pb_printer_profile_cache');
      if (lsCache) {
        const parsed = JSON.parse(lsCache);
        if (localMode || autoLocal) {
          cachedProfile = parsed;
          cachedProfileEventKey = cacheKey;
          return cachedProfile;
        }
      }
      if (autoLocal) return cachedProfile;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 900);
      const token = localStorage.getItem('pb_admin_token');
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const url = evId ? `/api/printers/profile?eventId=${encodeURIComponent(evId)}` : '/api/printers/profile';
      const res = await fetch(url, { signal: ctrl.signal, headers });
      clearTimeout(timer);
      const isFallback = res && res.headers && res.headers.get('X-Mafaza-Offline-Fallback') === '1';
      if (res.ok && !isFallback) {
        const fetchedProfile = await res.json();
        if (fetchedProfile && !fetchedProfile.offline && !fetchedProfile._offlineFallback) {
          cachedProfile = fetchedProfile;
          cachedProfileEventKey = cacheKey;
          try {
            localStorage.setItem(cacheKey, JSON.stringify(cachedProfile));
            localStorage.setItem('pb_printer_profile_cache', JSON.stringify(cachedProfile));
          } catch (e) {}
        }
      }
    } catch (e) {
      try {
        const lsCache = localStorage.getItem(cacheKey) || localStorage.getItem('pb_printer_profile_cache');
        if (lsCache) {
          cachedProfile = JSON.parse(lsCache);
          cachedProfileEventKey = cacheKey;
        }
      } catch (err) {}
    }
    return cachedProfile;
  }

  async function resolvePaper(job) {
    if (job && job.paperWidthIn && job.paperHeightIn) {
      return { w: job.paperWidthIn, h: job.paperHeightIn, borderless: job.borderless !== false };
    }
    const profile = await getProfile();
    const s = (profile && profile.settings) || {};
    const p = PAPERS[s.paperSize] || PAPERS['2x6'];
    return { w: p.w, h: p.h, borderless: s.borderless !== false };
  }

  function resolvePageDimensions(paper, isLandscape) {
    const baseW = Number(paper && paper.w) || 4;
    const baseH = Number(paper && paper.h) || 6;
    const shortSide = Math.min(baseW, baseH);
    const longSide = Math.max(baseW, baseH);
    return {
      w: isLandscape ? longSide : shortSide,
      h: isLandscape ? shortSide : longSide,
      orientation: isLandscape ? 'landscape' : 'portrait',
      borderless: !paper || paper.borderless !== false
    };
  }

  function buildSheetFetchUrl(url) {
    if (!url) return '';
    const str = String(url);
    const hasSheetPath = str.includes('/sheet');
    if (!hasSheetPath) return str;
    const sep = str.includes('?') ? '&' : '?';
    const withFmt = /[?&]format=/.test(str) ? str : `${str}${sep}format=jpg`;
    return `${withFmt}&t=${Date.now()}`;
  }

  // Dialog cetak browser (cadangan). Ukuran & orientasi kertas otomatis mengikuti frame (portrait / landscape) tanpa tepian.
  async function printViaBrowser({ imageUrl, copies = 1, job = null }) {
    const paper = await resolvePaper(job);
    const src = (job && job.sheetUrl)
      ? buildSheetFetchUrl(job.sheetUrl)
      : imageUrl;
    if (!src) {
      toast('File gambar tidak ditemukan untuk dicetak.', 'error');
      return;
    }

    let portal = document.getElementById('pbPrintPortal');
    if (!portal) {
      portal = document.createElement('div');
      portal.id = 'pbPrintPortal';
      document.body.appendChild(portal);
    }

    let pageStyle = document.getElementById('pbPageStyle');
    if (!pageStyle) {
      pageStyle = document.createElement('style');
      pageStyle.id = 'pbPageStyle';
      document.head.appendChild(pageStyle);
    }

    const cleanup = () => {
      document.body.classList.remove('pb-printing');
      portal.innerHTML = '';
    };

    const runWithDimensions = (naturalWidth, naturalHeight) => {
      const isLandscape = (naturalWidth > 0 && naturalHeight > 0)
        ? (naturalWidth > naturalHeight)
        : (job && job.orientation === 'landscape');
      const page = resolvePageDimensions(paper, isLandscape);

      pageStyle.textContent = `
        @media print {
          @page {
            size: ${page.w}in ${page.h}in;
            margin: 0 !important;
          }
          html, body {
            width: ${page.w}in !important;
            height: ${page.h}in !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #fff !important;
            overflow: hidden !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
            color-adjust: exact !important;
          }
          #pbPrintPortal, #pbPrintPortal * {
            visibility: visible !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
      `;

      const total = Math.max(1, parseInt(copies, 10) || 1);
      const natAspect = (naturalWidth > 0 && naturalHeight > 0) ? (naturalWidth / naturalHeight) : (page.w / Math.max(0.1, page.h));
      const pageAspect = page.w / Math.max(0.1, page.h);
      const aspectAligned = Math.abs(natAspect - pageAspect) <= 0.025;
      const fit = (page.borderless && aspectAligned) ? 'cover' : 'contain';
      const imgStyle = 'display: block; width: 100%; height: 100%; object-fit: ' + fit + '; image-rendering: -webkit-optimize-contrast; image-rendering: high-quality;';

      portal.innerHTML = Array.from({ length: total }).map((_, idx) => {
        const breakRule = idx < total - 1 ? 'page-break-after: always; break-after: page;' : 'page-break-after: auto; break-after: auto;';
        return `
        <div style="width: ${page.w}in; height: ${page.h}in; max-width: ${page.w}in; max-height: ${page.h}in; ${breakRule} overflow: hidden; margin: 0; padding: 0; display: block; background: #fff;">
          <img src="${src}" style="${imgStyle}" />
        </div>
      `;
      }).join('');
      document.body.classList.add('pb-printing');

      const is5rDialog = Math.min(page.w, page.h) >= 4.9 && Math.max(page.w, page.h) >= 6.9 && Math.max(page.w, page.h) <= 7.2;
      if (is5rDialog) {
        toast('📄 Cetak 5R: Pastikan di dialog Print → More Settings → Paper Size dipilih 5x7 / 13x18cm!', 'warn', 5500);
      }

      return new Promise((resolve) => {
        setTimeout(async () => {
          let cleaned = false;
          const finishPrint = () => {
            if (cleaned) return;
            cleaned = true;
            window.removeEventListener('afterprint', finishPrint);
            cleanup();
          };
          window.addEventListener('afterprint', finishPrint, { once: true });
          try {
            const isAutoLocal = navigator.onLine === false
              || Boolean(window.pbOfflineStore && typeof window.pbOfflineStore.isAutoLocalMode === 'function' && window.pbOfflineStore.isAutoLocalMode());
            if (job && job.printJobId && !isAutoLocal) {
              fetch(`/api/print-jobs/${job.printJobId}/browser-printed`, { method: 'POST' }).catch(() => {});
            }
            window.focus();
            if (window.MafazaAndroidBridge && typeof window.MafazaAndroidBridge.printPageWithOptions === 'function') {
              const androidPaper = (Math.min(page.w, page.h) >= 4.9 && Math.max(page.w, page.h) >= 6.9)
                ? '5x7'
                : (Math.max(page.w, page.h) >= 10 ? 'A4' : '4x6');
              window.MafazaAndroidBridge.printPageWithOptions(androidPaper, Boolean(page.orientation === 'landscape'));
            } else {
              window.print();
            }
          } finally {
            setTimeout(finishPrint, 8000);
            resolve();
          }
        }, 200);
      });
    };

    return new Promise((resolve) => {
      let started = false;
      const probeTimer = setTimeout(() => {
        if (started) return;
        started = true;
        cleanup();
        toast('Waktu tunggu memuat gambar cetak habis. Coba klik cetak sekali lagi.', 'error');
        resolve();
      }, 12000);
      const startOnce = (w, h) => {
        if (started) return;
        started = true;
        clearTimeout(probeTimer);
        Promise.resolve(runWithDimensions(w, h)).then(resolve, resolve);
      };
      const probe = new Image();
      probe.onload = () => startOnce(probe.naturalWidth, probe.naturalHeight);
      probe.onerror = () => {
        if (started) return;
        started = true;
        clearTimeout(probeTimer);
        cleanup();
        toast('Gagal memuat gambar untuk dicetak.', 'error');
        resolve();
      };
      probe.src = src;
      if (probe.complete && probe.naturalWidth > 0) {
        startOnce(probe.naturalWidth, probe.naturalHeight);
      }
    });
  }

  // Titik masuk utama setelah job cetak dibuat di server.
  async function smartPrint(job, fallbackImageUrl = null, copies = null) {
    if (!job) {
      toast('Gagal membuat perintah cetak.', 'error');
      return { mode: 'error' };
    }
    const sheets = copies || job.copies || 1;
    const paperLabel = job.paperSize === '2x6' ? '2 strip / kertas 4×6' : (job.paperSize || '');

    if (job.dispatchedToOs) {
      toast(`🖨️ ${sheets} lembar langsung dikirim ke ${job.printerName || 'printer'} (${paperLabel})`);
      return { mode: 'direct' };
    }
    if (job.awaitingAgent) {
      toast(`🖨️ ${sheets} lembar dikirim ke printer studio • ${paperLabel} • tanpa popup`);
      return { mode: 'agent' };
    }

    toast('ℹ️ Print Agent belum aktif — memakai dialog cetak browser', 'warn', 3200);
    await printViaBrowser({ imageUrl: fallbackImageUrl, copies: sheets, job });
    return { mode: 'browser' };
  }

  function composePrintableSheetDataUrl(sourceCanvas, paperSize = '4x6', safeMarginOverride = null, outputMime = 'image/png', outputQuality = 0.94) {
    if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return null;
    const rawKey = String(paperSize || '4x6').trim().toLowerCase();
    const is5r = rawKey === '5x7' || rawKey === '5r';
    const is4r = rawKey === '2x6' || rawKey === '4x6' || rawKey === '4r';
    const isStrip = sourceCanvas.width > 0 && sourceCanvas.width * 1.8 <= sourceCanvas.height;
    const mime = outputMime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const encodeCanvas = (c) => (mime === 'image/jpeg' ? c.toDataURL('image/jpeg', outputQuality) : c.toDataURL('image/png'));

    let base = sourceCanvas;
    let temp2up = null;
    if (isStrip && (is4r || is5r)) {
      const sheet2up = document.createElement('canvas');
      sheet2up.width = sourceCanvas.width * 2;
      sheet2up.height = sourceCanvas.height;
      const sCtx = sheet2up.getContext('2d');
      sCtx.fillStyle = '#ffffff';
      sCtx.fillRect(0, 0, sheet2up.width, sheet2up.height);
      sCtx.drawImage(sourceCanvas, 0, 0);
      sCtx.drawImage(sourceCanvas, sourceCanvas.width, 0);
      base = sheet2up;
      temp2up = sheet2up;
    }

    const releaseTemp = (c) => {
      if (c && c !== sourceCanvas) {
        try { c.width = 0; c.height = 0; } catch (_) {}
      }
    };

    if (!is5r && !is4r) {
      const outUrl = encodeCanvas(base);
      releaseTemp(temp2up);
      return outUrl;
    }

    const baseLandscape = base.width > base.height;
    let targetW = is5r ? 1500 : 1200;
    let targetH = is5r ? 2100 : 1800;
    if (baseLandscape && targetW < targetH) {
      const tmp = targetW; targetW = targetH; targetH = tmp;
    }

    let safePct = typeof safeMarginOverride === 'number' ? safeMarginOverride : NaN;
    if (!Number.isFinite(safePct)) {
      try {
        const cached = cachedProfile || JSON.parse(localStorage.getItem('pb_printer_profile_cache') || 'null');
        if (cached && cached.settings && Number.isFinite(Number(cached.settings.safeMargin))) {
          safePct = Number(cached.settings.safeMargin);
        }
      } catch (e) {}
    }
    const scale = (Number.isFinite(safePct) && safePct >= 75 && safePct <= 100) ? safePct / 100 : 0.93;

    const srcAspect = base.width / Math.max(1, base.height);
    const tgtAspect = targetW / Math.max(1, targetH);
    const sameRatio = Math.abs(srcAspect - tgtAspect) <= 0.015;
    if (scale >= 0.999 && sameRatio && base.width === targetW && base.height === targetH) {
      const outUrl = encodeCanvas(base);
      releaseTemp(temp2up);
      return outUrl;
    }

    const maxInnerW = Math.round(targetW * scale);
    const maxInnerH = Math.round(targetH * scale);
    const boxAspect = maxInnerW / Math.max(1, maxInnerH);
    const aspectDiffers = Math.abs(srcAspect - boxAspect) > 0.015;
    let innerW = maxInnerW;
    let innerH = maxInnerH;
    if (aspectDiffers) {
      if (srcAspect > boxAspect) {
        innerW = maxInnerW;
        innerH = Math.max(1, Math.round(maxInnerW / srcAspect));
      } else {
        innerH = maxInnerH;
        innerW = Math.max(1, Math.round(maxInnerH * srcAspect));
      }
    }
    const offX = Math.floor((targetW - innerW) / 2);
    const offY = Math.floor((targetH - innerH) * (aspectDiffers ? 0.45 : 0.40));

    const out = document.createElement('canvas');
    out.width = targetW;
    out.height = targetH;
    const oCtx = out.getContext('2d');
    oCtx.fillStyle = '#ffffff';
    oCtx.fillRect(0, 0, targetW, targetH);

    // Ekstensi warna tepi penuh ke seluruh tepi kertas (tanpa bingkai putih, baik 4R maupun 5R)
    if (offY > 0) oCtx.drawImage(base, 0, 0, base.width, 1, offX, 0, innerW, offY);
    if (offY + innerH < targetH) oCtx.drawImage(base, 0, base.height - 1, base.width, 1, offX, offY + innerH, innerW, targetH - (offY + innerH));
    if (offX > 0) oCtx.drawImage(base, 0, 0, 1, base.height, 0, offY, offX, innerH);
    if (offX + innerW < targetW) oCtx.drawImage(base, base.width - 1, 0, 1, base.height, offX + innerW, offY, targetW - (offX + innerW), innerH);
    if (offX > 0 && offY > 0) oCtx.drawImage(base, 0, 0, 1, 1, 0, 0, offX, offY);
    if (offX + innerW < targetW && offY > 0) oCtx.drawImage(base, base.width - 1, 0, 1, 1, offX + innerW, 0, targetW - (offX + innerW), offY);
    if (offX > 0 && offY + innerH < targetH) oCtx.drawImage(base, 0, base.height - 1, 1, 1, 0, offY + innerH, offX, targetH - (offY + innerH));
    if (offX + innerW < targetW && offY + innerH < targetH) oCtx.drawImage(base, base.width - 1, base.height - 1, 1, 1, offX + innerW, offY + innerH, targetW - (offX + innerW), targetH - (offY + innerH));
    oCtx.drawImage(base, 0, 0, base.width, base.height, offX, offY, innerW, innerH);
    const outUrl = encodeCanvas(out);
    releaseTemp(out);
    releaseTemp(temp2up);
    return outUrl;
  }

  function readLocalPrinterOptions() {
    let savedSettings = {};
    let profCache = cachedProfile || {};
    const evId = resolveClientEventId();
    try { savedSettings = JSON.parse(localStorage.getItem('pb_printer_settings') || '{}'); } catch (e) {}
    try {
      if (!profCache || !profCache.settings) {
        const rawProf = (evId && localStorage.getItem(`pb_printer_profile_cache_${evId}`))
          || localStorage.getItem('pb_printer_profile_cache')
          || '{}';
        profCache = JSON.parse(rawProf);
      }
    } catch (e) {}
    const profSettings = profCache.settings || {};
    const hasLocalPrinter = Boolean(savedSettings && savedSettings.model);
    return {
      printerName: hasLocalPrinter ? savedSettings.model : (profCache.name || ''),
      driverName: hasLocalPrinter ? (savedSettings.driverName || savedSettings.model) : (profCache.driver_name || profCache.driverName || ''),
      mediaType: (savedSettings && savedSettings.mediaType) || profCache.media_type || profCache.mediaType || 'photographic-glossy',
      borderless: savedSettings.borderless !== undefined ? Boolean(savedSettings.borderless) : (profSettings.borderless !== false),
      highDpi: savedSettings.highDpi !== undefined ? Boolean(savedSettings.highDpi) : (profSettings.highDpi !== false)
    };
  }

  async function resolveImageDataUrl(src) {
    if (!src) return null;
    if (String(src).startsWith('data:image/')) return src;
    try {
      const fetchUrl = buildSheetFetchUrl(src);
      let token = null;
      try { token = localStorage.getItem('pb_admin_token'); } catch (e) {}
      const headers = token && String(fetchUrl).startsWith('/api/') ? { Authorization: `Bearer ${token}` } : undefined;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const res = await fetch(fetchUrl, { cache: 'no-store', headers, signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
      if (ct && !ct.startsWith('image/') && !String(src).startsWith('blob:')) {
        return null;
      }
      const blob = await res.blob();
      if (!blob || blob.size === 0 || (blob.type && !blob.type.toLowerCase().startsWith('image/'))) {
        return null;
      }
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' && reader.result.startsWith('data:image/') ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch (e) {
      return null;
    }
  }

  async function isLocalPrintAgentOnline() {
    if (typeof window !== 'undefined' && window.MafazaAndroidBridge && typeof window.MafazaAndroidBridge.printPageWithOptions === 'function') {
      return false;
    }
    try {
      const stCtrl = new AbortController();
      const stTimer = setTimeout(() => stCtrl.abort(), 750);
      const stRes = await fetch('http://127.0.0.1:19899/status', {
        mode: 'cors',
        cache: 'no-store',
        signal: stCtrl.signal
      });
      clearTimeout(stTimer);
      if (!stRes.ok) return false;
      const stJson = await stRes.json().catch(() => null);
      return Boolean(stJson && stJson.ok);
    } catch (e) {
      return false;
    }
  }

  async function tryLocalPrintAgent(payload = {}, opts = {}) {
    if (!opts || !opts.skipStatusCheck) {
      const online = await isLocalPrintAgentOnline();
      if (!online) return { ok: false, reason: 'agent-offline' };
    }

    const defaults = readLocalPrinterOptions();
    const rawPaper = String(payload.paperSize || '4x6');
    const is5r = rawPaper === '5x7' || rawPaper === '5R';
    const body = {
      imageDataUrl: payload.imageDataUrl || '',
      copies: Math.max(1, parseInt(payload.copies, 10) || 1),
      paperSize: rawPaper,
      paperWidthIn: Number(payload.paperWidthIn) || (is5r ? 5 : 4),
      paperHeightIn: Number(payload.paperHeightIn) || (is5r ? 7 : 6),
      orientation: payload.orientation || 'portrait',
      printerName: payload.printerName !== undefined ? payload.printerName : defaults.printerName,
      driverName: payload.driverName !== undefined ? payload.driverName : defaults.driverName,
      mediaType: payload.mediaType !== undefined ? payload.mediaType : defaults.mediaType,
      borderless: payload.borderless !== undefined ? Boolean(payload.borderless) : defaults.borderless,
      highDpi: payload.highDpi !== undefined ? Boolean(payload.highDpi) : defaults.highDpi
    };
    if (!body.imageDataUrl) return { ok: false, reason: 'no-image' };

    try {
      const prCtrl = new AbortController();
      const prTimer = setTimeout(() => prCtrl.abort(), 25000);
      const res = await fetch('http://127.0.0.1:19899/print', {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: prCtrl.signal
      });
      clearTimeout(prTimer);
      if (!res.ok) return { ok: false, reason: 'agent-error' };
      const data = await res.json().catch(() => null);
      if (data && data.ok) {
        return { ok: true, printerName: data.printerName || defaults.printerName || 'Printer Laptop', spoolerId: data.spoolerId || null };
      }
    } catch (e) {}
    return { ok: false, reason: 'agent-timeout' };
  }

  async function printWithLocalAgentFallback({ imageUrl = null, imageDataUrl = null, copies = 1, job = null, toastMessage = null, precheckedAgentOnline = null, onStatus = null } = {}) {
    const emit = (stage, detail) => {
      if (typeof onStatus === 'function') {
        try { onStatus(stage, detail); } catch (_) {}
      }
    };
    const paper = await resolvePaper(job);
    const src = imageDataUrl || ((job && job.sheetUrl) ? job.sheetUrl : imageUrl);
    if (!src) {
      toast('File gambar tidak ditemukan untuk dicetak.', 'error');
      return { mode: 'error', error: 'File gambar tidak ditemukan' };
    }
    const rawPaper = (job && job.paperSize) || ((Math.min(paper.w, paper.h) >= 4.9 && Math.max(paper.w, paper.h) >= 6.9) ? '5x7' : '4x6');
    emit('checking-agent');
    const online = precheckedAgentOnline !== null ? Boolean(precheckedAgentOnline) : await isLocalPrintAgentOnline();
    if (online) {
      emit('preparing-image');
      const resolvedDataUrl = imageDataUrl || await resolveImageDataUrl(src);
      if (resolvedDataUrl) {
        emit('sending-agent');
        const orientation = (job && job.orientation) || 'portrait';
        const agentRes = await tryLocalPrintAgent({
          imageDataUrl: resolvedDataUrl,
          copies,
          paperSize: rawPaper,
          paperWidthIn: (job && job.paperWidthIn) || paper.w,
          paperHeightIn: (job && job.paperHeightIn) || paper.h,
          orientation,
          borderless: (job && job.borderless !== undefined) ? job.borderless : paper.borderless
        }, { skipStatusCheck: true });
        if (agentRes.ok) {
          const paperLabel = rawPaper === '5x7' ? '5R' : (rawPaper === '2x6' ? 'Strip 2×6' : '4R');
          toast(toastMessage || `⚡ ${copies}× ${paperLabel} langsung dicetak via Print Agent (${agentRes.printerName})`);
          emit('agent-sent', { printerName: agentRes.printerName, spoolerId: agentRes.spoolerId });
          return { mode: 'local-agent', printerName: agentRes.printerName, spoolerId: agentRes.spoolerId };
        }
      }
    }

    emit('browser-dialog');
    await printViaBrowser({ imageUrl: imageUrl || imageDataUrl, copies, job });
    return { mode: 'browser' };
  }

  window.pbToast = toast;
  window.pbSmartPrint = smartPrint;
  window.pbPrintViaBrowser = printViaBrowser;
  window.pbIsLocalPrintAgentOnline = isLocalPrintAgentOnline;
  window.pbTryLocalPrintAgent = tryLocalPrintAgent;
  window.pbPrintWithLocalAgentFallback = printWithLocalAgentFallback;
  window.pbResolvePrintPageDimensions = resolvePageDimensions;
  window.pbComposePrintableSheetDataUrl = composePrintableSheetDataUrl;
})();
