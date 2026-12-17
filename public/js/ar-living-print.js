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

  let cachedCompilerMod = null;
  let cachedThreeMod = null;
  let cachedMindArThreeMod = null;
  let stylesInjected = false;

  const sessionMemoryTargetCache = new Map(); // sessionId -> blobUrl or serverUrl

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
      .ar-side-thumb {
        justify-self: start;
        display: flex;
        align-items: center;
        gap: 7px;
        background: rgba(20, 12, 8, 0.76);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        border: 1.5px solid rgba(255, 214, 112, 0.48);
        border-radius: 14px;
        padding: 4px 10px 4px 4px;
        color: #fff;
        font-size: 10.5px;
        font-weight: 700;
        max-width: 132px;
        cursor: pointer;
        text-align: left;
        line-height: 1.2;
        transition: transform 0.15s, border-color 0.15s;
      }
      .ar-side-thumb:active {
        transform: scale(0.95);
      }
      .ar-side-thumb img {
        width: 34px;
        height: 42px;
        object-fit: cover;
        border-radius: 9px;
        background: #fff;
        flex-shrink: 0;
      }
      /* Target Photo Switcher Sheet (Scan Foto Lain tanpa keluar dari kamera AR) */
      .ar-switcher-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 9px;
        max-height: 46dvh;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
        margin: 12px 0 16px 0;
        padding: 2px;
      }
      .ar-switcher-item {
        background: #FDF7F0;
        border: 2px solid #EAD8C7;
        border-radius: 14px;
        padding: 6px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
        text-align: center;
      }
      .ar-switcher-item.active {
        border-color: #E6786B;
        background: #FFF2EE;
        box-shadow: 0 4px 14px rgba(230, 120, 107, 0.24);
      }
      .ar-switcher-item img {
        width: 100%;
        aspect-ratio: 3 / 4;
        object-fit: cover;
        border-radius: 9px;
        background: #1C120C;
      }
      .ar-switcher-item span {
        font-size: 10.5px;
        font-weight: 700;
        color: #5C3A28;
        line-height: 1.2;
      }
      .ar-switcher-upload {
        border: 2px dashed #D4A754;
        background: #FFF8EB;
        border-radius: 14px;
        padding: 8px 6px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 4px;
        text-align: center;
        color: #7B482E;
        font-size: 10.5px;
        font-weight: 800;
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

  async function createResizedTargetImage(imgSource, maxSide = 280) {
    const img = await loadImageElement(imgSource);
    const w = img.naturalWidth || img.width || 600;
    const h = img.naturalHeight || img.height || 900;
    let scale = Math.min(1, maxSide / Math.max(w, h));
    // Pastikan sisi terpendek minimal 128px (untuk strip 2x6 sempit) agar pyramid tracking MindAR tetap akurat
    const minSideTarget = 128;
    if (Math.min(w, h) * scale < minSideTarget && Math.min(w, h) >= minSideTarget) {
      scale = Math.min(1, minSideTarget / Math.min(w, h));
    }
    const outW = Math.max(120, Math.round(w * scale));
    const outH = Math.max(120, Math.round(h * scale));

    const c = document.createElement('canvas');
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    const resizedImg = await loadImageElement(c.toDataURL('image/jpeg', 0.90));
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
   * Compile sebuah foto cetak (URL, Image, atau Canvas) menjadi file biner .mind (Blob)
   * Bisa dipanggil di Kiosk (background) maupun di browser tamu (on-demand).
   */
  async function compileTargetFromImageSource(imgSource, onProgress) {
    const mod = await loadCompilerModule();
    const Compiler = mod.Compiler || (window.MINDAR && window.MINDAR.IMAGE && window.MINDAR.IMAGE.Compiler);
    if (!Compiler) throw new Error('Engine compiler AR tidak tersedia.');
    const { image, origWidth, origHeight } = await createResizedTargetImage(imgSource, 280);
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

  async function uploadCompiledTargetToServer(sessionId, blob) {
    if (!sessionId || !blob || blob.size < 64) return null;
    try {
      const fd = new FormData();
      fd.append('arTarget', blob, `target_${sessionId}.mind`);
      const res = await fetch(`/api/gallery/s/${encodeURIComponent(sessionId)}/ar-target`, {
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
      eventName = 'Mafaza Photobooth',
      alternateTargets = [], // Daftar foto lain di galeri (sesi lain / pose satuan) yang bisa langsung di-scan
      activeTargetLabel = 'Foto Ini',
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
          <span id="arStatusText">Menyiapkan kamera AR...</span>
        </div>
        <button type="button" class="ar-icon-btn" id="arBtnGuideTop" aria-label="Panduan" title="Cara Pakai">?</button>
      </div>

      <div class="ar-scanner-guide hidden" id="arScannerGuide">
        <div class="ar-tip-banner" id="arTipBanner" style="display: none;">
          💡 <strong>Tips:</strong> Miringkan sedikit kertas foto agar tidak memantulkan cahaya lampu. Bebas di posisi mana saja!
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
          <button type="button" class="ar-side-thumb" id="arBtnSwitchTarget" title="Ganti ke foto cetak lain untuk di-scan">
            <img src="${stillSrc}" alt="Target Foto">
            <span>Ganti<br>Foto ▾</span>
          </button>
          <div class="ar-record-wrap">
            <button type="button" class="ar-record-btn" id="arBtnRecord" aria-label="Rekam Video AR">
              <span class="ar-record-inner"></span>
            </button>
            <span class="ar-record-label" id="arRecordLabel">Rekam Video</span>
          </div>
          <button type="button" class="ar-help-pill" id="arBtnGuideBottom">💡 Cara Pakai</button>
        </div>
      </div>

      <!-- Target Photo Switcher Modal (Scan Foto Lain / Pose / Galeri HP) -->
      <div class="ar-center-sheet" id="arSwitchSheet" style="display: none;">
        <div class="ar-card" style="max-width: 420px;">
          <div style="font-size: 32px; margin-bottom: 4px;">🔄</div>
          <h3 style="font-size: 18px; font-weight: 800; color: #7B482E; margin-bottom: 4px;">Scan Foto Cetak Lain</h3>
          <p style="font-size: 12px; color: #8C7569; line-height: 1.4;">
            Pilih foto cetak lain dari galeri ini atau dari HP Anda untuk dihidupkan dengan kamera AR:
          </p>
          <div class="ar-switcher-grid" id="arSwitcherGrid"></div>
          <button type="button" class="ar-sheet-btn secondary" id="arBtnCloseSwitch">Kembali ke Kamera</button>
          <input type="file" id="arSwitchFileInput" accept="image/*" style="display: none;">
        </div>
      </div>

      <!-- Loading Sheet -->
      <div class="ar-center-sheet" id="arLoadingSheet">
        <div class="ar-card">
          <div style="font-size: 42px; margin-bottom: 6px;">✨</div>
          <h3 style="font-size: 19px; font-weight: 800; color: #7B482E; margin-bottom: 6px;">Menghidupkan Foto Cetak...</h3>
          <p id="arLoadingMsg" style="font-size: 13px; color: #8C7569; line-height: 1.45;">
            Sedang mengenali detail foto cetak Anda agar bisa bergerak otomatis di kamera HP.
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
              <div><strong>Arahkan kamera HP ke foto cetak</strong> dari jarak &amp; sudut mana saja (tidak perlu dipaskan ke kotak) — foto langsung hidup!</div>
            </div>
            <div class="ar-step-row">
              <span class="ar-step-num">3</span>
              <div><strong>Tekan tombol merah (🔴)</strong> untuk merekam &amp; share ke IG Story/TikTok, atau tekan <strong>Ganti Foto</strong> di kiri bawah untuk scan cetakan lain!</div>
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

    // Prime session <video> elements synchronously inside user gesture so iOS Safari unlocks playback!
    function createPrimedVideo(src) {
      const v = document.createElement('video');
      v.src = src;
      v.crossOrigin = 'anonymous';
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.muted = true;
      v.loop = true;
      v.preload = 'auto';
      v.style.position = 'fixed';
      v.style.width = '1px';
      v.style.height = '1px';
      v.style.opacity = '0.001';
      v.style.pointerEvents = 'none';
      document.body.appendChild(v);
      ownedVideos.push(v);
      // Attempt silent prime inside user click gesture
      try {
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) {}
      return v;
    }

    const slotVideoMap = new Map(); // poseNum -> video
    if (Array.isArray(liveClips)) {
      liveClips.forEach((c, idx) => {
        if (c && c.filePath) {
          const m = String(c.variant || '').match(/(\d+)/);
          const pNum = m ? parseInt(m[1], 10) : (idx + 1);
          slotVideoMap.set(pNum, createPrimedVideo(c.filePath));
        }
      });
    }
    const fallbackMainVideo = mainLiveVideoSrc ? createPrimedVideo(mainLiveVideoSrc) : null;
    const preRenderedBoomerangVideo = boomerangSrc ? createPrimedVideo(boomerangSrc) : null;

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
    const switchSheet = overlay.querySelector('#arSwitchSheet');
    const switcherGrid = overlay.querySelector('#arSwitcherGrid');
    const switchFileInput = overlay.querySelector('#arSwitchFileInput');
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
        if (!destroyed && !isTargetDetected && tipBanner) {
          tipBanner.innerHTML = '💡 <strong>Tips:</strong> Miringkan sedikit kertas foto agar tidak memantulkan cahaya lampu. Bebas di posisi mana saja!';
          tipBanner.style.display = 'block';
        }
      }, 6500);
    }

    let onWinResize = null;
    function cleanup() {
      destroyed = true;
      stopGlareTimer();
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

    // Switch Target Photo Sheet ("Scan Foto Lain" dari galeri, pose satuan, atau galeri HP)
    function renderSwitcherGrid() {
      if (!switcherGrid) return;
      const list = Array.isArray(alternateTargets) && alternateTargets.length > 0
        ? alternateTargets
        : [{ id: sessionId || 'current', label: activeTargetLabel || 'Foto Ini', stillSrc, arTargetUrl, poseImages, liveClips, mainLiveVideoSrc, boomerangSrc, template }];

      const safeEsc = (str) => String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      switcherGrid.innerHTML = list.map((item, idx) => {
        const isCurrent = item.stillSrc === stillSrc;
        return `
          <button type="button" class="ar-switcher-item ${isCurrent ? 'active' : ''}" data-altidx="${idx}">
            <img src="${safeEsc(item.stillSrc)}" alt="${safeEsc(item.label)}">
            <span>${isCurrent ? '✓ ' : ''}${safeEsc(item.label || `Foto #${idx + 1}`)}</span>
          </button>
        `;
      }).join('') + `
        <button type="button" class="ar-switcher-upload" id="arBtnSwitchPickFile">
          <span style="font-size: 22px;">➕</span>
          <span>Foto Lain<br>dari HP</span>
        </button>
      `;

      switcherGrid.querySelectorAll('.ar-switcher-item').forEach((btn) => {
        btn.onclick = () => {
          const idx = parseInt(btn.getAttribute('data-altidx'), 10);
          const chosen = list[idx];
          if (!chosen || chosen.stillSrc === stillSrc) {
            if (switchSheet) switchSheet.style.display = 'none';
            return;
          }
          openSessionAr({
            ...options,
            sessionId: chosen.sessionId !== undefined ? chosen.sessionId : '',
            stillSrc: chosen.stillSrc,
            arTargetUrl: chosen.arTargetUrl || null,
            poseImages: chosen.poseImages || [chosen.stillSrc],
            liveClips: chosen.liveClips || [],
            mainLiveVideoSrc: chosen.mainLiveVideoSrc || null,
            boomerangSrc: chosen.boomerangSrc || null,
            template: chosen.template !== undefined ? chosen.template : null,
            activeTargetLabel: chosen.label || 'Foto Pilihan',
            alternateTargets: list
          });
        };
      });

      const pickFileBtn = switcherGrid.querySelector('#arBtnSwitchPickFile');
      if (pickFileBtn && switchFileInput) {
        pickFileBtn.onclick = () => {
          switchFileInput.value = '';
          switchFileInput.click();
        };
      }
    }

    const btnSwitchTarget = overlay.querySelector('#arBtnSwitchTarget');
    if (btnSwitchTarget) {
      btnSwitchTarget.onclick = () => {
        if (isRecording) return;
        renderSwitcherGrid();
        if (switchSheet) switchSheet.style.display = 'flex';
      };
    }
    const btnCloseSwitch = overlay.querySelector('#arBtnCloseSwitch');
    if (btnCloseSwitch) {
      btnCloseSwitch.onclick = () => {
        if (switchSheet) switchSheet.style.display = 'none';
      };
    }
    if (switchFileInput) {
      switchFileInput.onchange = () => {
        const file = switchFileInput.files && switchFileInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
          const dataUrl = ev && ev.target && ev.target.result;
          if (!dataUrl) return;
          openSessionAr({
            ...options,
            sessionId: '', // Foto lokal HP — jangan simpan ke cache server sesi
            stillSrc: dataUrl,
            arTargetUrl: null,
            poseImages: [dataUrl],
            liveClips: [],
            mainLiveVideoSrc: null,
            boomerangSrc: null,
            template: null,
            activeTargetLabel: 'Foto dari HP',
            alternateTargets: [
              ...(Array.isArray(alternateTargets) ? alternateTargets : []),
              {
                id: `local_${Date.now()}`,
                sessionId: '',
                label: 'Foto dari HP',
                stillSrc: dataUrl,
                arTargetUrl: null,
                poseImages: [dataUrl],
                liveClips: [],
                mainLiveVideoSrc: null,
                boomerangSrc: null,
                template: null
              }
            ]
          });
        };
        reader.readAsDataURL(file);
      };
    }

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

    // Mulai unduh modul Three.js + MindAR Three secara paralel sejak awal agar hemat waktu 2-3 detik
    const runtimeModsPromise = loadArRuntimeModules();

    // Load still photo + pose images + frame overlay in parallel while resolving .mind target
    setLoadingProgress(15, 'Memuat foto cetak & bingkai...');
    let stillImg;
    try {
      stillImg = await loadImageElement(stillSrc);
    } catch (e) {
      showError('Gagal Memuat Foto', 'Foto cetak tidak dapat dimuat. Periksa koneksi internet Anda lalu coba lagi.');
      return;
    }
    if (destroyed) return;

    const targetAspect = (stillImg.naturalHeight || 1500) / Math.max(1, stillImg.naturalWidth || 1000);

    const poseImgsPromise = Promise.all(
      (Array.isArray(poseImages) && poseImages.length > 0 ? poseImages : [stillSrc]).map((src) =>
        loadImageElement(src).catch(() => stillImg)
      )
    );
    const keyedFramePromise = buildKeyedFrameCanvas(template, stillImg);

    // Resolve .mind target (1. memory cache -> 2. server URL -> 3. compile on-demand + upload cache)
    let resolvedTargetSrc = null;
    if (sessionId && sessionMemoryTargetCache.has(sessionId)) {
      resolvedTargetSrc = sessionMemoryTargetCache.get(sessionId);
    } else if (arTargetUrl) {
      try {
        const headRes = await fetch(arTargetUrl, { method: 'HEAD' });
        if (headRes.ok) {
          resolvedTargetSrc = arTargetUrl;
          if (sessionId) sessionMemoryTargetCache.set(sessionId, arTargetUrl);
        }
      } catch (e) {}
    }

    if (!resolvedTargetSrc) {
      setLoadingProgress(25, 'Menyiapkan pola foto cetak (hanya sekali ~3–5 detik, setelah ini langsung instan ⚡)...');
      try {
        const compiled = await compileTargetFromImageSource(stillImg, (p) => {
          if (!destroyed) {
            setLoadingProgress(25 + p * 0.55, 'Menyiapkan pola foto cetak (hanya sekali saja, selanjutnya instan ⚡)...');
          }
        });
        if (destroyed) return;
        createdTargetBlobUrl = URL.createObjectURL(compiled.blob);
        resolvedTargetSrc = createdTargetBlobUrl;
        // Cache to server in background so future scans are instant!
        if (sessionId) {
          uploadCompiledTargetToServer(sessionId, compiled.blob).then((serverUrl) => {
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
    setLoadingProgress(85, 'Menyalakan kamera AR...');

    const [loadedPoseImgs, keyedFrameCanvas, runtimeMods] = await Promise.all([
      poseImgsPromise,
      keyedFramePromise,
      runtimeModsPromise
    ]);
    if (destroyed) return;

    const { THREE, MindARThree } = runtimeMods;

    // Prepare dynamic motion canvas (projected onto 3D AR plane over the physical print!)
    const maxTexDim = 768;
    const natW = stillImg.naturalWidth || 1000;
    const natH = stillImg.naturalHeight || 1500;
    const texScale = Math.min(1, maxTexDim / Math.max(natW, natH));
    const texW = Math.max(256, Math.round(natW * texScale));
    const texH = Math.max(256, Math.round(natH * texScale));

    const motionCanvas = document.createElement('canvas');
    motionCanvas.width = texW;
    motionCanvas.height = texH;
    const mCtx = motionCanvas.getContext('2d');
    mCtx.drawImage(stillImg, 0, 0, texW, texH);

    const activeSlots = normalizeSlotsForCanvas(template, texW, texH);
    const hasExplicitTemplateSlots = Boolean(
      template && Array.isArray(template.slots) && template.slots.length > 0 && keyedFrameCanvas
    );
    // Mode Harry Potter: jika punya frame + slot, bagian bingkai luar dibuat 100% transparan
    // sehingga logo/teks/QR di kertas cetak asli tidak pernah dobel! Hanya area foto di dalam bingkai yang hidup.
    const useSlotOnlyOverlay = hasExplicitTemplateSlots;

    // Ping-pong sequence for boomerang mode
    const bmSteps = [];
    if (loadedPoseImgs.length >= 2) {
      for (let i = 0; i < loadedPoseImgs.length; i++) bmSteps.push(i);
      for (let i = loadedPoseImgs.length - 2; i > 0; i--) bmSteps.push(i);
    } else {
      bmSteps.push(0);
    }

    function drawMotionTextureFrame(nowMs) {
      if (useSlotOnlyOverlay) {
        // Bagian bingkai luar 100% transparan — kertas cetak asli yang terlihat tajam tanpa efek dobel!
        mCtx.clearRect(0, 0, texW, texH);
      } else {
        mCtx.drawImage(stillImg, 0, 0, texW, texH);
      }

      // Gunakan video boomerang pra-render hanya jika tidak punya foto pose satuan untuk slot-only render
      const useRawBoomerangVideo = (
        activeArMode === 'boomerang' &&
        loadedPoseImgs.length < 2 &&
        preRenderedBoomerangVideo &&
        preRenderedBoomerangVideo.readyState >= 2 &&
        preRenderedBoomerangVideo.videoWidth > 0
      );
      if (useRawBoomerangVideo && !useSlotOnlyOverlay) {
        mCtx.drawImage(preRenderedBoomerangVideo, 0, 0, texW, texH);
        return;
      }

      for (let sIdx = 0; sIdx < activeSlots.length; sIdx++) {
        const slot = activeSlots[sIdx];
        const bleed = useSlotOnlyOverlay ? 0 : 2;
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
          if (useRawBoomerangVideo) {
            mCtx.drawImage(preRenderedBoomerangVideo, 0, 0, texW, texH);
          } else {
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

        // Tempel bagian ornamen bingkai yang masuk ke sudut slot (misal karakter/stiker sudut)
        // tetap terpotong rapi di dalam slot saja agar border luar tetap transparan 100%!
        if (keyedFrameCanvas) {
          mCtx.drawImage(keyedFrameCanvas, 0, 0, texW, texH);
        }
        mCtx.restore();
      }

      if (!useSlotOnlyOverlay && keyedFrameCanvas) {
        mCtx.drawImage(keyedFrameCanvas, 0, 0, texW, texH);
      }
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
        missTolerance: 10,
        warmupTolerance: 4
      });

      const { renderer, scene, camera } = mindarThree;
      const anchor = mindarThree.addAnchor(0);

      const canvasTexture = new THREE.CanvasTexture(motionCanvas);
      if (THREE.SRGBColorSpace) {
        canvasTexture.colorSpace = THREE.SRGBColorSpace;
      }
      canvasTexture.minFilter = THREE.LinearFilter;
      canvasTexture.magFilter = THREE.LinearFilter;

      // Dimensi persis 1:1 sesuai rasio foto cetak fisik (tanpa overscan berlebih)
      const planeGeo = new THREE.PlaneGeometry(1.0, targetAspect);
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
        ownedVideos.forEach((v) => {
          try { v.play().catch(() => {}); } catch (e) {}
        });
        if (scannerGuide) scannerGuide.classList.add('hidden');
        if (!isRecording && statusPill && statusText) {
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
            statusPill.classList.remove('detected');
            statusText.textContent = 'Arahkan kamera ke foto cetak Anda';
          }
          startGlareTimer();
        }
      };

      setLoadingProgress(92, 'Meminta izin kamera...');
      await mindarThree.start();
      if (destroyed) {
        try { mindarThree.stop(); } catch (e) {}
        return;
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
      };
      overlay.addEventListener('touchstart', ensureCamPlaying, { passive: true });
      overlay.addEventListener('click', ensureCamPlaying);

      // Show active AR camera HUD!
      loadingSheet.style.display = 'none';
      scannerGuide.classList.remove('hidden');
      hudBottom.style.display = 'flex';
      statusText.textContent = 'Arahkan kamera ke foto cetak Anda';
      startGlareTimer();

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
                // Deadzone halus saat tangan diam (anti-getar), cepat mengikuti saat kertas digerakkan
                const posAlpha = posNorm < 0.005 ? 0.08 : Math.min(0.55, 0.14 + posNorm * 14);
                const rotAlpha = rotAngle < 0.018 ? 0.08 : Math.min(0.55, 0.14 + rotAngle * 4.5);
                const scaleAlpha = scaleDelta < 0.012 ? 0.07 : Math.min(0.45, 0.12 + scaleDelta * 3.5);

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
    compileTargetFromImageSource,
    uploadCompiledTargetToServer
  };
})();
