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
  async function getProfile() {
    if (cachedProfile) return cachedProfile;
    try {
      const localMode = localStorage.getItem('pb_kiosk_local_mode') === 'true';
      const lsCache = localStorage.getItem('pb_printer_profile_cache');
      if (lsCache) {
        const parsed = JSON.parse(lsCache);
        if (localMode || !navigator.onLine) {
          cachedProfile = parsed;
          return cachedProfile;
        }
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 900);
      const token = localStorage.getItem('pb_admin_token');
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const res = await fetch('/api/printers/profile', { signal: ctrl.signal, headers });
      clearTimeout(timer);
      if (res.ok) {
        cachedProfile = await res.json();
        try { localStorage.setItem('pb_printer_profile_cache', JSON.stringify(cachedProfile)); } catch (e) {}
      }
    } catch (e) {
      try {
        const lsCache = localStorage.getItem('pb_printer_profile_cache');
        if (lsCache) cachedProfile = JSON.parse(lsCache);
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

  // Dialog cetak browser (cadangan). Ukuran & orientasi kertas otomatis mengikuti frame (portrait / landscape) tanpa tepian.
  async function printViaBrowser({ imageUrl, copies = 1, job = null }) {
    const paper = await resolvePaper(job);
    const src = (job && job.sheetUrl)
      ? `${job.sheetUrl}${String(job.sheetUrl).includes('?') ? '&' : '?'}t=${Date.now()}`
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
            window.focus();
            if (window.MafazaAndroidBridge && typeof window.MafazaAndroidBridge.printPageWithOptions === 'function') {
              const androidPaper = (Math.min(page.w, page.h) >= 4.9 && Math.max(page.w, page.h) >= 6.9)
                ? '5x7'
                : (Math.max(page.w, page.h) >= 10 ? 'A4' : '4x6');
              window.MafazaAndroidBridge.printPageWithOptions(androidPaper, Boolean(page.orientation === 'landscape'));
            } else {
              window.print();
            }
            if (job && job.printJobId && navigator.onLine !== false) {
              fetch(`/api/print-jobs/${job.printJobId}/browser-printed`, { method: 'POST' }).catch(() => {});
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
      const startOnce = (w, h) => {
        if (started) return;
        started = true;
        Promise.resolve(runWithDimensions(w, h)).then(resolve, resolve);
      };
      const probe = new Image();
      probe.onload = () => startOnce(probe.naturalWidth, probe.naturalHeight);
      probe.onerror = () => {
        if (started) return;
        started = true;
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

  function composePrintableSheetDataUrl(sourceCanvas, paperSize = '4x6', safeMarginOverride = null) {
    if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return null;
    const rawKey = String(paperSize || '4x6').trim().toLowerCase();
    const is5r = rawKey === '5x7' || rawKey === '5r';
    const is4r = rawKey === '2x6' || rawKey === '4x6' || rawKey === '4r';
    const isStrip = sourceCanvas.width > 0 && sourceCanvas.width * 1.8 <= sourceCanvas.height;

    let base = sourceCanvas;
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
    }

    if (!is5r && !is4r) {
      return base.toDataURL('image/png');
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
      return base.toDataURL('image/png');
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
    const offY = Math.floor((targetH - innerH) * 0.40);

    const out = document.createElement('canvas');
    out.width = targetW;
    out.height = targetH;
    const oCtx = out.getContext('2d');
    oCtx.fillStyle = '#ffffff';
    oCtx.fillRect(0, 0, targetW, targetH);

    // Cek apakah tepi frame polos/seragam: hanya clamp tepi bila seragam atau rasio cocok
    let uniformPerimeter = true;
    try {
      if (aspectDiffers) {
        const bCtx = base.getContext('2d');
        const w = base.width, h = base.height;
        const p0 = bCtx.getImageData(0, 0, 1, 1).data;
        const pts = [
          [w - 1, 0], [0, h - 1], [w - 1, h - 1],
          [Math.floor(w / 2), 0], [Math.floor(w / 2), h - 1],
          [0, Math.floor(h * 0.3)], [w - 1, Math.floor(h * 0.3)],
          [0, Math.floor(h * 0.7)], [w - 1, Math.floor(h * 0.7)]
        ];
        for (let i = 0; i < pts.length; i++) {
          const px = bCtx.getImageData(pts[i][0], pts[i][1], 1, 1).data;
          if (Math.abs(px[0] - p0[0]) > 32 || Math.abs(px[1] - p0[1]) > 32 || Math.abs(px[2] - p0[2]) > 32) {
            uniformPerimeter = false;
            break;
          }
        }
      }
    } catch (e) {}

    if (!aspectDiffers || uniformPerimeter) {
      if (offY > 0) oCtx.drawImage(base, 0, 0, base.width, 1, offX, 0, innerW, offY);
      if (offY + innerH < targetH) oCtx.drawImage(base, 0, base.height - 1, base.width, 1, offX, offY + innerH, innerW, targetH - (offY + innerH));
      if (offX > 0) oCtx.drawImage(base, 0, 0, 1, base.height, 0, offY, offX, innerH);
      if (offX + innerW < targetW) oCtx.drawImage(base, base.width - 1, 0, 1, base.height, offX + innerW, offY, targetW - (offX + innerW), innerH);
      if (offX > 0 && offY > 0) oCtx.drawImage(base, 0, 0, 1, 1, 0, 0, offX, offY);
      if (offX + innerW < targetW && offY > 0) oCtx.drawImage(base, base.width - 1, 0, 1, 1, offX + innerW, 0, targetW - (offX + innerW), offY);
      if (offX > 0 && offY + innerH < targetH) oCtx.drawImage(base, 0, base.height - 1, 1, 1, 0, offY + innerH, offX, targetH - (offY + innerH));
      if (offX + innerW < targetW && offY + innerH < targetH) oCtx.drawImage(base, base.width - 1, base.height - 1, 1, 1, offX + innerW, offY + innerH, targetW - (offX + innerW), targetH - (offY + innerH));
    }
    oCtx.drawImage(base, 0, 0, base.width, base.height, offX, offY, innerW, innerH);
    return out.toDataURL('image/png');
  }

  window.pbToast = toast;
  window.pbSmartPrint = smartPrint;
  window.pbPrintViaBrowser = printViaBrowser;
  window.pbResolvePrintPageDimensions = resolvePageDimensions;
  window.pbComposePrintableSheetDataUrl = composePrintableSheetDataUrl;
})();
