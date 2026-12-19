/**
 * MAFAZA WEBAR LIVING PRINT ENGINE ("Print Bisa Bergerak" - Augmented Reality)
 * ---------------------------------------------------------------------------
 * 100% berbasis browser (tanpa install aplikasi), memakai MindAR + Three.js:
 *  - Auto-compile target gambar (.mind) dari foto cetak & cache otomatis ke server
 *  - Mendukung SEMUA jenis cetakan (Polaroid, Strip 2x6, 4R/5R, Kolase)
 *  - Memutar rekaman Live Photo per-slot di dalam frame statis, atau fallback otomatis
 *    ke Boomerang / Magic Motion jika sesi tidak memiliki klip video live
 *  - Perekam video layar AR built-in (kamera belakang + 3D AR overlay) + share 1-tap ke Sosmed
 */
(function () {
  if (typeof window === 'undefined' || window.MafazaArLivingPrint) return;

  const MINDAR_IMAGE_CDN = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js';
  const MINDAR_THREE_CDN = 'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image-three.prod.js';
  const THREE_CDN = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
  const ZBAR_WASM_CDN = 'https://cdn.jsdelivr.net/npm/@undecaf/zbar-wasm@0.9.15/dist/main.js';
  const JSQR_CDN = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm';

  let cachedCompilerMod = null;
  let cachedThreeMod = null;
  let cachedMindArThreeMod = null;
  let cachedZbarEngine = null; // { scanRGBABuffer, scanner }
  let cachedJsQrFn = null;
  let cachedBarcodeDetector = undefined; // undefined = belum dicek, null = tidak didukung
  let cachedQrEnginePromise = null;
  let stylesInjected = false;

  const sessionMemoryTargetCache = new Map(); // sessionId -> serverUrl
  const sessionMemoryTargetBlobCache = new Map(); // sessionId -> compiled Blob (instan saat bolak-balik foto)
  const qrTokenDataCache = new Map(); // qrToken -> gallery API JSON payload
  const failedQrCooldownMap = new Map(); // qrToken -> timestamp ms

  function ensureStyles() {
    if (stylesInjected || typeof document === 'undefined') return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.id = 'mafaza-ar-living-print-styles';
    style.textContent = `
      #mafazaArOverlay {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        height: 100dvh;
        z-index: 10050;
        background: #0d0907;
        color: #fff;
        font-family: 'Poppins', -apple-system, BlinkMacSystemFont, sans-serif;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        touch-action: manipulation;
        user-select: none;
        -webkit-user-select: none;
      }
      #mafazaArStage {
        position: absolute;
        inset: 0;
        z-index: 1;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: transparent !important;
      }
      /* MindARThree default memasang video z-index: -2 yang tertutup background overlay di iOS WebKit */
      #mafazaArStage video {
        z-index: 1 !important;
        opacity: 1 !important;
        visibility: visible !important;
        display: block !important;
        max-width: none !important;
        max-height: none !important;
        object-fit: cover !important;
        pointer-events: none;
      }
      #mafazaArStage canvas {
        z-index: 2 !important;
        max-width: none !important;
        max-height: none !important;
        pointer-events: none;
      }
      .ar-hud-top {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        z-index: 20;
        padding: max(14px, env(safe-area-inset-top)) 14px 12px 14px;
        background: linear-gradient(180deg, rgba(16, 10, 7, 0.82) 0%, rgba(16, 10, 7, 0.35) 70%, transparent 100%);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .ar-icon-btn {
        width: 42px;
        height: 42px;
        border-radius: 50%;
        border: 1.5px solid rgba(255, 255, 255, 0.28);
        background: rgba(20, 12, 8, 0.68);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        color: #fff;
        font-size: 18px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: transform 0.16s, background 0.16s;
      }
      .ar-icon-btn:active {
        transform: scale(0.92);
      }
      .ar-status-pill {
        flex: 1;
        min-width: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 9px 14px;
        border-radius: 999px;
        background: rgba(20, 12, 8, 0.76);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1.5px solid rgba(255, 255, 255, 0.24);
        font-size: 12.5px;
        font-weight: 700;
        color: #FFFBF5;
        text-align: center;
        line-height: 1.25;
        transition: all 0.25s ease;
      }
      .ar-status-pill.detected {
        background: rgba(24, 128, 86, 0.90);
        border-color: rgba(167, 243, 208, 0.85);
        box-shadow: 0 4px 20px rgba(16, 185, 129, 0.45);
      }
      .ar-status-pill.switching {
        background: rgba(180, 118, 28, 0.92);
        border-color: rgba(253, 230, 138, 0.90);
        box-shadow: 0 4px 20px rgba(212, 167, 84, 0.48);
      }
      .ar-status-pill.recording {
        background: rgba(220, 38, 38, 0.92);
        border-color: rgba(254, 202, 202, 0.9);
        box-shadow: 0 4px 20px rgba(220, 38, 38, 0.5);
      }
      .ar-status-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #FBBF24;
        flex-shrink: 0;
        animation: arPulseDot 1.4s ease-in-out infinite;
      }
      .ar-status-pill.detected .ar-status-dot {
        background: #6EE7B7;
      }
      .ar-status-pill.switching .ar-status-dot {
        background: #FEF3C7;
      }
      .ar-status-pill.recording .ar-status-dot {
        background: #fff;
      }
      @keyframes arPulseDot {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.4; transform: scale(0.75); }
      }

      /* Non-blocking floating tip (kamera tetap 100% bersih full-screen, foto cetak bebas di posisi mana saja!) */
      .ar-scanner-guide {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 158px;
        z-index: 12;
        pointer-events: none;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-end;
        padding: 0 20px;
        transition: opacity 0.25s ease;
      }
      .ar-scanner-guide.hidden {
        opacity: 0;
      }
      .ar-tip-banner {
        background: rgba(20, 12, 8, 0.72);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(255, 214, 112, 0.42);
        color: #FFF7E6;
        padding: 8px 15px;
        border-radius: 14px;
        font-size: 11.5px;
        font-weight: 600;
        text-align: center;
        max-width: 320px;
        line-height: 1.4;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
      }

      /* Bottom Controls HUD */
      .ar-hud-bottom {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 20;
        padding: 14px 18px max(22px, env(safe-area-inset-bottom)) 18px;
        background: linear-gradient(0deg, rgba(16, 10, 7, 0.90) 0%, rgba(16, 10, 7, 0.50) 68%, transparent 100%);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
      }
      .ar-mode-pills {
        display: inline-flex;
        gap: 6px;
        background: rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        padding: 4px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.2);
      }
      .ar-mode-pill {
        border: none;
        background: transparent;
        color: rgba(255, 255, 255, 0.85);
        font-size: 11.5px;
        font-weight: 700;
        padding: 6px 12px;
        border-radius: 999px;
        cursor: pointer;
        transition: all 0.2s;
      }
      .ar-mode-pill.active {
        background: #E6786B;
        color: #fff;
        box-shadow: 0 3px 10px rgba(230, 120, 107, 0.45);
      }
      .ar-controls-row {
        width: 100%;
        max-width: 380px;
        display: grid;
        grid-template-columns: 1fr auto 1fr;
        align-items: center;
        gap: 12px;
      }
      .ar-record-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
      }
      .ar-record-btn {
        width: 74px;
        height: 74px;
        border-radius: 50%;
        border: 4px solid #ffffff;
        background: rgba(255, 255, 255, 0.16);
        padding: 5px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
        transition: transform 0.15s;
      }
      .ar-record-btn:active {
        transform: scale(0.93);
      }
      .ar-record-inner {
        width: 100%;
        height: 100%;
        border-radius: 50%;
        background: #EF4444;
        transition: all 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .ar-record-btn.is-recording {
        border-color: #FCA5A5;
        animation: arRecRing 1.2s ease-in-out infinite;
      }
      .ar-record-btn.is-recording .ar-record-inner {
        width: 28px;
        height: 28px;
        border-radius: 7px;
        background: #EF4444;
      }
      @keyframes arRecRing {
        0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.6); }
        50% { box-shadow: 0 0 0 12px rgba(239, 68, 68, 0); }
      }
      .ar-record-label {
        font-size: 11px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.92);
        text-shadow: 0 1px 4px rgba(0,0,0,0.8);
      }
      .ar-help-pill {
        justify-self: end;
        background: rgba(20, 12, 8, 0.65);
        border: 1.5px solid rgba(255, 255, 255, 0.28);
        color: #fff;
        padding: 9px 13px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }

      /* Loading / Error / Guide / Preview Sheets */
      .ar-center-sheet {
        position: absolute;
        inset: 0;
        z-index: 30;
        background: rgba(18, 11, 8, 0.92);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      .ar-card {
        width: 100%;
        max-width: 400px;
        background: #FFFBF5;
        color: #381E11;
        border-radius: 24px;
        padding: 24px 22px;
        border: 2px solid #EAD8C7;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
        text-align: center;
      }
      .ar-progress-track {
        width: 100%;
        height: 10px;
        border-radius: 999px;
        background: #F3E5D8;
        overflow: hidden;
        margin: 14px 0 8px 0;
      }
      .ar-progress-fill {
        height: 100%;
        width: 8%;
        border-radius: 999px;
        background: linear-gradient(90deg, #E6786B, #D4A754);
        transition: width 0.25s ease;
      }
      .ar-steps-list {
        text-align: left;
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin: 14px 0 18px 0;
      }
      .ar-step-row {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        background: #FDF7F0;
        border: 1.5px solid #EAD8C7;
        border-radius: 14px;
        padding: 10px 12px;
        font-size: 12.5px;
        line-height: 1.45;
        color: #5C3A28;
      }
      .ar-step-num {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: #E6786B;
        color: #fff;
        font-size: 12px;
        font-weight: 800;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .ar-sheet-btn {
        width: 100%;
        padding: 12px 18px;
        border-radius: 999px;
        border: none;
        font-size: 13.5px;
        font-weight: 800;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        transition: transform 0.15s;
      }
      .ar-sheet-btn:active { transform: scale(0.97); }
      .ar-sheet-btn.primary {
        background: #E6786B;
        color: #fff;
        box-shadow: 0 6px 18px rgba(230, 120, 107, 0.35);
      }
      .ar-sheet-btn.teal {
        background: #5F8F8A;
        color: #fff;
        box-shadow: 0 6px 18px rgba(95, 143, 138, 0.28);
      }
      .ar-sheet-btn.secondary {
        background: #F9E9D7;
        color: #7B482E;
        border: 1.5px solid #EAD8C7;
      }
      .ar-preview-video {
        width: 100%;
        max-height: 52vh;
        border-radius: 16px;
        background: #000;
        object-fit: contain;
        margin: 10px 0 14px 0;
        border: 2px solid #EAD8C7;
      }
    `;
    document.head.appendChild(style);
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      if (src instanceof HTMLImageElement && src.complete && src.naturalWidth > 0) {
        return resolve(src);
      }
      if (src instanceof HTMLCanvasElement && src.width > 0) {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src.toDataURL('image/jpeg', 0.9);
        return;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err || new Error('Gagal memuat gambar target AR'));
      img.src = src;
    });
  }

  async function createResizedTargetImage(imgSource, maxSide = null) {
    const img = await loadImageElement(imgSource);
    const w = img.naturalWidth || img.width || 600;
    const h = img.naturalHeight || img.height || 900;
    const maxDim = Math.max(w, h);
    const minDim = Math.min(w, h);
    const aspect = maxDim / Math.max(1, minDim);
    // Target optimal multi-ukuran (4R, 5R, 4x4, Strip 2x6):
    // - 4R/5R: 384x256 / 384x274 sehingga minSide tetap >= 256px (A4 tracking MindAR tajam tanpa upscale blur,
    //   piramida P4 mengenali 5R jarak dekat, sekaligus file .mind ~30% lebih kecil & lebih cepat di HP baru!)
    // - 4x4 Square: 320x320 | Strip 2x6: 160x480
    let targetMax = aspect < 1.15 ? 320 : (aspect > 1.7 ? 480 : 384);
    if (typeof maxSide === 'number' && maxSide > 0) targetMax = maxSide;
    let scale = Math.min(1, targetMax / maxDim);
    const minFloor = aspect > 1.7 ? 160 : 256;
    if (minDim * scale < minFloor && minDim >= minFloor) {
      scale = Math.min(1, Math.min(512 / maxDim, minFloor / minDim));
    }
    const outW = Math.max(120, Math.round(w * scale));
    const outH = Math.max(120, Math.round(h * scale));

    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, outW, outH);

    const resizedImg = await loadImageElement(c.toDataURL('image/jpeg', 0.92));
    return { image: resizedImg, width: outW, height: outH, origWidth: w, origHeight: h };
  }

  async function loadCompilerModule() {
    if (cachedCompilerMod) return cachedCompilerMod;
    cachedCompilerMod = await import(MINDAR_IMAGE_CDN);
    return cachedCompilerMod;
  }

  async function loadArRuntimeModules() {
    if (!cachedThreeMod) {
      cachedThreeMod = await import('three').catch(() => import(THREE_CDN));
    }
    if (!cachedMindArThreeMod) {
      cachedMindArThreeMod = await import('mindar-image-three').catch(() => import(MINDAR_THREE_CDN));
    }
    return { THREE: cachedThreeMod, MindARThree: cachedMindArThreeMod.MindARThree };
  }

  /**
   * Pilih constraint kamera HD 720p (1280×720) — sweet spot matematis MindAR!
   * Kenapa 720p (bukan 1080p dan bukan default 480p):
   *  - Default MindAR (640×480 4:3) di-crop jadi ~295px di layar iPhone -> buram & QR tidak terbaca.
   *  - 1080p (1080×1920) membuat cropSize MindAR melonjak 256 -> 512 (4x lebih berat di GPU) -> loading 92% lama & sulit deteksi!
   *  - 720p (720×1280 16:9) tetap menjaga cropSize MindAR = 256 (loading instan & deteksi cepat),
   *    sekaligus 4x lebih tajam dibanding 480p sehingga kamera jernih & QR cetak mudah terbaca!
   */
  function buildHdCameraConstraints(origConstraints) {
    const baseVideo = (origConstraints && typeof origConstraints.video === 'object' && origConstraints.video)
      ? { ...origConstraints.video }
      : {};
    if (!baseVideo.facingMode && !baseVideo.deviceId) {
      baseVideo.facingMode = { ideal: 'environment' };
    }

    return [
      {
        audio: false,
        video: {
          ...baseVideo,
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        }
      },
      origConstraints || { audio: false, video: { facingMode: 'environment' } }
    ];
  }

  /**
   * Jalankan mindarThree.start() dengan stream kamera HD 720p & continuous autofocus,
   * sekaligus laporkan progres tahap kamera vs mesin AR agar indikator tidak terlihat macet di 92%.
   */
  async function startMindArWithHdCamera(mindarThreeInstance, onPhaseProgress) {
    const md = (typeof navigator !== 'undefined') ? navigator.mediaDevices : null;
    const report = (pct, msg) => {
      if (typeof onPhaseProgress === 'function') {
        try { onPhaseProgress(pct, msg); } catch (e) {}
      }
    };
    if (!md || typeof md.getUserMedia !== 'function') {
      return mindarThreeInstance.start();
    }

    const hadOwn = Object.prototype.hasOwnProperty.call(md, 'getUserMedia');
    const origDesc = hadOwn ? Object.getOwnPropertyDescriptor(md, 'getUserMedia') : null;
    const origGetUserMedia = md.getUserMedia.bind(md);

    const enhancedGetUserMedia = async (constraints) => {
      const candidates = buildHdCameraConstraints(constraints);
      let stream = null;
      let lastErr = null;

      for (const cand of candidates) {
        try {
          stream = await origGetUserMedia(cand);
          if (stream) break;
        } catch (err) {
          lastErr = err;
          // Jika user menolak izin kamera, jangan ulangi prompt
          if (err && /NotAllowedError|Permission|SecurityError/i.test(String(err.name || err.message || ''))) {
            throw err;
          }
        }
      }
      if (!stream) throw (lastErr || new Error('Gagal membuka kamera HD'));

      // Aktifkan autofocus kontinu secara non-blocking agar tidak memperlambat startup kamera
      try {
        const track = stream.getVideoTracks && stream.getVideoTracks()[0];
        if (track && typeof track.applyConstraints === 'function') {
          const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
          const adv = {};
          if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) adv.focusMode = 'continuous';
          if (caps && Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) adv.exposureMode = 'continuous';
          if (caps && Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) adv.whiteBalanceMode = 'continuous';
          if (Object.keys(adv).length > 0) {
            track.applyConstraints({ advanced: [adv] }).catch(() => {});
          }
        }
      } catch (e) {}

      // Kamera sudah aktif -> lanjut inisialisasi WebGL & target .mind
      report(94, 'Menyiapkan mesin pelacak AR...');
      return stream;
    };

    let patched = false;
    try {
      Object.defineProperty(md, 'getUserMedia', {
        configurable: true,
        writable: true,
        value: enhancedGetUserMedia
      });
      patched = true;
    } catch (e) {
      try {
        md.getUserMedia = enhancedGetUserMedia;
        patched = true;
      } catch (e2) {
        patched = false;
      }
    }

    try {
      report(88, 'Meminta izin & menyalakan kamera...');
      const res = await mindarThreeInstance.start();
      report(99, 'Siap! Membuka kamera AR...');
      return res;
    } finally {
      if (patched) {
        try {
          if (hadOwn && origDesc) {
            Object.defineProperty(md, 'getUserMedia', origDesc);
          } else {
            delete md.getUserMedia;
          }
        } catch (e) {
          try { md.getUserMedia = origGetUserMedia; } catch (e2) {}
        }
      }
    }
  }

  /**
   * Pre-warm modul AR (Three.js + MindAR) dan unduh .mind ke RAM secara senyap di latar belakang
   * saat tamu membuka halaman galeri, sehingga di HP baru sekalipun tombol AR langsung terbuka cepat!
   */
  let prewarmStarted = false;
  function prewarm(arTargetUrl, sessionId) {
    if (typeof window === 'undefined') return;
    if (!prewarmStarted) {
      prewarmStarted = true;
      loadArRuntimeModules().catch(() => {});
    }
    if (arTargetUrl && sessionId && !sessionMemoryTargetBlobCache.has(sessionId)) {
      fetch(arTargetUrl)
        .then((res) => (res && res.ok ? res.blob() : null))
        .then((blob) => {
          if (blob && blob.size >= 64) {
            sessionMemoryTargetBlobCache.set(sessionId, blob);
            sessionMemoryTargetCache.set(sessionId, arTargetUrl);
          }
        })
        .catch(() => {});
    }
  }

  /**
   * Muat mesin pembaca QR multi-engine di latar belakang (non-blocking) untuk fitur
   * Auto-Deteksi QR Lintas Event di dalam kamera AR:
   *  1. Native BarcodeDetector (Chrome Android / Desktop)
   *  2. ZBar WebAssembly (@undecaf/zbar-wasm — 1ms/frame, sangat akurat pada QR versi-8 kecil & berlogo Mafaza!)
   *  3. jsQR (backup cepat untuk QR yang sedikit soft/buram)
   */
  function loadQrScannerEngine() {
    if (cachedQrEnginePromise) return cachedQrEnginePromise;
    cachedQrEnginePromise = (async () => {
      if (cachedBarcodeDetector === undefined) {
        cachedBarcodeDetector = null;
        try {
          if (typeof window !== 'undefined' && typeof window.BarcodeDetector === 'function') {
            let supported = true;
            if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
              const fmts = await window.BarcodeDetector.getSupportedFormats();
              supported = Array.isArray(fmts) && fmts.includes('qr_code');
            }
            if (supported) {
              cachedBarcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
            }
          }
        } catch (e) {
          cachedBarcodeDetector = null;
        }
      }

      const loadZbar = (async () => {
        if (cachedZbarEngine) return cachedZbarEngine;
        try {
          const zmod = await import(ZBAR_WASM_CDN);
          if (zmod && zmod.ZBarScanner && typeof zmod.scanRGBABuffer === 'function') {
            const scanner = await zmod.ZBarScanner.create();
            // Hanya aktifkan QR Code agar 3x lebih cepat (~1ms per frame)
            scanner.setConfig(zmod.ZBarSymbolType.ZBAR_NONE, zmod.ZBarConfigType.ZBAR_CFG_ENABLE, 0);
            scanner.setConfig(zmod.ZBarSymbolType.ZBAR_QRCODE, zmod.ZBarConfigType.ZBAR_CFG_ENABLE, 1);
            cachedZbarEngine = { scanRGBABuffer: zmod.scanRGBABuffer, scanner };
          }
        } catch (e) {
          cachedZbarEngine = null;
        }
        return cachedZbarEngine;
      })();

      const loadJsQr = (async () => {
        if (cachedJsQrFn) return cachedJsQrFn;
        try {
          const mod = await import(JSQR_CDN);
          const fn = (mod && (mod.default || mod.jsQR)) || null;
          if (typeof fn === 'function') cachedJsQrFn = fn;
        } catch (e) {
          cachedJsQrFn = null;
        }
        return cachedJsQrFn;
      })();

      await Promise.all([loadZbar, loadJsQr]);

      return {
        barcodeDetector: cachedBarcodeDetector,
        zbar: cachedZbarEngine,
        jsQR: cachedJsQrFn
      };
    })();
    return cachedQrEnginePromise;
  }

  /**
   * Ekstrak token galeri Mafaza dari teks hasil scan QR foto cetak.
   * Mendukung lintas event di sistem Mafaza yang sama (/gallery/g/<token>, /gallery/s/<id>, ?token=<token>)
   * dan mengabaikan QR pihak luar (QRIS, Wi-Fi, Sosmed) serta QR galeri massal event (/gallery/e/...).
   */
  function parseMafazaGalleryTokenFromQr(rawText, currentHost) {
    const str = String(rawText || '').trim();
    if (!str || str.length > 512) return null;

    const hostRef = String(currentHost || (typeof window !== 'undefined' && window.location && window.location.hostname) || '').toLowerCase();

    const extractFromPathAndSearch = (pathname, searchParams) => {
      const p = String(pathname || '');
      // Abaikan QR galeri massal seluruh event (/gallery/e/...) karena tidak mewakili 1 foto cetak spesifik
      if (/\/gallery\/(?:e|event)\//i.test(p)) return null;

      const guestMatch = p.match(/\/gallery\/g\/([A-Za-z0-9_-]{4,128})/i);
      if (guestMatch && guestMatch[1]) {
        return { token: guestMatch[1], kind: 'guest' };
      }
      const sessMatch = p.match(/\/gallery\/s\/([A-Za-z0-9_-]{4,128})/i);
      if (sessMatch && sessMatch[1]) {
        return { token: sessMatch[1], kind: 'session' };
      }
      if (/\/gallery(?:\.html)?$/i.test(p) && searchParams) {
        const qp = searchParams.get('token');
        if (qp && /^[A-Za-z0-9_-]{4,128}$/.test(qp) && !qp.startsWith('event_')) {
          return { token: qp, kind: 'guest' };
        }
      }
      return null;
    };

    // 1. URL lengkap (https://mafaza.galipatsistem.com/gallery/g/gst_...)
    if (/^https?:\/\//i.test(str)) {
      try {
        const u = new URL(str);
        const extracted = extractFromPathAndSearch(u.pathname, u.searchParams);
        if (!extracted) return null;
        const sameHost = hostRef && u.hostname.toLowerCase() === hostRef;
        const isMafazaPrefix = /^(?:gst_|sess_|session_)/i.test(extracted.token);
        if (!sameHost && !isMafazaPrefix) return null;
        return extracted;
      } catch (e) {
        return null;
      }
    }

    // 2. Path relatif (/gallery/g/gst_...)
    if (str.startsWith('/')) {
      try {
        const u = new URL(str, 'https://mafaza.local');
        return extractFromPathAndSearch(u.pathname, u.searchParams);
      } catch (e) {
        return null;
      }
    }

    // 3. Token Mafaza langsung (gst_...)
    if (/^gst_[a-f0-9]{16,64}$/i.test(str)) {
      return { token: str, kind: 'guest' };
    }

    return null;
  }

  /**
   * Ubah payload JSON dari GET /api/gallery/g/:token menjadi opsi lengkap openSessionAr()
   * agar bisa langsung menghidupkan Foto Cetak B (termasuk dari event yang berbeda!).
   */
  function buildArOptionsFromGalleryPayload(data, qrToken, baseOptions) {
    const sessions = Array.isArray(data && data.sessions) ? data.sessions : [];
    const chosen = sessions.find((s) => Array.isArray(s.media) && s.media.some((m) => m.type === 'final_photo'))
      || sessions.find((s) => Array.isArray(s.media) && s.media.length > 0);
    if (!chosen) return null;

    const media = Array.isArray(chosen.media) ? chosen.media : [];
    const genuineFinal = media.find((m) => m.type === 'final_photo');
    const finalPhoto = genuineFinal || media[0];
    const rawCaptures = media.filter((m) => m.type === 'raw_capture');
    const liveClips = media.filter((m) => m.type === 'live_clip');
    const boomerangAsset = media.find((m) => m.type === 'boomerang');
    const livePhotoAsset = media.find((m) => m.type === 'live_photo');
    const finalSrc = finalPhoto && finalPhoto.filePath;
    if (!finalSrc || /\.(mp4|webm|mov)$/i.test(finalSrc)) return null;

    const genuineLiveClip = liveClips.length > 0 ? liveClips[0].filePath : null;
    const mainLiveVideoSrc = genuineLiveClip
      || ((livePhotoAsset && livePhotoAsset.filePath && (!boomerangAsset || livePhotoAsset.filePath !== boomerangAsset.filePath))
        ? livePhotoAsset.filePath
        : null)
      || null;

    const poseImages = rawCaptures.map((r) => r.filePath).filter(Boolean);
    if (poseImages.length === 0) poseImages.push(finalSrc);

    const gp = (data && data.guestPass) || {};
    const nextEventName = gp.eventName || (baseOptions && baseOptions.eventName) || 'Mafaza Photobooth';
    const nextTemplate = chosen.template || gp.template || null;
    const nextEventTemplates = Array.isArray(data && data.eventTemplates)
      ? data.eventTemplates
      : (Array.isArray(gp.eventTemplates) ? gp.eventTemplates : []);

    return {
      sessionId: chosen.id || '',
      stillSrc: finalSrc,
      arTargetUrl: chosen.arTargetUrl || null,
      poseImages,
      liveClips,
      mainLiveVideoSrc,
      boomerangSrc: (boomerangAsset && boomerangAsset.filePath) || null,
      template: nextTemplate,
      eventTemplates: nextEventTemplates,
      eventName: nextEventName,
      activeQrToken: qrToken || gp.token || '',
      switchedFromQr: true,
      onDownloadFile: baseOptions ? baseOptions.onDownloadFile : null,
      onShareBlob: baseOptions ? baseOptions.onShareBlob : null,
      onToast: baseOptions ? baseOptions.onToast : null,
      onTargetCached: (newUrl) => {
        if (newUrl) chosen.arTargetUrl = newUrl;
        if (baseOptions && typeof baseOptions.onTargetCached === 'function') {
          baseOptions.onTargetCached(newUrl);
        }
      }
    };
  }

  /**
   * Compile sebuah foto cetak (URL, Image, atau Canvas) menjadi file biner .mind (Blob)
   * Bisa dipanggil di Kiosk (background) maupun di browser tamu (on-demand).
   */
  async function compileTargetFromImageSource(imgSource, onProgress) {
    const mod = await loadCompilerModule();
    const Compiler = mod.Compiler || (window.MINDAR && window.MINDAR.IMAGE && window.MINDAR.IMAGE.Compiler);
    if (!Compiler) throw new Error('Engine compiler AR tidak tersedia.');
    const { image, origWidth, origHeight } = await createResizedTargetImage(imgSource);
    const compiler = new Compiler();
    await compiler.compileImageTargets([image], (progress) => {
      if (typeof onProgress === 'function') {
        try { onProgress(Math.max(0, Math.min(100, Number(progress) || 0))); } catch (e) {}
      }
    });
    const buffer = await compiler.exportData();
    const blob = new Blob([buffer], { type: 'application/octet-stream' });
    return { blob, width: origWidth, height: origHeight };
  }

  async function uploadCompiledTargetToServer(sessionId, blob, force = false) {
    if (!sessionId || !blob || blob.size < 64) return null;
    try {
      const fd = new FormData();
      fd.append('arTarget', blob, `target_${sessionId}.mind`);
      const qs = force ? '?force=1' : '';
      const res = await fetch(`/api/gallery/s/${encodeURIComponent(sessionId)}/ar-target${qs}`, {
        method: 'POST',
        body: fd
      });
      if (!res.ok) return null;
      const data = await res.json();
      return (data && data.arTargetUrl) || null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Pastikan template frame yang dipakai untuk mask/slot AR SELALU cocok orientasinya dengan foto cetak (Potret vs Lanskap).
   * Jika template sesi tidak cocok (mis. sesi di-reframe dari Lanskap ke Potret atau template_id kosong),
   * otomatis cari template berorientasi sama dari daftar template acara!
   */
  function resolveOrientationMatchedTemplate(template, eventTemplates, stillW, stillH) {
    const sAspect = (stillW || 1000) / Math.max(1, stillH || 1500);
    const isSameOrientation = (tpl) => {
      if (!tpl) return false;
      const tw = Number(tpl.width) || 0;
      const th = Number(tpl.height) || 0;
      const orient = String(tpl.orientation || '').toLowerCase();
      if (tw > 0 && th > 0) {
        const tAspect = tw / th;
        if ((sAspect < 0.95 && tAspect > 1.05) || (sAspect > 1.05 && tAspect < 0.95)) return false;
        return true;
      }
      if (sAspect < 0.95 && orient === 'landscape') return false;
      if (sAspect > 1.05 && (orient === 'portrait' || orient === 'strip')) return false;
      return true;
    };

    if (template && isSameOrientation(template)) {
      return template;
    }

    if (Array.isArray(eventTemplates) && eventTemplates.length > 0) {
      const matching = eventTemplates.filter((t) => t && t.imageUrl && isSameOrientation(t));
      if (matching.length > 0) {
        matching.sort((a, b) => {
          const aAsp = (Number(a.width) || 1200) / Math.max(1, Number(a.height) || 1800);
          const bAsp = (Number(b.width) || 1200) / Math.max(1, Number(b.height) || 1800);
          return Math.abs(aAsp - sAspect) - Math.abs(bAsp - sAspect);
        });
        return matching[0];
      }
    }
    return null;
  }

  function buildKeyedFrameCanvas(template, stillImg) {
    return new Promise((resolve) => {
      if (!template || !template.imageUrl) return resolve(null);
      const tImg = new Image();
      tImg.crossOrigin = 'anonymous';
      tImg.onload = () => {
        try {
          const sW = stillImg.naturalWidth || template.width || 1024;
          const sH = stillImg.naturalHeight || template.height || 1536;
          const sAspect = sW / sH;
          const tAspect = (tImg.naturalWidth && tImg.naturalHeight) ? (tImg.naturalWidth / tImg.naturalHeight) : sAspect;
          if ((sAspect < 0.95 && tAspect > 1.05) || (sAspect > 1.05 && tAspect < 0.95)) {
            return resolve(null);
          }

          const maxDim = 960;
          const scale = Math.min(1, maxDim / Math.max(sW, sH));
          const cW = Math.max(200, Math.round(sW * scale));
          const cH = Math.max(200, Math.round(sH * scale));

          const c = document.createElement('canvas');
          c.width = cW;
          c.height = cH;
          const ctx = c.getContext('2d');
          ctx.drawImage(tImg, 0, 0, cW, cH);

          const isGreenPx = (r, g, b, a) => a >= 50 && ((g >= 140 && r <= 120 && b <= 120) || (g >= 110 && (g - r) >= 28 && (g - b) >= 28));
          const shouldRunChroma = Boolean(template.chromaKey || /\.svg(\?|$)/i.test(template.imageUrl || ''));
          const imgData = ctx.getImageData(0, 0, cW, cH);
          const d = imgData.data;

          const normSlots = normalizeSlotsForCanvas(template, cW, cH);
          for (const slot of normSlots) {
            const sx0 = Math.max(0, Math.floor(slot.x));
            const ex0 = Math.min(cW, Math.ceil(slot.x + slot.width));
            const sy0 = Math.max(0, Math.floor(slot.y));
            const ey0 = Math.min(cH, Math.ceil(slot.y + slot.height));

            let sampled = 0, transCount = 0, greenCount = 0;
            for (let y = sy0; y < ey0; y += 4) {
              for (let x = sx0; x < ex0; x += 4) {
                const idx = (y * cW + x) * 4;
                sampled++;
                if (d[idx + 3] < 50) transCount++;
                else if (shouldRunChroma && isGreenPx(d[idx], d[idx + 1], d[idx + 2], d[idx + 3])) greenCount++;
              }
            }

            if (shouldRunChroma) {
              for (let y = sy0; y < ey0; y++) {
                for (let x = sx0; x < ex0; x++) {
                  const idx = (y * cW + x) * 4;
                  if (isGreenPx(d[idx], d[idx + 1], d[idx + 2], d[idx + 3])) d[idx + 3] = 0;
                }
              }
            }

            // Jika frame berformat JPG/PNG solid tanpa transparansi di lubang slot, lubangi warna placeholder-nya
            if (sampled > 0 && (transCount / sampled) < 0.05 && (!shouldRunChroma || (greenCount / sampled) < 0.05)) {
              const cx = Math.min(cW - 1, Math.max(0, Math.floor(slot.x + slot.width / 2)));
              const cy = Math.min(cH - 1, Math.max(0, Math.floor(slot.y + slot.height / 2)));
              const cIdx = (cy * cW + cx) * 4;
              const bgR = d[cIdx], bgG = d[cIdx + 1], bgB = d[cIdx + 2];
              let matchCount = 0;
              for (let y = sy0; y < ey0; y += 4) {
                for (let x = sx0; x < ex0; x += 4) {
                  const idx = (y * cW + x) * 4;
                  if (Math.abs(d[idx] - bgR) + Math.abs(d[idx + 1] - bgG) + Math.abs(d[idx + 2] - bgB) <= 45) matchCount++;
                }
              }
              if ((matchCount / sampled) >= 0.35) {
                for (let y = sy0; y < ey0; y++) {
                  for (let x = sx0; x < ex0; x++) {
                    const idx = (y * cW + x) * 4;
                    const diff = Math.abs(d[idx] - bgR) + Math.abs(d[idx + 1] - bgG) + Math.abs(d[idx + 2] - bgB);
                    if (diff <= 45) d[idx + 3] = 0;
                    else if (diff <= 68) d[idx + 3] = Math.round(d[idx + 3] * ((diff - 45) / 23));
                  }
                }
              }
            }
          }
          // Validasi: pastikan lubang slot foto benar-benar transparan (>=15%) sebelum dipakai sebagai mask destination-out
          // agar template JPG solid yang gagal dilubangi tidak menghapus video menjadi tak terlihat!
          let totalSlotSamples = 0;
          let totalSlotTransparent = 0;
          for (const slot of normSlots) {
            const sx0 = Math.max(0, Math.floor(slot.x));
            const ex0 = Math.min(cW, Math.ceil(slot.x + slot.width));
            const sy0 = Math.max(0, Math.floor(slot.y));
            const ey0 = Math.min(cH, Math.ceil(slot.y + slot.height));
            for (let y = sy0; y < ey0; y += 4) {
              for (let x = sx0; x < ex0; x += 4) {
                totalSlotSamples++;
                if (d[(y * cW + x) * 4 + 3] < 128) totalSlotTransparent++;
              }
            }
          }
          if (totalSlotSamples > 0 && (totalSlotTransparent / totalSlotSamples) < 0.15) {
            return resolve(null);
          }

          ctx.putImageData(imgData, 0, 0);
          resolve(c);
        } catch (e) {
          resolve(null);
        }
      };
      tImg.onerror = () => resolve(null);
      tImg.src = template.imageUrl;
    });
  }

  function normalizeSlotsForCanvas(template, targetW, targetH) {
    let validTemplate = template;
    if (validTemplate && validTemplate.width && validTemplate.height) {
      const sAspect = targetW / Math.max(1, targetH);
      const tAspect = validTemplate.width / Math.max(1, validTemplate.height);
      if ((sAspect < 0.95 && tAspect > 1.05) || (sAspect > 1.05 && tAspect < 0.95)) {
        validTemplate = null;
      }
    }
    const rawSlots = (validTemplate && Array.isArray(validTemplate.slots) && validTemplate.slots.length > 0) ? validTemplate.slots : [];
    if (rawSlots.length === 0) {
      return [{
        id: 'slot_1',
        pose_index: 1,
        x: Math.round(targetW * 0.06),
        y: Math.round(targetH * 0.10),
        width: Math.round(targetW * 0.88),
        height: Math.round(targetH * 0.78)
      }];
    }
    const refW = (validTemplate && validTemplate.width) ? validTemplate.width : targetW;
    const refH = (validTemplate && validTemplate.height) ? validTemplate.height : targetH;
    const scaleX = refW ? (targetW / refW) : 1;
    const scaleY = refH ? (targetH / refH) : 1;
    return rawSlots.map((s) => ({
      ...s,
      x: Math.round((s.x || 0) * scaleX),
      y: Math.round((s.y || 0) * scaleY),
      width: Math.round((s.width || 100) * scaleX),
      height: Math.round((s.height || 100) * scaleY)
    }));
  }

  let activeInstance = null;

  async function closeActiveAr() {
    if (!activeInstance) return;
    const inst = activeInstance;
    activeInstance = null;
    try { inst.cleanup(); } catch (e) {}
  }

  async function openSessionAr(options = {}) {
    ensureStyles();
    await closeActiveAr();

    const {
      sessionId = '',
      stillSrc = '',
      arTargetUrl = null,
      poseImages = [],
      liveClips = [],
      mainLiveVideoSrc = null,
      boomerangSrc = null,
      template = null,
      eventTemplates = [],
      eventName = 'Mafaza Photobooth',
      activeQrToken = '',
      switchedFromQr = false,
      forceRecompileTarget = false,
      _retriedOrientation = false,
      onDownloadFile = null,
      onShareBlob = null,
      onToast = null,
      onTargetCached = null
    } = options;

    if (!stillSrc) {
      if (onToast) onToast('Foto cetak belum tersedia untuk mode AR.');
      return;
    }

    const notify = (msg) => {
      if (typeof onToast === 'function') onToast(msg);
    };

    const safeEscHtml = (str) => String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const activeQrTokens = new Set([activeQrToken, sessionId].filter(Boolean));
    const hasLiveVideos = Boolean((Array.isArray(liveClips) && liveClips.length > 0) || mainLiveVideoSrc);
    const hasBoomerang = Boolean(boomerangSrc || (Array.isArray(poseImages) && poseImages.length >= 2));
    let activeArMode = hasLiveVideos ? 'live' : (hasBoomerang ? 'boomerang' : 'motion');

    // Create fullscreen overlay immediately inside user gesture
    const overlay = document.createElement('div');
    overlay.id = 'mafazaArOverlay';
    overlay.innerHTML = `
      <div id="mafazaArStage"></div>

      <div class="ar-hud-top">
        <button type="button" class="ar-icon-btn" id="arBtnClose" aria-label="Tutup Kamera AR" title="Tutup">✕</button>
        <div class="ar-status-pill" id="arStatusPill">
          <span class="ar-status-dot"></span>
          <span id="arStatusText">${switchedFromQr ? `Menyiapkan ${safeEscHtml(eventName)}...` : 'Menyiapkan kamera AR...'}</span>
        </div>
        <button type="button" class="ar-icon-btn" id="arBtnGuideTop" aria-label="Panduan" title="Cara Pakai">?</button>
      </div>

      <div class="ar-scanner-guide hidden" id="arScannerGuide">
        <div class="ar-tip-banner" id="arTipBanner" style="display: none;">
          💡 <strong>Tips:</strong> Miringkan sedikit kertas foto agar tidak silau. Mau scan foto cetak lain? Dekatkan sudut QR-nya sebentar agar otomatis terdeteksi!
        </div>
      </div>

      <div class="ar-hud-bottom" id="arHudBottom" style="display: none;">
        ${(hasLiveVideos && hasBoomerang) ? `
          <div class="ar-mode-pills" id="arModePills">
            <button type="button" class="ar-mode-pill ${activeArMode === 'live' ? 'active' : ''}" data-armode="live">⚡ Live Video</button>
            <button type="button" class="ar-mode-pill ${activeArMode === 'boomerang' ? 'active' : ''}" data-armode="boomerang">🎬 Boomerang</button>
          </div>
        ` : ''}
        <div class="ar-controls-row">
          <div aria-hidden="true"></div>
          <div class="ar-record-wrap">
            <button type="button" class="ar-record-btn" id="arBtnRecord" aria-label="Rekam Video AR">
              <span class="ar-record-inner"></span>
            </button>
            <span class="ar-record-label" id="arRecordLabel">Rekam Video</span>
          </div>
          <button type="button" class="ar-help-pill" id="arBtnGuideBottom">💡 Cara Pakai</button>
        </div>
      </div>

      <!-- Loading Sheet -->
      <div class="ar-center-sheet" id="arLoadingSheet">
        <div class="ar-card">
          <div style="font-size: 42px; margin-bottom: 6px;">✨</div>
          <h3 style="font-size: 19px; font-weight: 800; color: #7B482E; margin-bottom: 6px;">${switchedFromQr ? 'Foto Cetak Baru Terdeteksi!' : 'Menghidupkan Foto Cetak...'}</h3>
          <p id="arLoadingMsg" style="font-size: 13px; color: #8C7569; line-height: 1.45;">
            ${switchedFromQr ? `Menyiapkan foto cetak dari <strong>${safeEscHtml(eventName)}</strong> agar langsung hidup di kamera Anda...` : 'Sedang mengenali detail foto cetak Anda agar bisa bergerak otomatis di kamera HP.'}
          </p>
          <div class="ar-progress-track">
            <div class="ar-progress-fill" id="arLoadingBar"></div>
          </div>
          <div id="arLoadingPct" style="font-size: 11.5px; font-weight: 700; color: #7B482E;">Menyiapkan...</div>
          <button type="button" class="ar-sheet-btn secondary" id="arBtnCancelLoad" style="margin-top: 16px;">Batal</button>
        </div>
      </div>

      <!-- 3-Step Guide Modal -->
      <div class="ar-center-sheet" id="arGuideSheet" style="display: none;">
        <div class="ar-card">
          <div style="font-size: 38px; margin-bottom: 4px;">🪄</div>
          <h3 style="font-size: 19px; font-weight: 800; color: #7B482E; margin-bottom: 4px;">Cara Membuat Foto Bergerak</h3>
          <p style="font-size: 12.5px; color: #8C7569; margin-bottom: 10px;">Cukup 3 langkah mudah tanpa install aplikasi!</p>
          <div class="ar-steps-list">
            <div class="ar-step-row">
              <span class="ar-step-num">1</span>
              <div><strong>Pegang atau letakkan hasil cetak</strong> di tempat yang terang dan tidak silau pantulan lampu.</div>
            </div>
            <div class="ar-step-row">
              <span class="ar-step-num">2</span>
              <div><strong>Arahkan kamera HP ke foto cetak</strong> dari jarak &amp; sudut mana saja — foto langsung hidup! Tekan tombol merah (🔴) untuk merekam &amp; share.</div>
            </div>
            <div class="ar-step-row">
              <span class="ar-step-num">3</span>
              <div><strong>Mau scan foto cetak Mafaza lain (termasuk beda event)?</strong> Cukup dekatkan sudut QR foto cetak tersebut sebentar (±10–15 cm) — kamera otomatis berpindah!</div>
            </div>
          </div>
          <button type="button" class="ar-sheet-btn primary" id="arBtnCloseGuide">👍 Mengerti, Mulai Scan!</button>
        </div>
      </div>

      <!-- Error / Permission Sheet -->
      <div class="ar-center-sheet" id="arErrorSheet" style="display: none;">
        <div class="ar-card">
          <div style="font-size: 42px; margin-bottom: 6px;">📷</div>
          <h3 id="arErrorTitle" style="font-size: 19px; font-weight: 800; color: #7B482E; margin-bottom: 8px;">Kamera Belum Dapat Dibuka</h3>
          <p id="arErrorDesc" style="font-size: 13px; color: #8C7569; line-height: 1.5; margin-bottom: 18px;"></p>
          <div style="display: flex; flex-direction: column; gap: 10px;">
            <button type="button" class="ar-sheet-btn primary" id="arBtnRetry">🔄 Coba Lagi</button>
            <button type="button" class="ar-sheet-btn secondary" id="arBtnErrorClose">Kembali ke Galeri</button>
          </div>
        </div>
      </div>

      <!-- Recorded Video Preview & Share Sheet -->
      <div class="ar-center-sheet" id="arPreviewSheet" style="display: none;">
        <div class="ar-card" style="max-width: 420px;">
          <div style="font-size: 13px; font-weight: 800; color: #16A34A; margin-bottom: 2px;">✅ Rekaman AR Siap Dibagikan!</div>
          <h3 style="font-size: 18px; font-weight: 800; color: #7B482E; margin-bottom: 4px;">Hasil Video Foto Bergerak</h3>
          <video id="arRecordedVideo" class="ar-preview-video" playsinline autoplay loop muted controls></video>
          <div style="display: flex; flex-direction: column; gap: 9px;">
            <button type="button" class="ar-sheet-btn primary" id="arBtnShareRec">📲 Bagikan ke IG Story / TikTok / WA</button>
            <button type="button" class="ar-sheet-btn teal" id="arBtnDownloadRec">⬇️ Simpan ke Galeri HP</button>
            <button type="button" class="ar-sheet-btn secondary" id="arBtnRecordAgain">🔄 Rekam Ulang</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    // State handles for clean teardown
    let destroyed = false;
    let mindarThree = null;
    let isTargetDetected = false;
    let targetFadeOpacity = 0;
    let glareTipTimer = null;
    let qrScanStartTimer = null;
    let qrScanInterval = null;
    let qrScanBusy = false;
    let isSwitchingQr = false;
    let isRecording = false;
    let mediaRecorder = null;
    let recordChunks = [];
    let recordStartTime = 0;
    let recordTimerInterval = null;
    let recordCanvas = null;
    let recordCtx = null;
    let recordedBlob = null;
    let recordedBlobUrl = null;
    let recordedMime = 'video/mp4';
    let createdTargetBlobUrl = null;
    const ownedVideos = [];

    // Buat elemen <video> ringan TANPA mengunduh 4-8 MB MP4 sebelum kamera menyala!
    // Video baru mulai diunduh & diputar begitu kamera AR selesai menyala agar startup di HP baru tetap instan!
    let videosActivated = false;
    function createDeferredVideo(src) {
      const v = document.createElement('video');
      v.dataset.deferredSrc = src;
      v.crossOrigin = 'anonymous';
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.setAttribute('muted', '');
      v.setAttribute('autoplay', '');
      v.defaultMuted = true;
      v.muted = true;
      v.loop = true;
      v.preload = 'none';
      v.style.position = 'fixed';
      v.style.width = '1px';
      v.style.height = '1px';
      v.style.opacity = '0.001';
      v.style.pointerEvents = 'none';
      document.body.appendChild(v);
      ownedVideos.push(v);
      return v;
    }

    function activateSessionVideos() {
      if (destroyed) return;
      videosActivated = true;
      ownedVideos.forEach((v) => {
        try {
          if (!v.getAttribute('src') && v.dataset.deferredSrc) {
            v.preload = 'auto';
            v.src = v.dataset.deferredSrc;
          }
          const p = v.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (e) {}
      });
    }

    const slotVideoMap = new Map(); // poseNum -> video
    if (Array.isArray(liveClips)) {
      liveClips.forEach((c, idx) => {
        if (c && c.filePath) {
          const m = String(c.variant || '').match(/(\d+)/);
          const pNum = m ? parseInt(m[1], 10) : (idx + 1);
          slotVideoMap.set(pNum, createDeferredVideo(c.filePath));
        }
      });
    }
    const fallbackMainVideo = mainLiveVideoSrc ? createDeferredVideo(mainLiveVideoSrc) : null;
    const preRenderedBoomerangVideo = boomerangSrc ? createDeferredVideo(boomerangSrc) : null;

    // UI references
    const stageEl = overlay.querySelector('#mafazaArStage');
    const statusPill = overlay.querySelector('#arStatusPill');
    const statusText = overlay.querySelector('#arStatusText');
    const scannerGuide = overlay.querySelector('#arScannerGuide');
    const tipBanner = overlay.querySelector('#arTipBanner');
    const hudBottom = overlay.querySelector('#arHudBottom');
    const loadingSheet = overlay.querySelector('#arLoadingSheet');
    const loadingMsg = overlay.querySelector('#arLoadingMsg');
    const loadingBar = overlay.querySelector('#arLoadingBar');
    const loadingPct = overlay.querySelector('#arLoadingPct');
    const guideSheet = overlay.querySelector('#arGuideSheet');
    const errorSheet = overlay.querySelector('#arErrorSheet');
    const errorTitle = overlay.querySelector('#arErrorTitle');
    const errorDesc = overlay.querySelector('#arErrorDesc');
    const previewSheet = overlay.querySelector('#arPreviewSheet');
    const recordedVideoEl = overlay.querySelector('#arRecordedVideo');
    const btnRecord = overlay.querySelector('#arBtnRecord');
    const recordLabel = overlay.querySelector('#arRecordLabel');

    function setLoadingProgress(pct, msg) {
      if (loadingBar) loadingBar.style.width = `${Math.max(8, Math.min(100, pct))}%`;
      if (loadingPct) loadingPct.textContent = `${Math.round(pct)}%`;
      if (msg && loadingMsg) loadingMsg.textContent = msg;
    }

    function showError(title, desc) {
      if (loadingSheet) loadingSheet.style.display = 'none';
      if (scannerGuide) scannerGuide.classList.add('hidden');
      if (hudBottom) hudBottom.style.display = 'none';
      if (errorTitle) errorTitle.textContent = title;
      if (errorDesc) errorDesc.textContent = desc;
      if (errorSheet) errorSheet.style.display = 'flex';
    }

    function stopGlareTimer() {
      if (glareTipTimer) {
        clearTimeout(glareTipTimer);
        glareTipTimer = null;
      }
    }

    function startGlareTimer() {
      stopGlareTimer();
      if (tipBanner) {
        tipBanner.style.display = 'none';
      }
      glareTipTimer = setTimeout(() => {
        if (!destroyed && !isTargetDetected && !isSwitchingQr && tipBanner) {
          tipBanner.innerHTML = '💡 <strong>Tips:</strong> Miringkan sedikit kertas agar tidak silau. Mau scan foto cetak lain? Dekatkan sudut QR-nya (±10 cm) agar otomatis pindah!';
          tipBanner.style.display = 'block';
        }
      }, 4200);
    }

    let onWinResize = null;
    function cleanup() {
      destroyed = true;
      stopGlareTimer();
      if (qrScanStartTimer) {
        clearTimeout(qrScanStartTimer);
        qrScanStartTimer = null;
      }
      if (qrScanInterval) {
        clearInterval(qrScanInterval);
        qrScanInterval = null;
      }
      if (onWinResize) {
        window.removeEventListener('resize', onWinResize);
        window.removeEventListener('orientationchange', onWinResize);
      }
      if (recordTimerInterval) {
        clearInterval(recordTimerInterval);
        recordTimerInterval = null;
      }
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch (e) {}
      }
      if (mindarThree) {
        try {
          if (mindarThree.renderer) mindarThree.renderer.setAnimationLoop(null);
          mindarThree.stop();
        } catch (e) {}
        try {
          if (mindarThree.video && mindarThree.video.srcObject) {
            mindarThree.video.srcObject.getTracks().forEach((t) => {
              try { t.stop(); } catch (e) {}
            });
          }
        } catch (e) {}
        mindarThree = null;
      }
      ownedVideos.forEach((v) => {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
          v.remove();
        } catch (e) {}
      });
      if (createdTargetBlobUrl) {
        try { URL.revokeObjectURL(createdTargetBlobUrl); } catch (e) {}
        createdTargetBlobUrl = null;
      }
      if (recordedBlobUrl) {
        try { URL.revokeObjectURL(recordedBlobUrl); } catch (e) {}
        recordedBlobUrl = null;
      }
      try { overlay.remove(); } catch (e) {}
      document.body.style.overflow = '';
    }

    activeInstance = { cleanup };

    // Wire UI buttons
    const handleClose = () => closeActiveAr();
    overlay.querySelector('#arBtnClose').onclick = handleClose;
    overlay.querySelector('#arBtnCancelLoad').onclick = handleClose;
    overlay.querySelector('#arBtnErrorClose').onclick = handleClose;
    overlay.querySelector('#arBtnGuideTop').onclick = () => { guideSheet.style.display = 'flex'; };
    overlay.querySelector('#arBtnGuideBottom').onclick = () => { guideSheet.style.display = 'flex'; };
    overlay.querySelector('#arBtnCloseGuide').onclick = () => { guideSheet.style.display = 'none'; };
    overlay.querySelector('#arBtnRetry').onclick = () => {
      openSessionAr(options);
    };

    // Mode switcher inside AR (Live Video vs Boomerang)
    overlay.querySelectorAll('.ar-mode-pill').forEach((btn) => {
      btn.onclick = () => {
        const nextMode = btn.getAttribute('data-armode');
        if (!nextMode) return;
        activeArMode = nextMode;
        overlay.querySelectorAll('.ar-mode-pill').forEach((b) => b.classList.toggle('active', b === btn));
        ownedVideos.forEach((v) => {
          try { v.play().catch(() => {}); } catch (e) {}
        });
      };
    });

    // Ensure camera / secure context availability check
    const isLocalhost = /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);
    if (!window.isSecureContext && !isLocalhost) {
      showError(
        'Memerlukan Koneksi Aman (HTTPS)',
        'Browser HP membutuhkan alamat HTTPS agar kamera AR bisa menyala. Pastikan Anda membuka link resmi dari QR Code acara.'
      );
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showError(
        'Browser Belum Mendukung Kamera AR',
        'Silakan buka link galeri ini menggunakan Safari (iPhone) atau Google Chrome (Android) agar kamera AR dapat digunakan.'
      );
      return;
    }

    // Mulai unduh modul Three.js + MindAR Three secara paralel sejak awal (JANGAN unduh zbar.wasm/jsQR sebelum kamera menyala!)
    const runtimeModsPromise = loadArRuntimeModules();

    // Load still photo + frame overlay in parallel while resolving .mind target into RAM Blob!
    setLoadingProgress(18, switchedFromQr ? `Memuat foto dari ${eventName}...` : 'Memuat foto cetak & mesin AR...');
    let stillImg;
    try {
      stillImg = await loadImageElement(stillSrc);
    } catch (e) {
      showError('Gagal Memuat Foto', 'Foto cetak tidak dapat dimuat. Periksa koneksi internet Anda lalu coba lagi.');
      return;
    }
    if (destroyed) return;

    const natW = stillImg.naturalWidth || 1000;
    const natH = stillImg.naturalHeight || 1500;
    const targetAspect = natH / Math.max(1, natW);
    const activeTemplate = resolveOrientationMatchedTemplate(template, eventTemplates, natW, natH);

    // Pose satuan dimuat NON-BLOCKING di latar belakang agar tidak memperlambat pembukaan kamera!
    let loadedPoseImgs = [stillImg];
    let bmSteps = [0];
    const rebuildBmSteps = () => {
      const next = [];
      if (loadedPoseImgs.length >= 2) {
        for (let i = 0; i < loadedPoseImgs.length; i++) next.push(i);
        for (let i = loadedPoseImgs.length - 2; i > 0; i--) next.push(i);
      } else {
        next.push(0);
      }
      bmSteps = next;
    };

    const keyedFramePromise = buildKeyedFrameCanvas(activeTemplate, stillImg);

    // Resolve .mind target langsung sebagai Blob RAM (GET, bukan HEAD!) agar addImageTargets di 92% berlangsung 1ms!
    let resolvedTargetSrc = null;
    const candidateTargetUrl = (!forceRecompileTarget)
      ? (arTargetUrl || (sessionId && sessionMemoryTargetCache.get(sessionId)) || null)
      : null;
    if (!forceRecompileTarget && sessionId && sessionMemoryTargetBlobCache.has(sessionId)) {
      createdTargetBlobUrl = URL.createObjectURL(sessionMemoryTargetBlobCache.get(sessionId));
      resolvedTargetSrc = createdTargetBlobUrl;
    } else if (candidateTargetUrl) {
      try {
        setLoadingProgress(45, 'Mengunduh pola AR foto cetak...');
        const getRes = await fetch(candidateTargetUrl);
        if (getRes.ok) {
          const blob = await getRes.blob();
          if (blob && blob.size >= 64) {
            if (sessionId) {
              sessionMemoryTargetBlobCache.set(sessionId, blob);
              sessionMemoryTargetCache.set(sessionId, candidateTargetUrl);
            }
            createdTargetBlobUrl = URL.createObjectURL(blob);
            resolvedTargetSrc = createdTargetBlobUrl;
          }
        }
      } catch (e) {}
    }

    if (!resolvedTargetSrc) {
      setLoadingProgress(28, 'Menyiapkan pola foto cetak (hanya sekali ~2–4 detik, setelah ini langsung instan ⚡)...');
      try {
        const compiled = await compileTargetFromImageSource(stillImg, (p) => {
          if (!destroyed) {
            setLoadingProgress(28 + p * 0.52, 'Menyiapkan pola foto cetak (hanya sekali saja, selanjutnya instan ⚡)...');
          }
        });
        if (destroyed) return;
        if (sessionId && compiled.blob) {
          sessionMemoryTargetBlobCache.set(sessionId, compiled.blob);
        }
        createdTargetBlobUrl = URL.createObjectURL(compiled.blob);
        resolvedTargetSrc = createdTargetBlobUrl;
        // Cache to server in background so future scans are instant!
        if (sessionId) {
          uploadCompiledTargetToServer(sessionId, compiled.blob, Boolean(forceRecompileTarget)).then((serverUrl) => {
            if (serverUrl) {
              sessionMemoryTargetCache.set(sessionId, serverUrl);
              if (typeof onTargetCached === 'function') onTargetCached(serverUrl);
            }
          });
        }
      } catch (err) {
        console.error('AR target compile error:', err);
        showError('Gagal Menyiapkan Target AR', 'Terjadi kendala saat membaca pola foto cetak. Silakan coba lagi.');
        return;
      }
    }

    if (destroyed) return;
    setLoadingProgress(84, 'Menyiapkan tampilan AR...');

    const [keyedFrameCanvas, runtimeMods] = await Promise.all([
      keyedFramePromise,
      runtimeModsPromise
    ]);
    if (destroyed) return;

    const { THREE, MindARThree } = runtimeMods;

    // Prepare dynamic motion canvas (768px optimal untuk 60fps WebGL upload tajam di HP)
    const maxTexDim = 768;
    const texScale = Math.min(1, maxTexDim / Math.max(natW, natH));
    const texW = Math.max(256, Math.round(natW * texScale));
    const texH = Math.max(256, Math.round(natH * texScale));

    const motionCanvas = document.createElement('canvas');
    motionCanvas.width = texW;
    motionCanvas.height = texH;
    const mCtx = motionCanvas.getContext('2d');
    mCtx.clearRect(0, 0, texW, texH);

    const activeSlots = normalizeSlotsForCanvas(activeTemplate, texW, texH);

    function applyFrameCutoutMask() {
      // Hapus (destination-out) seluruh piksel bingkai & ornamen frame dari canvas AR sehingga:
      //  - Bingkai cetak fisik, karakter/logo frame, dan jari pemegang kertas tetap 100% ASLI dari kamera!
      //  - AR HANYA merender bagian foto/video yang bergerak di dalam lubang jendela frame!
      if (keyedFrameCanvas) {
        mCtx.save();
        mCtx.globalCompositeOperation = 'destination-out';
        mCtx.drawImage(keyedFrameCanvas, 0, 0, texW, texH);
        mCtx.restore();
      }
    }

    function drawMotionTextureFrame(nowMs) {
      // Mulai dengan canvas 100% transparan agar area luar slot (bingkai fisik kertas) TIDAK ikut ditimpa AR!
      mCtx.clearRect(0, 0, texW, texH);

      // Gunakan video boomerang pra-render jika tidak punya foto pose satuan (tetap dipotong khusus area lubang foto!)
      const useRawBoomerangVideo = (
        activeArMode === 'boomerang' &&
        loadedPoseImgs.length < 2 &&
        preRenderedBoomerangVideo &&
        preRenderedBoomerangVideo.readyState >= 2 &&
        preRenderedBoomerangVideo.videoWidth > 0
      );
      if (useRawBoomerangVideo) {
        const bleedRaw = keyedFrameCanvas ? 4 : 0;
        const vW = preRenderedBoomerangVideo.videoWidth;
        const vH = preRenderedBoomerangVideo.videoHeight;
        for (let sIdx = 0; sIdx < activeSlots.length; sIdx++) {
          const slot = activeSlots[sIdx];
          const cx = Math.max(0, slot.x - bleedRaw);
          const cy = Math.max(0, slot.y - bleedRaw);
          const cw = Math.min(texW - cx, slot.width + bleedRaw * 2);
          const ch = Math.min(texH - cy, slot.height + bleedRaw * 2);
          mCtx.save();
          mCtx.beginPath();
          mCtx.rect(cx, cy, cw, ch);
          mCtx.clip();
          // Object-fit cover per slot agar video boomerang lanskap tidak terdistorsi/gepeng pada frame potret!
          const sc = Math.max(cw / vW, ch / vH);
          const dw = vW * sc;
          const dh = vH * sc;
          mCtx.drawImage(preRenderedBoomerangVideo, cx + (cw - dw) / 2, cy + (ch - dh) / 2, dw, dh);
          mCtx.restore();
        }
        applyFrameCutoutMask();
        return;
      }

      const bleed = keyedFrameCanvas ? 4 : 0;
      for (let sIdx = 0; sIdx < activeSlots.length; sIdx++) {
        const slot = activeSlots[sIdx];
        const clipX = Math.max(0, slot.x - bleed);
        const clipY = Math.max(0, slot.y - bleed);
        const clipW = Math.min(texW - clipX, slot.width + bleed * 2);
        const clipH = Math.min(texH - clipY, slot.height + bleed * 2);

        mCtx.save();
        mCtx.beginPath();
        mCtx.rect(clipX, clipY, clipW, clipH);
        mCtx.clip();

        if (activeArMode === 'live') {
          const poseNum = (slot.pose_index && parseInt(slot.pose_index, 10) > 0)
            ? parseInt(slot.pose_index, 10)
            : (sIdx + 1);
          const v = slotVideoMap.get(poseNum) || slotVideoMap.get(sIdx + 1) || fallbackMainVideo;
          const ready = v && v.readyState >= 2 && v.videoWidth > 0;

          if (ready) {
            const sc = Math.max(clipW / v.videoWidth, clipH / v.videoHeight);
            const dw = v.videoWidth * sc;
            const dh = v.videoHeight * sc;
            mCtx.drawImage(v, clipX + (clipW - dw) / 2, clipY + (clipH - dh) / 2, dw, dh);
          } else {
            const pImg = loadedPoseImgs[sIdx % loadedPoseImgs.length] || stillImg;
            const pulse = 1.0 + 0.025 * Math.sin(nowMs * 0.004 + sIdx);
            const sc = Math.max(clipW / (pImg.naturalWidth || texW), clipH / (pImg.naturalHeight || texH)) * pulse;
            const dw = (pImg.naturalWidth || texW) * sc;
            const dh = (pImg.naturalHeight || texH) * sc;
            mCtx.drawImage(pImg, clipX + (clipW - dw) / 2, clipY + (clipH - dh) / 2, dw, dh);
          }
        } else if (activeArMode === 'boomerang') {
          const stepIdx = Math.floor(nowMs / 280) % bmSteps.length;
          const stepOffset = bmSteps[stepIdx];
          const basePoseIdx = (slot.pose_index && parseInt(slot.pose_index, 10) > 0)
            ? ((parseInt(slot.pose_index, 10) - 1) % loadedPoseImgs.length)
            : (sIdx % loadedPoseImgs.length);
          const pImg = loadedPoseImgs[(basePoseIdx + stepOffset) % loadedPoseImgs.length] || stillImg;
          if (pImg && pImg.naturalWidth) {
            const sc = Math.max(clipW / pImg.naturalWidth, clipH / pImg.naturalHeight);
            const dw = pImg.naturalWidth * sc;
            const dh = pImg.naturalHeight * sc;
            mCtx.drawImage(pImg, clipX + (clipW - dw) / 2, clipY + (clipH - dh) / 2, dw, dh);
          }
        } else {
          // Magic Living Motion fallback for single-photo sessions without live video
          const t = nowMs * 0.0022;
          const zoom = 1.035 + 0.03 * Math.sin(t);
          const panX = Math.cos(t * 0.7) * 0.012;
          const panY = Math.sin(t * 0.9) * 0.010;
          const pImg = loadedPoseImgs[sIdx % loadedPoseImgs.length] || stillImg;
          if (pImg && pImg.naturalWidth) {
            const sc = Math.max(clipW / pImg.naturalWidth, clipH / pImg.naturalHeight) * zoom;
            const dw = pImg.naturalWidth * sc;
            const dh = pImg.naturalHeight * sc;
            const dx = clipX + (clipW - dw) / 2 + clipW * panX;
            const dy = clipY + (clipH - dh) / 2 + clipH * panY;
            mCtx.drawImage(pImg, dx, dy, dw, dh);

            const shimmerPos = ((nowMs % 3200) / 3200) * 2.4 - 0.7;
            const grad = mCtx.createLinearGradient(
              clipX + clipW * (shimmerPos - 0.25), clipY,
              clipX + clipW * (shimmerPos + 0.25), clipY + clipH
            );
            grad.addColorStop(0, 'rgba(255,255,255,0)');
            grad.addColorStop(0.5, 'rgba(255,250,235,0.14)');
            grad.addColorStop(1, 'rgba(255,255,255,0)');
            mCtx.fillStyle = grad;
            mCtx.fillRect(clipX, clipY, clipW, clipH);
          }
        }
        mCtx.restore();
      }

      // Hapus seluruh area bingkai/karakter frame agar hanya foto/video bergerak saja yang tampil di AR!
      applyFrameCutoutMask();
    }

    // Initialize MindARThree:
    // Gunakan filterBeta tinggi (1000) agar filter internal MindAR tidak merusak ortonormalitas rotasi 3D,
    // lalu lakukan smoothing ortonormal murni (Position LERP + Quaternion SLERP + Uniform Scale) di loop Three.js!
    try {
      mindarThree = new MindARThree({
        container: stageEl,
        imageTargetSrc: resolvedTargetSrc,
        uiLoading: 'no',
        uiScanning: 'no',
        uiError: 'no',
        filterMinCF: 0.01,
        filterBeta: 1000,
        missTolerance: 12,
        warmupTolerance: 2
      });

      const { renderer, scene, camera } = mindarThree;
      const anchor = mindarThree.addAnchor(0);

      const canvasTexture = new THREE.CanvasTexture(motionCanvas);
      if (THREE.SRGBColorSpace) {
        canvasTexture.colorSpace = THREE.SRGBColorSpace;
      }
      canvasTexture.minFilter = THREE.LinearFilter;
      canvasTexture.magFilter = THREE.LinearFilter;

      // Skala presisi 1:1 tepat di lubang foto fisik (bingkai kertas luar dibiarkan 100% asli dari kamera!)
      const planeGeo = new THREE.PlaneGeometry(1.0, 1.0 * targetAspect);
      const planeMat = new THREE.MeshBasicMaterial({
        map: canvasTexture,
        transparent: true,
        opacity: 0,
        depthWrite: false
      });
      // Letakkan planeMesh langsung di scene agar pose-nya dihaluskan secara ortonormal (anti-goyang & anti-menyusut!)
      const planeMesh = new THREE.Mesh(planeGeo, planeMat);
      planeMesh.visible = false;
      scene.add(planeMesh);

      const rawPos = new THREE.Vector3();
      const rawQuat = new THREE.Quaternion();
      const rawScale = new THREE.Vector3();
      const smoothPos = new THREE.Vector3();
      const smoothQuat = new THREE.Quaternion();
      const smoothScale = new THREE.Vector3(1, 1, 1);
      let hasSnappedPose = false;

      anchor.onTargetFound = () => {
        if (destroyed) return;
        isTargetDetected = true;
        hasSnappedPose = false;
        stopGlareTimer();
        if (navigator.vibrate) {
          try { navigator.vibrate(25); } catch (e) {}
        }
        activateSessionVideos();
        if (scannerGuide) scannerGuide.classList.add('hidden');
        if (!isRecording && statusPill && statusText) {
          statusPill.classList.remove('switching');
          statusPill.classList.add('detected');
          statusText.textContent = '✨ Foto Hidup! Tekan 🔴 untuk rekam';
        }
      };

      anchor.onTargetLost = () => {
        if (destroyed) return;
        isTargetDetected = false;
        hasSnappedPose = false;
        targetFadeOpacity = 0;
        planeMat.opacity = 0;
        planeMesh.visible = false;
        if (!isRecording) {
          if (scannerGuide) scannerGuide.classList.remove('hidden');
          if (statusPill && statusText) {
            statusPill.classList.remove('detected', 'switching');
            statusText.textContent = 'Arahkan ke foto cetak • QR foto lain untuk pindah';
          }
          startGlareTimer();
        }
      };

      // Beri jeda singkat saat perpindahan otomatis lintas foto agar hardware kamera iOS sempat merilis stream sebelumnya
      if (switchedFromQr) {
        await new Promise((r) => setTimeout(r, 180));
        if (destroyed) return;
      }

      setLoadingProgress(88, switchedFromQr ? 'Menyalakan kembali kamera...' : 'Meminta izin kamera...');
      await startMindArWithHdCamera(mindarThree, (pct, msg) => {
        if (!destroyed) setLoadingProgress(pct, msg);
      });
      if (destroyed) {
        try { mindarThree.stop(); } catch (e) {}
        return;
      }

      // VALIDASI ORIENTASI TARGET .MIND vs FOTO CETAK:
      // Jika cache .mind di server ternyata berorientasi terbalik (mis. bekas frame Lanskap untuk cetakan Potret),
      // langsung compile ulang otomatis dari stillImg agar AR tidak keluar dari kertas cetak!
      try {
        const dims = mindarThree && mindarThree.controller && Array.isArray(mindarThree.controller.markerDimensions)
          ? mindarThree.controller.markerDimensions[0]
          : null;
        if (Array.isArray(dims) && dims[0] > 0 && dims[1] > 0) {
          const mindW = dims[0];
          const mindH = dims[1];
          const mindLandscape = mindW > mindH * 1.05;
          const mindPortrait = mindH > mindW * 1.05;
          const stillLandscape = natW > natH * 1.05;
          const stillPortrait = natH > natW * 1.05;

          if (((mindLandscape && stillPortrait) || (mindPortrait && stillLandscape)) && !_retriedOrientation) {
            if (sessionId) {
              sessionMemoryTargetBlobCache.delete(sessionId);
              sessionMemoryTargetCache.delete(sessionId);
            }
            openSessionAr({
              ...options,
              arTargetUrl: null,
              forceRecompileTarget: true,
              _retriedOrientation: true
            });
            return;
          }

          // Pastikan rasio bidang 3D selalu sinkron 1:1 dengan dimensi target .mind aktual
          const mindAspect = mindH / mindW;
          if (Number.isFinite(mindAspect) && mindAspect > 0.2 && mindAspect < 5 && Math.abs(mindAspect - targetAspect) > 0.015) {
            const oldGeo = planeMesh.geometry;
            planeMesh.geometry = new THREE.PlaneGeometry(1.0, mindAspect);
            if (oldGeo && typeof oldGeo.dispose === 'function') oldGeo.dispose();
          }
        }
      } catch (e) {}

      // Kamera sudah hidup -> sekarang baru unduh & putar video live + pose satuan di latar belakang (zero lag startup!)
      activateSessionVideos();
      if (Array.isArray(poseImages) && poseImages.length > 0) {
        Promise.all(poseImages.map((src) => loadImageElement(src).catch(() => stillImg))).then((imgs) => {
          if (!destroyed && Array.isArray(imgs) && imgs.length > 0) {
            loadedPoseImgs = imgs;
            rebuildBmSteps();
          }
        });
      }

      // WAJIB untuk iOS Safari / Chrome iOS:
      // MindARThree memasang video.style.zIndex = "-2" sehingga tertutup background gelap overlay!
      // Angkat video ke z-index: 1 dan WebGL canvas ke z-index: 2, serta pastikan video.play() aktif.
      if (mindarThree.video) {
        mindarThree.video.style.zIndex = '1';
        mindarThree.video.style.opacity = '1';
        mindarThree.video.style.visibility = 'visible';
        mindarThree.video.muted = true;
        mindarThree.video.playsInline = true;
        mindarThree.video.setAttribute('playsinline', '');
        mindarThree.video.setAttribute('webkit-playsinline', '');
        mindarThree.video.setAttribute('autoplay', '');
        mindarThree.video.play().catch(() => {});
        // iOS Chrome/Safari sering mengubah dimensi video kamera beberapa ratus ms pasca izin kamera:
        // panggil resize() ulang agar layar kamera 100% penuh tanpa bar hitam atas-bawah!
        mindarThree.video.addEventListener('resize', () => {
          if (!destroyed && mindarThree && typeof mindarThree.resize === 'function') {
            try { mindarThree.resize(); } catch (e) {}
          }
        });
      }
      onWinResize = () => {
        if (!destroyed && mindarThree && typeof mindarThree.resize === 'function') {
          try { mindarThree.resize(); } catch (e) {}
        }
      };
      window.addEventListener('resize', onWinResize);
      window.addEventListener('orientationchange', onWinResize);
      if (renderer && renderer.domElement) {
        renderer.domElement.style.zIndex = '2';
        renderer.domElement.style.background = 'transparent';
      }
      if (mindarThree.cssRenderer && mindarThree.cssRenderer.domElement) {
        mindarThree.cssRenderer.domElement.style.zIndex = '3';
      }
      // Pastikan ukuran video & proyeksi 3D pas setelah dialog izin kamera iOS tertutup
      requestAnimationFrame(() => {
        if (!destroyed && mindarThree && typeof mindarThree.resize === 'function') {
          try { mindarThree.resize(); } catch (e) {}
        }
      });
      setTimeout(() => {
        if (!destroyed && mindarThree) {
          try { if (typeof mindarThree.resize === 'function') mindarThree.resize(); } catch (e) {}
          try { if (mindarThree.video && mindarThree.video.paused) mindarThree.video.play().catch(() => {}); } catch (e) {}
        }
      }, 350);

      // Jika iOS sempat men-jeda video setelah dialog izin kamera, ketukan layar langsung menyalakannya kembali
      const ensureCamPlaying = () => {
        if (destroyed || !mindarThree || !mindarThree.video) return;
        if (mindarThree.video.paused) {
          mindarThree.video.play().catch(() => {});
        }
        if (isTargetDetected) {
          ownedVideos.forEach((v) => {
            if (v && v.paused) {
              try { v.play().catch(() => {}); } catch (e) {}
            }
          });
        }
      };
      overlay.addEventListener('touchstart', ensureCamPlaying, { passive: true });
      overlay.addEventListener('click', ensureCamPlaying);

      // Show active AR camera HUD!
      loadingSheet.style.display = 'none';
      scannerGuide.classList.remove('hidden');
      hudBottom.style.display = 'flex';
      statusText.textContent = switchedFromQr
        ? `✨ ${eventName} siap! Arahkan ke foto cetak`
        : 'Arahkan ke foto cetak • QR foto lain untuk pindah';
      startGlareTimer();

      // Auto-Deteksi QR Lintas Event di latar belakang (Dual-Engine: BarcodeDetector + ZBar WASM + jsQR!)
      // Memungkinkan tamu langsung scan Foto Cetak B (sesi lain / beda event di sistem Mafaza yang sama) tanpa keluar kamera AR!
      async function handleDetectedQrToken(qrToken) {
        if (destroyed || isSwitchingQr || isRecording) return;
        if (!qrToken || activeQrTokens.has(qrToken)) return;

        const lastFailAt = failedQrCooldownMap.get(qrToken);
        if (lastFailAt && (Date.now() - lastFailAt) < 6000) return;

        isSwitchingQr = true;
        const wasLockedBefore = isTargetDetected;
        if (!wasLockedBefore) {
          stopGlareTimer();
          if (statusPill && statusText) {
            statusPill.classList.remove('detected');
            statusPill.classList.add('switching');
            statusText.textContent = '✨ Mendeteksi foto cetak lain...';
          }
        }

        const restoreIdleStatus = () => {
          isSwitchingQr = false;
          if (!destroyed && !isRecording && statusPill && statusText) {
            statusPill.classList.remove('switching');
            if (!isTargetDetected) {
              statusText.textContent = 'Arahkan kamera ke foto cetak Anda';
              startGlareTimer();
            }
          }
        };

        try {
          let payload = qrTokenDataCache.get(qrToken) || null;
          if (!payload) {
            const res = await fetch(`/api/gallery/g/${encodeURIComponent(qrToken)}`);
            if (!res.ok) {
              failedQrCooldownMap.set(qrToken, Date.now());
              restoreIdleStatus();
              return;
            }
            payload = await res.json();
            if (payload && Array.isArray(payload.sessions) && payload.sessions.length > 0) {
              qrTokenDataCache.set(qrToken, payload);
            }
          }
          if (destroyed) return;

          const nextOpts = buildArOptionsFromGalleryPayload(payload, qrToken, options);
          if (!nextOpts) {
            failedQrCooldownMap.set(qrToken, Date.now());
            restoreIdleStatus();
            return;
          }

          // Jika QR yang terbaca ternyata milik foto cetak yang SEDANG aktif saat ini, catat tokennya agar tidak restart
          if (nextOpts.sessionId && sessionId && nextOpts.sessionId === sessionId) {
            activeQrTokens.add(qrToken);
            restoreIdleStatus();
            return;
          }

          // Foto Cetak B (termasuk beda event atau frame acara yang sama!) berhasil dikenali -> pindah otomatis!
          if (navigator.vibrate) {
            try { navigator.vibrate(25); } catch (e) {}
          }
          if (statusPill && statusText) {
            statusPill.classList.remove('detected');
            statusPill.classList.add('switching');
            statusText.textContent = `✨ Pindah ke ${nextOpts.eventName || 'foto cetak lain'}...`;
          }
          openSessionAr(nextOpts);
        } catch (err) {
          failedQrCooldownMap.set(qrToken, Date.now());
          restoreIdleStatus();
        }
      }

      function startCrossEventQrScanner() {
        const qrCanvas = document.createElement('canvas');
        const qrCtx = qrCanvas.getContext('2d', { willReadFrequently: true });
        // Prioritaskan zona tengah (pass 0) 2x lebih sering agar saat QR foto cetak B didekatkan langsung terbaca <0.5 dtk!
        const qrPassCycle = [0, 1, 0, 2, 3, 4];
        let qrPassIdx = 0;
        let lastLockedScanAt = 0;

        // Tunda muat mesin ZBar WASM / jsQR 1.2 detik SETELAH kamera hidup agar tidak memperlambat pembukaan kamera!
        qrScanStartTimer = setTimeout(() => {
          if (destroyed) return;
          loadQrScannerEngine().catch(() => null).then((engine) => {
            if (destroyed || !engine || (!engine.barcodeDetector && !engine.zbar && !engine.jsQR)) return;

            async function decodeTileImageData(imgData, allowJsQrFallback) {
              if (engine.zbar) {
                try {
                  const syms = await engine.zbar.scanRGBABuffer(
                    imgData.data.buffer,
                    imgData.width,
                    imgData.height,
                    engine.zbar.scanner
                  );
                  if (Array.isArray(syms) && syms.length > 0) {
                    for (const sym of syms) {
                      const txt = sym && typeof sym.decode === 'function' ? sym.decode() : '';
                      if (txt && parseMafazaGalleryTokenFromQr(txt)) return txt;
                    }
                  }
                } catch (e) {}
              }
              if (allowJsQrFallback && engine.jsQR) {
                try {
                  const dec = engine.jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
                  if (dec && dec.data && parseMafazaGalleryTokenFromQr(dec.data)) return dec.data;
                } catch (e) {}
              }
              return '';
            }

            qrScanInterval = setInterval(async () => {
              if (destroyed || qrScanBusy || isRecording || isSwitchingQr) return;
              if (guideSheet && guideSheet.style.display === 'flex') return;
              if (previewSheet && previewSheet.style.display === 'flex') return;

              // Saat foto cetak sedang hidup, tetap cek QR ringan tiap ~1000ms (ZBar ~1ms!)
              // agar jika 2 foto berbagi frame acara yang sama, Foto B tetap otomatis pindah lewat QR-nya!
              const nowMs = Date.now();
              const isLockedCheck = isTargetDetected;
              if (isLockedCheck && (nowMs - lastLockedScanAt) < 1000) return;
              if (isLockedCheck) lastLockedScanAt = nowMs;

              const camVid = mindarThree && mindarThree.video;
              if (!camVid || camVid.readyState < 2 || !camVid.videoWidth || !camVid.videoHeight) return;

              qrScanBusy = true;
              try {
                let detectedRaw = '';
                const pass = qrPassCycle[qrPassIdx % qrPassCycle.length];
                qrPassIdx = (qrPassIdx + 1) % qrPassCycle.length;

                // 1. Native BarcodeDetector (Android Chrome / Desktop) pada full HD video
                if (engine.barcodeDetector && (pass === 0 || pass === 2)) {
                  try {
                    const codes = await engine.barcodeDetector.detect(camVid);
                    if (Array.isArray(codes) && codes.length > 0) {
                      for (const c of codes) {
                        if (c && c.rawValue && parseMafazaGalleryTokenFromQr(c.rawValue)) {
                          detectedRaw = c.rawValue;
                          break;
                        }
                      }
                    }
                  } catch (e) {}
                }

                // 2. Native-resolution 1:1 crop tiles dengan ZBar WASM (~1ms) + jsQR backup
                if (!detectedRaw && (engine.zbar || engine.jsQR) && qrCtx) {
                  const vw = camVid.videoWidth;
                  const vh = camVid.videoHeight;
                  let sx = 0, sy = 0, sw = vw, sh = vh;
                  let maxDim = 560;

                  if (pass === 0) {
                    // Zona tengah 1:1 native tanpa pengecilan (instan saat sudut QR didekatkan ke tengah lensa)
                    const cropSize = Math.min(vw, vh, 500);
                    sw = cropSize;
                    sh = cropSize;
                    sx = Math.max(0, Math.round((vw - sw) / 2));
                    sy = Math.max(0, Math.round((vh - sh) / 2));
                    maxDim = 500;
                  } else if (pass === 1) {
                    // Zona kanan-bawah 1:1 native (posisi standar QR cetak Mafaza pada foto 4R/2x6!)
                    sx = Math.round(vw * 0.40);
                    sy = Math.round(vh * 0.40);
                    sw = Math.max(64, vw - sx);
                    sh = Math.max(64, Math.round(vh * 0.56));
                    maxDim = 560;
                  } else if (pass === 2) {
                    // Full frame 720p (menangkap QR besar/dekat di posisi mana saja)
                    sx = 0; sy = 0; sw = vw; sh = vh;
                    maxDim = 720;
                  } else if (pass === 3) {
                    // Zona kanan-tengah 1:1 native (saat foto cetak dipegang agak tinggi / miring)
                    sx = Math.round(vw * 0.40);
                    sy = Math.round(vh * 0.18);
                    sw = Math.max(64, vw - sx);
                    sh = Math.max(64, Math.round(vh * 0.54));
                    maxDim = 560;
                  } else {
                    // Zona kiri-bawah 1:1 native (untuk frame dengan QR di kiri atau foto terbalik)
                    sx = 0;
                    sy = Math.round(vh * 0.40);
                    sw = Math.max(64, Math.round(vw * 0.60));
                    sh = Math.max(64, Math.round(vh * 0.56));
                    maxDim = 560;
                  }

                  const scale = Math.min(1, maxDim / Math.max(sw, sh));
                  const cw = Math.max(120, Math.round(sw * scale));
                  const ch = Math.max(120, Math.round(sh * scale));

                  if (qrCanvas.width !== cw) qrCanvas.width = cw;
                  if (qrCanvas.height !== ch) qrCanvas.height = ch;
                  qrCtx.drawImage(camVid, sx, sy, sw, sh, 0, 0, cw, ch);

                  const imgData = qrCtx.getImageData(0, 0, cw, ch);
                  const runJsQrBackup = !isLockedCheck && (!engine.zbar || (pass === 0 || pass === 1));
                  detectedRaw = await decodeTileImageData(imgData, runJsQrBackup);
                }

                if (detectedRaw) {
                  const parsed = parseMafazaGalleryTokenFromQr(detectedRaw);
                  if (parsed && parsed.token) {
                    await handleDetectedQrToken(parsed.token);
                  }
                }
              } catch (e) {
                // Abaikan error scan satu frame, lanjut tick berikutnya
              } finally {
                qrScanBusy = false;
              }
            }, 420);
          });
        }, 1200);
      }

      startCrossEventQrScanner();

      // Composite recorder helper (draws rear camera + WebGL 3D overlay identically aligned!)
      function drawCompositeRecordFrame() {
        if (!recordCtx || !recordCanvas || !mindarThree) return;
        const stageRect = stageEl.getBoundingClientRect();
        if (!stageRect.width || !stageRect.height) return;

        const outW = recordCanvas.width;
        const outH = recordCanvas.height;
        const scaleX = outW / stageRect.width;
        const scaleY = outH / stageRect.height;

        recordCtx.fillStyle = '#000';
        recordCtx.fillRect(0, 0, outW, outH);

        const camVid = mindarThree.video;
        if (camVid && camVid.readyState >= 2) {
          const vRect = camVid.getBoundingClientRect();
          const dx = (vRect.left - stageRect.left) * scaleX;
          const dy = (vRect.top - stageRect.top) * scaleY;
          const dw = vRect.width * scaleX;
          const dh = vRect.height * scaleY;
          recordCtx.drawImage(camVid, dx, dy, dw, dh);
        }

        const glEl = renderer.domElement;
        if (glEl) {
          const gRect = glEl.getBoundingClientRect();
          const dx = (gRect.left - stageRect.left) * scaleX;
          const dy = (gRect.top - stageRect.top) * scaleY;
          const dw = gRect.width * scaleX;
          const dh = gRect.height * scaleY;
          recordCtx.drawImage(glEl, dx, dy, dw, dh);
        }

        // Subtle tasteful Mafaza AR watermark pill at bottom-right of recorded video
        const pad = Math.round(outW * 0.032);
        const fontSize = Math.max(14, Math.round(outW * 0.028));
        recordCtx.save();
        recordCtx.font = `700 ${fontSize}px Poppins, -apple-system, sans-serif`;
        const label = '✨ MAFAZA AR';
        const tw = recordCtx.measureText(label).width;
        const bw = tw + fontSize * 1.4;
        const bh = fontSize * 1.85;
        const bx = outW - bw - pad;
        const by = outH - bh - pad;
        recordCtx.fillStyle = 'rgba(28, 16, 10, 0.58)';
        recordCtx.beginPath();
        if (typeof recordCtx.roundRect === 'function') {
          recordCtx.roundRect(bx, by, bw, bh, bh / 2);
        } else {
          recordCtx.rect(bx, by, bw, bh);
        }
        recordCtx.fill();
        recordCtx.fillStyle = 'rgba(255, 251, 245, 0.94)';
        recordCtx.textBaseline = 'middle';
        recordCtx.fillText(label, bx + fontSize * 0.7, by + bh / 2 + 1);
        recordCtx.restore();
      }

      // Main 60fps Three.js + Orthonormal Pose Smoother + CanvasTexture + Recorder loop
      renderer.setAnimationLoop(() => {
        if (destroyed) return;
        if (isTargetDetected && anchor.group.visible) {
          anchor.group.matrix.decompose(rawPos, rawQuat, rawScale);
          const avgScale = (rawScale.x + rawScale.y + rawScale.z) / 3;
          const validPose = Number.isFinite(rawPos.x) && Number.isFinite(rawPos.y) && Number.isFinite(rawPos.z) &&
                            Number.isFinite(avgScale) && avgScale > 0.01 && avgScale < 1e6;
          if (validPose) {
            rawScale.set(avgScale, avgScale, avgScale);
            if (!hasSnappedPose) {
              smoothPos.copy(rawPos);
              smoothQuat.copy(rawQuat);
              smoothScale.copy(rawScale);
              hasSnappedPose = true;
            } else {
              const posDist = smoothPos.distanceTo(rawPos);
              const posNorm = posDist / Math.max(1, Math.abs(smoothPos.z));
              const rotAngle = smoothQuat.angleTo(rawQuat);
              const scaleDelta = Math.abs(rawScale.x - smoothScale.x) / Math.max(0.01, smoothScale.x);

              // Tolak lompatan 1-frame error tracking ekstrem (>45% skala dalam 1 frame)
              if (scaleDelta < 0.45) {
                // Deadzone ultra-halus hanya untuk getaran mikro tangan diam,
                // responsif tinggi (hingga 0.85) saat kertas 4R/5R digoyangkan agar tepi tetap rapi & menempel!
                const posAlpha = posNorm < 0.0025 ? 0.14 : Math.min(0.85, 0.28 + posNorm * 28);
                const rotAlpha = rotAngle < 0.008 ? 0.14 : Math.min(0.85, 0.28 + rotAngle * 9.0);
                const scaleAlpha = scaleDelta < 0.006 ? 0.14 : Math.min(0.78, 0.24 + scaleDelta * 8.0);

                smoothPos.lerp(rawPos, posAlpha);
                smoothQuat.slerp(rawQuat, rotAlpha);
                smoothScale.lerp(rawScale, scaleAlpha);
              }
            }
            planeMesh.position.copy(smoothPos);
            planeMesh.quaternion.copy(smoothQuat);
            planeMesh.scale.copy(smoothScale);
            planeMesh.visible = true;
          }

          if (targetFadeOpacity < 1) {
            targetFadeOpacity = Math.min(1, targetFadeOpacity + 0.14);
            planeMat.opacity = targetFadeOpacity;
          }
          drawMotionTextureFrame(performance.now());
          canvasTexture.needsUpdate = true;
        } else {
          planeMesh.visible = false;
        }
        renderer.render(scene, camera);
        if (isRecording) {
          drawCompositeRecordFrame();
        }
      });

      // Recording controls
      function formatTimer(sec) {
        const m = String(Math.floor(sec / 60)).padStart(2, '0');
        const s = String(sec % 60).padStart(2, '0');
        return `${m}:${s}`;
      }

      function stopRecording() {
        if (!isRecording) return;
        isRecording = false;
        if (recordTimerInterval) {
          clearInterval(recordTimerInterval);
          recordTimerInterval = null;
        }
        btnRecord.classList.remove('is-recording');
        recordLabel.textContent = 'Rekam Video';
        statusPill.classList.remove('recording');
        if (isTargetDetected) {
          statusPill.classList.add('detected');
          statusText.textContent = '✨ Foto Hidup! Tekan 🔴 untuk rekam';
        } else {
          statusText.textContent = 'Arahkan kamera ke foto cetak Anda';
          scannerGuide.classList.remove('hidden');
        }
        if (mediaRecorder && mediaRecorder.state !== 'inactive') {
          try { mediaRecorder.stop(); } catch (e) {}
        }
      }

      function startRecording() {
        if (isRecording) return;
        const stageRect = stageEl.getBoundingClientRect();
        const aspect = (stageRect.height || 1280) / Math.max(1, stageRect.width || 720);
        const recW = 720;
        const recH = Math.min(1280, Math.max(480, Math.round(recW * aspect)));
        // Ensure even dimensions for H.264 compatibility
        recordCanvas = document.createElement('canvas');
        recordCanvas.width = recW % 2 === 0 ? recW : recW + 1;
        recordCanvas.height = recH % 2 === 0 ? recH : recH + 1;
        recordCtx = recordCanvas.getContext('2d');

        if (typeof recordCanvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
          notify('Browser ini belum mendukung perekaman video AR langsung.');
          return;
        }

        const mimeCandidates = [
          'video/mp4;codecs=avc1.42E01E',
          'video/mp4',
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm'
        ];
        recordedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';

        try {
          const stream = recordCanvas.captureStream(30);
          mediaRecorder = new MediaRecorder(stream, recordedMime ? { mimeType: recordedMime, videoBitsPerSecond: 3200000 } : {});
        } catch (err) {
          notify('Gagal memulai perekaman di browser ini.');
          return;
        }

        recordChunks = [];
        mediaRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) recordChunks.push(e.data);
        };
        mediaRecorder.onstop = () => {
          if (destroyed || recordChunks.length === 0) return;
          const finalMime = (mediaRecorder && mediaRecorder.mimeType) || recordedMime || 'video/mp4';
          recordedMime = finalMime;
          recordedBlob = new Blob(recordChunks, { type: finalMime });
          if (recordedBlobUrl) URL.revokeObjectURL(recordedBlobUrl);
          recordedBlobUrl = URL.createObjectURL(recordedBlob);
          recordedVideoEl.src = recordedBlobUrl;
          recordedVideoEl.play().catch(() => {});
          previewSheet.style.display = 'flex';
        };

        // Hide scanner reticle during recording for a clean video!
        scannerGuide.classList.add('hidden');
        isRecording = true;
        recordStartTime = Date.now();
        btnRecord.classList.add('is-recording');
        recordLabel.textContent = 'Ketuk untuk Stop';
        statusPill.classList.remove('detected');
        statusPill.classList.add('recording');
        statusText.textContent = 'Merekam 00:00';
        if (navigator.vibrate) {
          try { navigator.vibrate([20, 30, 20]); } catch (e) {}
        }

        drawCompositeRecordFrame();
        mediaRecorder.start(200);

        recordTimerInterval = setInterval(() => {
          const elapsed = Math.floor((Date.now() - recordStartTime) / 1000);
          statusText.textContent = `Merekam ${formatTimer(elapsed)}`;
          if (elapsed >= 30) {
            stopRecording();
            notify('Durasi maksimum 30 detik tercapai.');
          }
        }, 500);
      }

      btnRecord.onclick = () => {
        if (isRecording) stopRecording();
        else startRecording();
      };

      overlay.querySelector('#arBtnRecordAgain').onclick = () => {
        previewSheet.style.display = 'none';
        recordedVideoEl.pause();
        if (!isTargetDetected) scannerGuide.classList.remove('hidden');
      };

      overlay.querySelector('#arBtnDownloadRec').onclick = async () => {
        if (!recordedBlob) return;
        const ext = recordedMime.includes('mp4') ? 'mp4' : 'webm';
        const fname = `Mafaza_AR_Print_${sessionId || Date.now()}.${ext}`;
        if (typeof onDownloadFile === 'function') {
          await onDownloadFile(recordedBlob, fname, recordedMime);
        } else {
          const a = document.createElement('a');
          a.href = recordedBlobUrl;
          a.download = fname;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        }
      };

      overlay.querySelector('#arBtnShareRec').onclick = async () => {
        if (!recordedBlob) return;
        const ext = recordedMime.includes('mp4') ? 'mp4' : 'webm';
        const fname = `Mafaza_AR_Print_${sessionId || Date.now()}.${ext}`;
        const shareText = `Keren banget! Foto cetak dari ${eventName} bisa hidup & bergerak pakai AR ✨📸`;

        if (typeof onShareBlob === 'function') {
          await onShareBlob(recordedBlob, fname, recordedMime, shareText);
          return;
        }
        try {
          if (navigator.canShare && typeof navigator.share === 'function') {
            const file = new File([recordedBlob], fname, { type: recordedMime });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ files: [file], title: 'Foto Cetak Bergerak — Mafaza AR', text: shareText });
              return;
            }
          }
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
        // Fallback: trigger download so user can upload to IG Story / TikTok
        notify('Simpan video dulu, lalu unggah langsung ke IG Story / TikTok!');
        overlay.querySelector('#arBtnDownloadRec').click();
      };
    } catch (err) {
      console.error('MindAR start error:', err);
      const errMsg = String((err && err.message) || err || '');
      if (/NotAllowedError|Permission|denied/i.test(errMsg)) {
        showError(
          'Izin Kamera Belum Diberikan',
          'Mohon izinkan akses kamera di browser HP Anda (ikon gembok/kamera di address bar), lalu tekan "Coba Lagi".'
        );
      } else if (/NotFoundError|DevicesNotFound/i.test(errMsg)) {
        showError(
          'Kamera Tidak Ditemukan',
          'Perangkat ini tidak mendeteksi kamera belakang. Coba buka galeri QR ini dari smartphone Anda.'
        );
      } else {
        showError(
          'Gagal Menyalakan Kamera AR',
          'Pastikan tidak ada aplikasi lain yang sedang memakai kamera dan koneksi internet lancar, lalu tekan "Coba Lagi".'
        );
      }
    }
  }

  window.MafazaArLivingPrint = {
    openSessionAr,
    close: closeActiveAr,
    prewarm,
    compileTargetFromImageSource,
    uploadCompiledTargetToServer,
    parseMafazaGalleryTokenFromQr,
    buildArOptionsFromGalleryPayload,
    buildHdCameraConstraints,
    resolveOrientationMatchedTemplate
  };
})();
