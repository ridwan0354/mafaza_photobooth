/**
 * MAFAZA GALLERY FRAME & PHOTO STUDIO ("Ganti Frame Acara & Atur Foto untuk Sosmed")
 * ----------------------------------------------------------------------------------
 * Memungkinkan tamu yang membuka Galeri QR untuk:
 *  1. Ganti-ganti desain frame yang tersedia khusus untuk event tersebut
 *  2. Memilih / menukar pose foto di setiap slot (dari sesi ini, sesi lain milik tamu,
 *     atau bahkan foto dari galeri HP mereka sendiri — 100% lokal di browser!)
 *  3. Menggeser, zoom, balik (mirror), dan memilih filter warna foto untuk sosmed
 *  4. Langsung Simpan HD atau Bagikan 1-klik ke IG Story / TikTok / WhatsApp,
 *     serta opsional memasang frame baru ke kartu galeri (untuk Boomerang / Live Video)
 */
(function () {
  if (typeof window === 'undefined' || window.MafazaGalleryFrameEditor) return;

  let stylesInjected = false;
  const keyedFrameCache = new Map(); // templateKey -> { canvas, slots, width, height }
  const imageObjCache = new Map();   // src -> Promise<HTMLImageElement>

  const FILTER_PRESETS = [
    { id: 'normal', label: 'Asli', emoji: '✨', css: 'none' },
    { id: 'glowing', label: 'Glowing', emoji: '🌟', css: 'brightness(1.07) contrast(1.04) saturate(1.08)' },
    { id: 'korean', label: 'Korean Soft', emoji: '🌸', css: 'brightness(1.08) contrast(0.96) saturate(0.92)' },
    { id: 'warm_retro', label: 'Warm Retro', emoji: '🎞️', css: 'brightness(1.03) contrast(1.05) sepia(0.18) saturate(1.12)' },
    { id: 'vivid', label: 'Vivid Pop', emoji: '🎨', css: 'brightness(1.02) contrast(1.09) saturate(1.24)' },
    { id: 'bw', label: 'Hitam Putih', emoji: '🖤', css: 'brightness(1.05) contrast(1.14) grayscale(1)' }
  ];

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function ensureStyles() {
    if (stylesInjected || typeof document === 'undefined') return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.id = 'mafaza-gallery-frame-editor-styles';
    style.textContent = `
      #gfeModalOverlay {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        height: 100dvh;
        z-index: 10040;
        background: rgba(24, 13, 8, 0.88);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 12px;
        font-family: 'Poppins', -apple-system, BlinkMacSystemFont, sans-serif;
        color: #381E11;
        overscroll-behavior: contain;
      }
      .gfe-shell {
        width: 100%;
        max-width: 980px;
        max-height: 92dvh;
        background: #FFFBF5;
        border-radius: 26px;
        border: 2px solid #EAD8C7;
        box-shadow: 0 28px 70px rgba(0, 0, 0, 0.45);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .gfe-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 14px 18px;
        background: #FFF6EC;
        border-bottom: 1.5px solid #EAD8C7;
        flex-shrink: 0;
      }
      .gfe-header-title {
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
      }
      .gfe-header-title h3 {
        font-family: 'Fraunces', serif;
        font-size: 17px;
        font-weight: 800;
        color: #7B482E;
        margin: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .gfe-header-title small {
        font-size: 11.5px;
        color: #8C7569;
        font-weight: 500;
      }
      .gfe-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .gfe-mini-btn {
        border: 1.5px solid #EAD8C7;
        background: #fff;
        color: #7B482E;
        border-radius: 999px;
        padding: 6px 12px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }
      .gfe-mini-btn:hover { border-color: #E6786B; color: #D46052; }
      .gfe-close-btn {
        width: 34px;
        height: 34px;
        border-radius: 50%;
        border: 1.5px solid #EAD8C7;
        background: #fff;
        color: #381E11;
        font-size: 16px;
        font-weight: 800;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      /* Main responsive body: side-by-side on desktop, stacked on mobile */
      .gfe-body {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(280px, 420px) 1fr;
        overflow: hidden;
      }
      .gfe-preview-pane {
        background: #F4EAE0;
        padding: 14px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 8px;
        border-right: 1.5px solid #EAD8C7;
        position: relative;
        min-height: 220px;
        overflow: hidden;
      }
      .gfe-canvas-wrap {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        max-width: 100%;
        max-height: 54dvh;
        touch-action: pan-y;
      }
      #gfePreviewCanvas {
        max-width: 100%;
        max-height: 52dvh;
        width: auto;
        height: auto;
        border-radius: 14px;
        box-shadow: 0 12px 30px rgba(56, 30, 17, 0.22);
        background: #fff;
        cursor: grab;
        display: block;
      }
      #gfePreviewCanvas:active { cursor: grabbing; }
      .gfe-preview-hint {
        font-size: 11px;
        font-weight: 600;
        color: #7B482E;
        background: rgba(255, 251, 245, 0.9);
        border: 1px solid #EAD8C7;
        padding: 4px 11px;
        border-radius: 999px;
        text-align: center;
      }
      .gfe-controls-pane {
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
        background: #FFFBF5;
      }
      .gfe-tabs {
        display: flex;
        gap: 6px;
        padding: 10px 14px;
        background: #FDF7F0;
        border-bottom: 1.5px solid #EAD8C7;
        flex-shrink: 0;
      }
      .gfe-tab-btn {
        flex: 1;
        border: 1.5px solid transparent;
        background: transparent;
        color: #7B482E;
        border-radius: 999px;
        padding: 8px 8px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        transition: all 0.18s;
      }
      .gfe-tab-btn.active {
        background: #E6786B;
        color: #fff;
        box-shadow: 0 4px 12px rgba(230, 120, 107, 0.3);
      }
      .gfe-tab-panel {
        flex: 1;
        overflow-y: auto;
        padding: 14px;
        -webkit-overflow-scrolling: touch;
      }

      /* Frame Picker Grid */
      .gfe-frame-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
        gap: 10px;
      }
      .gfe-frame-card {
        background: #fff;
        border: 2px solid #EAD8C7;
        border-radius: 16px;
        padding: 8px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        text-align: center;
        position: relative;
        transition: transform 0.16s, border-color 0.16s, box-shadow 0.16s;
      }
      .gfe-frame-card:hover {
        transform: translateY(-2px);
        border-color: #E6786B;
      }
      .gfe-frame-card.active {
        border-color: #E6786B;
        background: #FFF4F1;
        box-shadow: 0 6px 18px rgba(230, 120, 107, 0.22);
      }
      .gfe-frame-thumb-box {
        width: 100%;
        aspect-ratio: 3 / 4;
        background: #F6ECE2;
        border-radius: 10px;
        overflow: hidden;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 4px;
      }
      .gfe-frame-thumb-box img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        border-radius: 6px;
      }
      .gfe-frame-name {
        font-size: 11px;
        font-weight: 800;
        color: #381E11;
        line-height: 1.25;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .gfe-frame-meta {
        font-size: 10px;
        font-weight: 700;
        color: #8C7569;
        background: #FDF7F0;
        padding: 2px 7px;
        border-radius: 999px;
      }
      .gfe-frame-check {
        position: absolute;
        top: 6px;
        right: 6px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: #E6786B;
        color: #fff;
        font-size: 12px;
        font-weight: 800;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 2px 8px rgba(230, 120, 107, 0.45);
      }
      .gfe-origin-tag {
        position: absolute;
        top: 6px;
        left: 6px;
        font-size: 9px;
        font-weight: 800;
        background: #D4A754;
        color: #fff;
        padding: 2px 6px;
        border-radius: 999px;
      }

      /* Photo Picker & Slot Selector */
      .gfe-slot-pills {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        margin-bottom: 12px;
        align-items: center;
      }
      .gfe-slot-pill {
        border: 1.5px solid #EAD8C7;
        background: #fff;
        color: #7B482E;
        border-radius: 999px;
        padding: 6px 12px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
      }
      .gfe-slot-pill.active {
        background: #7B482E;
        color: #fff;
        border-color: #7B482E;
      }
      .gfe-photo-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
        gap: 8px;
        margin-bottom: 14px;
      }
      .gfe-photo-tile {
        position: relative;
        aspect-ratio: 4 / 3;
        border-radius: 12px;
        overflow: hidden;
        border: 2.5px solid #EAD8C7;
        background: #1C120C;
        cursor: pointer;
        padding: 0;
      }
      .gfe-photo-tile.active {
        border-color: #E6786B;
        box-shadow: 0 0 0 2px rgba(230, 120, 107, 0.35);
      }
      .gfe-photo-tile img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .gfe-photo-tile-label {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        padding: 2px 4px;
        background: rgba(24, 13, 8, 0.72);
        color: #fff;
        font-size: 9.5px;
        font-weight: 700;
        text-align: center;
      }
      .gfe-upload-tile {
        aspect-ratio: 4 / 3;
        border-radius: 12px;
        border: 2px dashed #D4A754;
        background: #FFF7EB;
        color: #7B482E;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        cursor: pointer;
        font-size: 10px;
        font-weight: 800;
        text-align: center;
        padding: 4px;
      }
      .gfe-adjust-box {
        background: #FDF7F0;
        border: 1.5px solid #EAD8C7;
        border-radius: 16px;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .gfe-slider-row {
        display: grid;
        grid-template-columns: 96px 1fr 40px;
        align-items: center;
        gap: 8px;
        font-size: 11.5px;
        font-weight: 700;
        color: #7B482E;
      }
      .gfe-slider-row input[type="range"] {
        width: 100%;
        accent-color: #E6786B;
      }

      /* Filter Chips */
      .gfe-filter-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 10px;
      }
      .gfe-filter-card {
        border: 2px solid #EAD8C7;
        background: #fff;
        border-radius: 16px;
        padding: 12px 10px;
        display: flex;
        align-items: center;
        gap: 10px;
        cursor: pointer;
        font-size: 13px;
        font-weight: 700;
        color: #381E11;
      }
      .gfe-filter-card.active {
        border-color: #E6786B;
        background: #FFF4F1;
        color: #C85042;
      }

      /* Footer Sticky Action Bar */
      .gfe-footer {
        padding: 12px 16px max(14px, env(safe-area-inset-bottom)) 16px;
        background: #FFF6EC;
        border-top: 1.5px solid #EAD8C7;
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        flex-shrink: 0;
      }
      .gfe-footer-main {
        display: flex;
        gap: 8px;
        flex: 1;
        min-width: 240px;
      }
      .gfe-action-btn {
        flex: 1;
        min-height: 44px;
        padding: 10px 14px;
        border-radius: 999px;
        border: none;
        font-size: 13px;
        font-weight: 800;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: transform 0.15s;
      }
      .gfe-action-btn:active { transform: scale(0.97); }
      .gfe-action-btn.coral {
        background: #E6786B;
        color: #fff;
        box-shadow: 0 6px 16px rgba(230, 120, 107, 0.34);
      }
      .gfe-action-btn.teal {
        background: #5F8F8A;
        color: #fff;
        box-shadow: 0 6px 16px rgba(95, 143, 138, 0.26);
      }
      .gfe-action-btn.outline {
        flex: 0 0 auto;
        background: #fff;
        color: #7B482E;
        border: 1.5px solid #EAD8C7;
        font-size: 12px;
        padding: 10px 14px;
      }

      .gfe-adjust-toggle-btn {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        background: #FDF7F0;
        border: 1.5px solid #EAD8C7;
        border-radius: 14px;
        padding: 10px 13px;
        font-size: 12px;
        font-weight: 800;
        color: #7B482E;
        cursor: pointer;
        margin-bottom: 8px;
      }

      @media (max-width: 780px) {
        #gfeModalOverlay {
          padding: 0;
          align-items: stretch;
        }
        .gfe-shell {
          height: 100%;
          max-height: 100%;
          border-radius: 0;
          border: none;
        }
        .gfe-header {
          padding: max(10px, env(safe-area-inset-top)) 14px 10px 14px;
        }
        .gfe-header-title h3 {
          font-size: 15.5px;
        }
        .gfe-header-title small {
          font-size: 10.5px;
        }
        /* Satu area scroll mulus di mobile (anti macet & header/footer selalu terlihat di iPhone) */
        .gfe-body {
          display: flex;
          flex-direction: column;
          flex: 1;
          min-height: 0;
          overflow-y: auto;
          overflow-x: hidden;
          -webkit-overflow-scrolling: touch;
          overscroll-behavior: contain;
        }
        .gfe-preview-pane {
          flex: 0 0 auto;
          border-right: none;
          border-bottom: 1.5px solid #EAD8C7;
          padding: 10px 12px;
          min-height: 0;
        }
        .gfe-canvas-wrap,
        #gfePreviewCanvas {
          max-height: 29dvh;
        }
        .gfe-controls-pane {
          flex: 0 0 auto;
          overflow: visible;
        }
        .gfe-tabs {
          position: sticky;
          top: 0;
          z-index: 6;
          padding: 8px 12px;
        }
        .gfe-tab-panel {
          overflow: visible;
          padding: 12px 12px 20px 12px;
        }
        .gfe-frame-grid {
          grid-template-columns: repeat(3, 1fr);
          gap: 8px;
        }
        .gfe-footer {
          padding: 10px 12px max(12px, env(safe-area-inset-bottom)) 12px;
          gap: 7px;
        }
        .gfe-action-btn {
          min-height: 40px;
          padding: 8px 12px;
          font-size: 12.5px;
        }
        .gfe-action-btn.outline {
          width: 100%;
          min-height: 36px;
          padding: 7px 12px;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function loadImageCached(src) {
    if (!src) return Promise.reject(new Error('Empty image src'));
    if (imageObjCache.has(src)) return imageObjCache.get(src);
    const p = new Promise((resolve, reject) => {
      const img = new Image();
      if (!src.startsWith('data:') && !src.startsWith('blob:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = (err) => {
        imageObjCache.delete(src);
        reject(err || new Error('Gagal memuat gambar'));
      };
      img.src = src;
    });
    imageObjCache.set(src, p);
    return p;
  }

  function isChromaGreen(r, g, b, a) {
    if (a < 50) return false;
    if (g >= 140 && r <= 120 && b <= 120) return true;
    if (g >= 110 && (g - r) >= 28 && (g - b) >= 28) return true;
    return false;
  }

  /**
   * Menyiapkan frame overlay (transparan / chroma-key / solid-slot punch) persis seperti Kiosk,
   * sekaligus menormalisasi koordinat slot terhadap resolusi kanvas frame.
   */
  async function prepareTemplateCanvas(tpl) {
    if (!tpl || !tpl.imageUrl) throw new Error('Template tidak memiliki gambar frame.');
    const cacheKey = `${tpl.id || tpl.imageUrl}_${tpl.width || 0}x${tpl.height || 0}_${tpl.chromaKey ? 1 : 0}`;
    if (keyedFrameCache.has(cacheKey)) return keyedFrameCache.get(cacheKey);

    const tImg = await loadImageCached(tpl.imageUrl);
    const natW = tImg.naturalWidth || tpl.width || 1200;
    const natH = tImg.naturalHeight || tpl.height || 1800;

    // Jamin kanvas hasil minimal 2100px sisi panjang (atau maksimal 2100px agar tajam saat di-zoom di HP namun tetap ringan)
    const targetLong = (String(tpl.orientation || '').toLowerCase() === 'strip') ? 1800 : 2100;
    const natLong = Math.max(natW, natH);
    const dimScale = natLong > 0
      ? (natLong < targetLong ? Math.min(2.0, targetLong / natLong) : (targetLong / natLong))
      : 1;
    const tplWidth = Math.max(300, Math.round(natW * dimScale));
    const tplHeight = Math.max(300, Math.round(natH * dimScale));

    const refW = tpl.width || natW;
    const refH = tpl.height || natH;
    const scaleX = refW ? (tplWidth / refW) : 1;
    const scaleY = refH ? (tplHeight / refH) : 1;

    let slots = Array.isArray(tpl.slots) && tpl.slots.length > 0
      ? tpl.slots.map((s, idx) => ({
          id: s.id || `slot_${idx + 1}`,
          pose_index: parseInt(s.pose_index, 10) || (idx + 1),
          x: Math.round((Number(s.x) || 0) * scaleX),
          y: Math.round((Number(s.y) || 0) * scaleY),
          width: Math.max(40, Math.round((Number(s.width) || 200) * scaleX)),
          height: Math.max(40, Math.round((Number(s.height) || 200) * scaleY)),
          rotation: Number(s.rotation) || 0
        }))
      : [];

    const frameCanvas = document.createElement('canvas');
    frameCanvas.width = tplWidth;
    frameCanvas.height = tplHeight;
    const fCtx = frameCanvas.getContext('2d');
    fCtx.imageSmoothingEnabled = true;
    fCtx.imageSmoothingQuality = 'high';
    fCtx.drawImage(tImg, 0, 0, tplWidth, tplHeight);

    const useChromaKey = Boolean(tpl.chromaKey || /\.svg(\?|$)/i.test(tpl.imageUrl || ''));

    try {
      const frameImgData = fCtx.getImageData(0, 0, tplWidth, tplHeight);
      const data = frameImgData.data;

      // Jika template belum punya definisi slot, deteksi area lubang transparan/hijau otomatis
      if (slots.length === 0) {
        let minX = tplWidth, maxX = 0, minY = tplHeight, maxY = 0, holeCount = 0;
        for (let y = 0; y < tplHeight; y += 4) {
          for (let x = 0; x < tplWidth; x += 4) {
            const idx = (y * tplWidth + x) * 4;
            const isHole = data[idx + 3] < 50 || (useChromaKey && isChromaGreen(data[idx], data[idx + 1], data[idx + 2], data[idx + 3]));
            if (isHole) {
              holeCount++;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (holeCount > 50 && maxX > minX + 40 && maxY > minY + 40) {
          slots = [{ id: 'slot_1', pose_index: 1, x: minX, y: minY, width: maxX - minX, height: maxY - minY, rotation: 0 }];
        } else {
          slots = [{
            id: 'slot_1',
            pose_index: 1,
            x: Math.round(tplWidth * 0.07),
            y: Math.round(tplHeight * 0.12),
            width: Math.round(tplWidth * 0.86),
            height: Math.round(tplHeight * 0.72),
            rotation: 0
          }];
        }
      }

      // Jika single-slot dengan chromaKey aktif, pastikan ukuran slot mencakup seluruh area hijau agar tidak menyisakan tepi hijau
      if (useChromaKey && slots.length === 1) {
        let minGX = tplWidth, maxGX = 0, minGY = tplHeight, maxGY = 0, greenCount = 0;
        const step = 6;
        for (let y = 0; y < tplHeight; y += step) {
          for (let x = 0; x < tplWidth; x += step) {
            const idx = (y * tplWidth + x) * 4;
            if (isChromaGreen(data[idx], data[idx + 1], data[idx + 2], data[idx + 3])) {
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
          if (gW > slots[0].width * 1.15 || gH > slots[0].height * 1.15) {
            slots = [{ id: slots[0].id || 'slot_1', pose_index: 1, x: minGX, y: minGY, width: gW, height: gH, rotation: slots[0].rotation || 0 }];
          }
        }
      }

      // Lubangi setiap area slot (chroma green atau placeholder solid color) tanpa merusak ornamen luar
      const pad = 2;
      for (const slot of slots) {
        const sx0 = Math.max(0, Math.floor(slot.x));
        const ex0 = Math.min(tplWidth, Math.ceil(slot.x + slot.width));
        const sy0 = Math.max(0, Math.floor(slot.y));
        const ey0 = Math.min(tplHeight, Math.ceil(slot.y + slot.height));

        let sampled = 0, transCount = 0, greenCount = 0;
        for (let y = sy0; y < ey0; y += 4) {
          for (let x = sx0; x < ex0; x += 4) {
            const idx = (y * tplWidth + x) * 4;
            sampled++;
            if (data[idx + 3] < 50) transCount++;
            else if (useChromaKey && isChromaGreen(data[idx], data[idx + 1], data[idx + 2], data[idx + 3])) greenCount++;
          }
        }

        if (useChromaKey) {
          const startX = Math.max(0, Math.floor(slot.x - pad));
          const endX = Math.min(tplWidth, Math.ceil(slot.x + slot.width + pad));
          const startY = Math.max(0, Math.floor(slot.y - pad));
          const endY = Math.min(tplHeight, Math.ceil(slot.y + slot.height + pad));
          for (let y = startY; y < endY; y++) {
            for (let x = startX; x < endX; x++) {
              const idx = (y * tplWidth + x) * 4;
              if (isChromaGreen(data[idx], data[idx + 1], data[idx + 2], data[idx + 3])) {
                data[idx + 3] = 0;
              }
            }
          }
        }

        if (sampled > 0 && (transCount / sampled) < 0.05 && (!useChromaKey || (greenCount / sampled) < 0.05)) {
          const cx = Math.min(tplWidth - 1, Math.max(0, Math.floor(slot.x + slot.width / 2)));
          const cy = Math.min(tplHeight - 1, Math.max(0, Math.floor(slot.y + slot.height / 2)));
          const cIdx = (cy * tplWidth + cx) * 4;
          const bgR = data[cIdx], bgG = data[cIdx + 1], bgB = data[cIdx + 2];
          let matchCount = 0;
          for (let y = sy0; y < ey0; y += 4) {
            for (let x = sx0; x < ex0; x += 4) {
              const idx = (y * tplWidth + x) * 4;
              const diff = Math.abs(data[idx] - bgR) + Math.abs(data[idx + 1] - bgG) + Math.abs(data[idx + 2] - bgB);
              if (diff <= 45) matchCount++;
            }
          }
          if ((matchCount / sampled) >= 0.35) {
            for (let y = sy0; y < ey0; y++) {
              for (let x = sx0; x < ex0; x++) {
                const idx = (y * tplWidth + x) * 4;
                const diff = Math.abs(data[idx] - bgR) + Math.abs(data[idx + 1] - bgG) + Math.abs(data[idx + 2] - bgB);
                if (diff <= 45) data[idx + 3] = 0;
                else if (diff <= 68) data[idx + 3] = Math.round(data[idx + 3] * ((diff - 45) / 23));
              }
            }
          }
        }
      }
      fCtx.putImageData(frameImgData, 0, 0);
    } catch (e) {
      console.warn('Frame editor keying fallback:', e);
    }

    const result = { canvas: frameCanvas, slots, width: tplWidth, height: tplHeight };
    keyedFrameCache.set(cacheKey, result);
    return result;
  }

  let activeCloseFn = null;

  function closeEditor() {
    if (typeof activeCloseFn === 'function') {
      const fn = activeCloseFn;
      activeCloseFn = null;
      fn();
    }
  }

  function open(options = {}) {
    ensureStyles();
    closeEditor();

    const {
      sessionId = '',
      eventName = 'Mafaza Photobooth',
      templates = [],
      initialTemplateId = null,
      sessionPhotos = [],
      extraGalleryPhotos = [],
      fallbackPhotoSrc = '',
      onApplyToGallery = null,
      onDownloadFile = null,
      onShareBlob = null,
      onToast = null
    } = options;

    const notify = (msg) => { if (typeof onToast === 'function') onToast(msg); };

    const validTemplates = (Array.isArray(templates) ? templates : []).filter((t) => t && t.imageUrl);
    if (validTemplates.length === 0) {
      notify('Belum ada pilihan frame tambahan untuk acara ini.');
      return;
    }

    // Kumpulkan semua foto yang bisa dipilih tamu (foto sesi ini + sesi lain milik tamu)
    const photoPool = [];
    const seenSrc = new Set();
    const pushPhoto = (item) => {
      if (!item || !item.src || seenSrc.has(item.src)) return;
      seenSrc.add(item.src);
      photoPool.push(item);
    };
    (Array.isArray(sessionPhotos) ? sessionPhotos : []).forEach((p, i) => {
      pushPhoto(typeof p === 'string' ? { src: p, label: `Pose #${i + 1}`, group: 'session' } : { src: p.src, label: p.label || `Pose #${i + 1}`, group: 'session' });
    });
    (Array.isArray(extraGalleryPhotos) ? extraGalleryPhotos : []).forEach((p, i) => {
      pushPhoto(typeof p === 'string' ? { src: p, label: `Sesi Lain #${i + 1}`, group: 'extra' } : { src: p.src, label: p.label || `Sesi Lain #${i + 1}`, group: 'extra' });
    });
    if (photoPool.length === 0 && fallbackPhotoSrc) {
      pushPhoto({ src: fallbackPhotoSrc, label: 'Foto Utama', group: 'session' });
    }
    if (photoPool.length === 0) {
      notify('Belum ada foto yang bisa diatur.');
      return;
    }

    let selectedTemplateIdx = Math.max(0, validTemplates.findIndex((t) => t.id && t.id === initialTemplateId));
    let activeTab = 'frames'; // 'frames' | 'photos' | 'filters'
    let activeSlotIdx = 0;
    let activeFilterId = 'normal';
    let adjustDrawerOpen = window.innerWidth > 780;
    let preparedFrame = null;
    let slotAssignments = []; // array of index in photoPool
    let slotTransforms = [];  // array of { zoom, panX, panY, mirror }
    let localUploadUrls = [];
    let isExporting = false;

    const overlay = document.createElement('div');
    overlay.id = 'gfeModalOverlay';
    overlay.innerHTML = `
      <div class="gfe-shell" onclick="event.stopPropagation()">
        <div class="gfe-header">
          <div class="gfe-header-title">
            <h3>🎨 Ganti Frame &amp; Atur Foto</h3>
            <small>Bebas pilih frame acara &amp; pose favorit untuk upload sosmed!</small>
          </div>
          <div class="gfe-header-actions">
            <button type="button" class="gfe-mini-btn" id="gfeBtnReset">↺ Reset</button>
            <button type="button" class="gfe-close-btn" id="gfeBtnClose" aria-label="Tutup">✕</button>
          </div>
        </div>

        <div class="gfe-body">
          <div class="gfe-preview-pane">
            <div class="gfe-canvas-wrap">
              <canvas id="gfePreviewCanvas"></canvas>
            </div>
            <div class="gfe-preview-hint" id="gfePreviewHint">
              👆 Ketuk foto untuk pilih slot • Geser jari untuk atur posisi
            </div>
          </div>

          <div class="gfe-controls-pane">
            <div class="gfe-tabs">
              <button type="button" class="gfe-tab-btn active" data-gfetab="frames">🖼️ Frame (${validTemplates.length})</button>
              <button type="button" class="gfe-tab-btn" data-gfetab="photos">📸 Ganti Foto</button>
              <button type="button" class="gfe-tab-btn" data-gfetab="filters">✨ Warna</button>
            </div>

            <div class="gfe-tab-panel" id="gfePanelFrames"></div>
            <div class="gfe-tab-panel" id="gfePanelPhotos" style="display: none;"></div>
            <div class="gfe-tab-panel" id="gfePanelFilters" style="display: none;"></div>
          </div>
        </div>

        <div class="gfe-footer">
          <div class="gfe-footer-main">
            <button type="button" class="gfe-action-btn coral" id="gfeBtnShare">📲 Share ke Sosmed</button>
            <button type="button" class="gfe-action-btn teal" id="gfeBtnDownload">⬇️ Simpan HD</button>
          </div>
          ${typeof onApplyToGallery === 'function' ? `
            <button type="button" class="gfe-action-btn outline" id="gfeBtnApplyCard" title="Pasang sementara di kartu galeri untuk preview / Boomerang">
              ✅ Pasang di Galeri
            </button>
          ` : ''}
        </div>
      </div>
      <input type="file" id="gfeHiddenFileInput" accept="image/*" style="display: none;">
    `;

    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    const previewCanvas = overlay.querySelector('#gfePreviewCanvas');
    const previewHint = overlay.querySelector('#gfePreviewHint');
    const panelFrames = overlay.querySelector('#gfePanelFrames');
    const panelPhotos = overlay.querySelector('#gfePanelPhotos');
    const panelFilters = overlay.querySelector('#gfePanelFilters');
    const fileInput = overlay.querySelector('#gfeHiddenFileInput');
    const btnShare = overlay.querySelector('#gfeBtnShare');
    const btnDownload = overlay.querySelector('#gfeBtnDownload');
    const btnApplyCard = overlay.querySelector('#gfeBtnApplyCard');

    let onWinMouseMove = null;
    const cleanup = () => {
      if (onWinMouseMove) window.removeEventListener('mousemove', onWinMouseMove);
      window.removeEventListener('mouseup', onPointerUp);
      localUploadUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
      localUploadUrls = [];
      try { overlay.remove(); } catch (e) {}
      document.body.style.overflow = '';
    };
    activeCloseFn = cleanup;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeEditor();
    });
    overlay.querySelector('#gfeBtnClose').onclick = () => closeEditor();

    function getActiveFilterCss() {
      const found = FILTER_PRESETS.find((f) => f.id === activeFilterId);
      return found ? found.css : 'none';
    }

    function initSlotsForPreparedFrame(forceReset = false) {
      const slots = (preparedFrame && preparedFrame.slots) || [];
      if (forceReset || slotAssignments.length !== slots.length) {
        slotAssignments = slots.map((s, idx) => {
          const preferred = (parseInt(s.pose_index, 10) || (idx + 1)) - 1;
          if (preferred >= 0 && preferred < photoPool.length) return preferred;
          return idx % photoPool.length;
        });
      }
      if (forceReset || slotTransforms.length !== slots.length) {
        slotTransforms = slots.map(() => ({ zoom: 1.0, panX: 0, panY: 0, mirror: false }));
      }
      if (activeSlotIdx >= slots.length) activeSlotIdx = 0;
    }

    async function renderCompositeOnCanvas(targetCanvas, showSelectionOverlay = true) {
      if (!preparedFrame) return;
      const { canvas: frameCanvas, slots, width: w, height: h } = preparedFrame;
      if (targetCanvas.width !== w || targetCanvas.height !== h) {
        targetCanvas.width = w;
        targetCanvas.height = h;
      }
      const ctx = targetCanvas.getContext('2d');
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);

      const filterCss = getActiveFilterCss();

      // 1. Gambar foto di tiap slot dengan crop cover + zoom + pan + mirror + filter
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        const photoIdx = slotAssignments[i] !== undefined ? slotAssignments[i] : (i % photoPool.length);
        const photoItem = photoPool[photoIdx] || photoPool[0];
        if (!photoItem) continue;

        let pImg = null;
        try {
          pImg = await loadImageCached(photoItem.src);
        } catch (e) {
          continue;
        }
        if (!pImg || !pImg.naturalWidth || !pImg.naturalHeight) continue;

        const tr = slotTransforms[i] || { zoom: 1.0, panX: 0, panY: 0, mirror: false };
        const bleed = 3;
        const cx = slot.x + slot.width / 2;
        const cy = slot.y + slot.height / 2;
        const clipW = slot.width + bleed * 2;
        const clipH = slot.height + bleed * 2;

        ctx.save();
        ctx.translate(cx, cy);
        if (slot.rotation) {
          ctx.rotate((slot.rotation * Math.PI) / 180);
        }
        ctx.beginPath();
        ctx.rect(-clipW / 2, -clipH / 2, clipW, clipH);
        ctx.clip();

        if (tr.mirror) {
          ctx.scale(-1, 1);
        }

        // Gunakan MafazaPhotoFilters (pixel-level fallback otomatis untuk iOS Safari / Chrome iOS
        // karena WebKit mengabaikan ctx.filter!), dengan fallback pixel lokal jika belum termuat.
        let drawableImg = pImg;
        if (activeFilterId && activeFilterId !== 'normal') {
          if (window.MafazaPhotoFilters && typeof window.MafazaPhotoFilters.renderStyledCanvas === 'function') {
            const styled = window.MafazaPhotoFilters.renderStyledCanvas(pImg, activeFilterId, {
              intensity: 1.0,
              maxDim: showSelectionOverlay ? 1080 : 2100,
              cacheKey: photoItem.src
            });
            if (styled) drawableImg = styled;
          } else if (filterCss && filterCss !== 'none' && 'filter' in ctx) {
            ctx.filter = filterCss;
          }
        }

        const srcW = drawableImg.naturalWidth || drawableImg.width || pImg.naturalWidth;
        const srcH = drawableImg.naturalHeight || drawableImg.height || pImg.naturalHeight;
        const baseScale = Math.max(clipW / srcW, clipH / srcH);
        const finalScale = baseScale * (tr.zoom || 1.0);
        const drawW = srcW * finalScale;
        const drawH = srcH * finalScale;
        const maxPanX = Math.max(0, (drawW - clipW) / 2) + clipW * 0.22;
        const maxPanY = Math.max(0, (drawH - clipH) / 2) + clipH * 0.22;
        const offsetX = (tr.mirror ? -1 : 1) * ((tr.panX || 0) / 100) * maxPanX;
        const offsetY = ((tr.panY || 0) / 100) * maxPanY;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(drawableImg, -drawW / 2 + offsetX, -drawH / 2 + offsetY, drawW, drawH);
        ctx.restore();
      }

      // 2. Tempel bingkai frame acara di layer atas
      ctx.drawImage(frameCanvas, 0, 0, w, h);

      // 3. Highlight slot aktif HANYA di preview (tidak ikut saat simpan/share!)
      if (showSelectionOverlay && slots.length > 0 && activeTab === 'photos') {
        const s = slots[activeSlotIdx];
        if (s) {
          ctx.save();
          ctx.strokeStyle = '#E6786B';
          ctx.lineWidth = Math.max(5, Math.round(Math.max(w, h) * 0.006));
          ctx.setLineDash([14, 8]);
          ctx.strokeRect(s.x + 2, s.y + 2, s.width - 4, s.height - 4);
          ctx.setLineDash([]);

          // Badge nomor slot di pojok kiri atas slot aktif
          const badgeH = Math.max(30, Math.round(Math.max(w, h) * 0.032));
          const fontSize = Math.round(badgeH * 0.54);
          const label = `Slot #${activeSlotIdx + 1}`;
          ctx.font = `800 ${fontSize}px Poppins, sans-serif`;
          const badgeW = ctx.measureText(label).width + fontSize * 1.4;
          ctx.fillStyle = '#E6786B';
          ctx.fillRect(s.x + 6, s.y + 6, badgeW, badgeH);
          ctx.fillStyle = '#fff';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, s.x + 6 + fontSize * 0.7, s.y + 6 + badgeH / 2 + 1);
          ctx.restore();
        }
      }
    }

    function renderFramesPanel() {
      panelFrames.innerHTML = `
        <div style="font-size: 12px; color: #8C7569; margin-bottom: 10px; line-height: 1.4;">
          Pilih desain frame acara di bawah — fotomu langsung terpasang otomatis!
        </div>
        <div class="gfe-frame-grid">
          ${validTemplates.map((tpl, idx) => {
            const isActive = idx === selectedTemplateIdx;
            const isOrigin = tpl.id && tpl.id === initialTemplateId;
            const slotCount = (Array.isArray(tpl.slots) && tpl.slots.length > 0) ? tpl.slots.length : 1;
            const orientLabel = tpl.orientation === 'strip'
              ? 'Strip'
              : (tpl.orientation === 'landscape' ? 'Lanskap' : (tpl.orientation === 'square' ? 'Square' : 'Potret'));
            return `
              <div class="gfe-frame-card ${isActive ? 'active' : ''}" data-frameidx="${idx}">
                ${isOrigin ? '<span class="gfe-origin-tag">Asli</span>' : ''}
                ${isActive ? '<span class="gfe-frame-check">✓</span>' : ''}
                <div class="gfe-frame-thumb-box">
                  <img src="${escHtml(tpl.imageUrl)}" alt="${escHtml(tpl.name || 'Frame')}" loading="lazy">
                </div>
                <div class="gfe-frame-name">${escHtml(tpl.name || `Frame #${idx + 1}`)}</div>
                <div class="gfe-frame-meta">${slotCount} Foto • ${orientLabel}</div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      panelFrames.querySelectorAll('.gfe-frame-card').forEach((card) => {
        card.onclick = async () => {
          const idx = parseInt(card.getAttribute('data-frameidx'), 10);
          if (isNaN(idx) || idx === selectedTemplateIdx) return;
          selectedTemplateIdx = idx;
          await selectTemplateAndRender(false);
        };
      });
    }

    function renderPhotosPanel() {
      const slots = (preparedFrame && preparedFrame.slots) || [];
      const currentPhotoIdx = slotAssignments[activeSlotIdx] ?? 0;
      const tr = slotTransforms[activeSlotIdx] || { zoom: 1.0, panX: 0, panY: 0, mirror: false };

      panelPhotos.innerHTML = `
        ${slots.length > 1 ? `
          <div style="font-size: 11.5px; font-weight: 700; color: #8C7569; margin-bottom: 6px;">
            1. Pilih kotak slot yang ingin diganti fotonya:
          </div>
          <div class="gfe-slot-pills">
            ${slots.map((_, sIdx) => `
              <button type="button" class="gfe-slot-pill ${sIdx === activeSlotIdx ? 'active' : ''}" data-slotidx="${sIdx}">
                Slot #${sIdx + 1}
              </button>
            `).join('')}
            ${photoPool.length >= 2 ? `
              <button type="button" class="gfe-mini-btn" id="gfeBtnShuffleSlots" style="margin-left: auto;">🔀 Tukar Urutan</button>
            ` : ''}
          </div>
        ` : ''}

        <div style="font-size: 11.5px; font-weight: 700; color: #8C7569; margin-bottom: 6px;">
          ${slots.length > 1 ? `2. Pilih foto untuk <strong>Slot #${activeSlotIdx + 1}</strong>:` : 'Pilih foto yang ingin dipasang di frame:'}
        </div>

        <div class="gfe-photo-grid">
          ${photoPool.map((p, pIdx) => `
            <button type="button" class="gfe-photo-tile ${pIdx === currentPhotoIdx ? 'active' : ''}" data-photoidx="${pIdx}">
              <img src="${escHtml(p.src)}" alt="${escHtml(p.label)}">
              <span class="gfe-photo-tile-label">${escHtml(p.label)}</span>
            </button>
          `).join('')}
          <button type="button" class="gfe-upload-tile" id="gfeBtnPickLocal">
            <span style="font-size: 20px;">➕</span>
            <span>Dari Galeri HP</span>
          </button>
        </div>

        <button type="button" class="gfe-adjust-toggle-btn" id="gfeBtnToggleAdjust">
          <span>✂️ Atur Zoom, Posisi &amp; Balik Foto ${slots.length > 1 ? `(Slot #${activeSlotIdx + 1})` : ''}</span>
          <span>${adjustDrawerOpen ? 'Tutup ▲' : 'Buka ▼'}</span>
        </button>

        <div class="gfe-adjust-box" id="gfeAdjustBox" style="display: ${adjustDrawerOpen ? 'flex' : 'none'};">
          <div style="display: flex; align-items: center; justify-content: flex-end; gap: 6px;">
            <button type="button" class="gfe-mini-btn" id="gfeBtnMirrorSlot">${tr.mirror ? '🪞 Balik: ON' : '🪞 Balik'}</button>
            <button type="button" class="gfe-mini-btn" id="gfeBtnResetSlot">↺ Reset</button>
          </div>

          <div class="gfe-slider-row">
            <span>🔍 Zoom</span>
            <input type="range" id="gfeRangeZoom" min="100" max="240" value="${Math.round((tr.zoom || 1) * 100)}">
            <span id="gfeValZoom">${Math.round((tr.zoom || 1) * 100)}%</span>
          </div>
          <div class="gfe-slider-row">
            <span>↔️ Kiri/Kanan</span>
            <input type="range" id="gfeRangePanX" min="-100" max="100" value="${Math.round(tr.panX || 0)}">
            <span id="gfeValPanX">${Math.round(tr.panX || 0)}</span>
          </div>
          <div class="gfe-slider-row">
            <span>↕️ Atas/Bawah</span>
            <input type="range" id="gfeRangePanY" min="-100" max="100" value="${Math.round(tr.panY || 0)}">
            <span id="gfeValPanY">${Math.round(tr.panY || 0)}</span>
          </div>
        </div>
      `;

      const toggleAdjBtn = panelPhotos.querySelector('#gfeBtnToggleAdjust');
      if (toggleAdjBtn) {
        toggleAdjBtn.onclick = () => {
          adjustDrawerOpen = !adjustDrawerOpen;
          renderPhotosPanel();
        };
      }

      panelPhotos.querySelectorAll('.gfe-slot-pill').forEach((btn) => {
        btn.onclick = () => {
          activeSlotIdx = parseInt(btn.getAttribute('data-slotidx'), 10) || 0;
          renderPhotosPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        };
      });

      const shuffleBtn = panelPhotos.querySelector('#gfeBtnShuffleSlots');
      if (shuffleBtn) {
        shuffleBtn.onclick = () => {
          if (slotAssignments.length >= 2) {
            const first = slotAssignments.shift();
            slotAssignments.push(first);
          } else {
            slotAssignments[0] = ((slotAssignments[0] || 0) + 1) % photoPool.length;
          }
          renderPhotosPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        };
      }

      panelPhotos.querySelectorAll('.gfe-photo-tile').forEach((btn) => {
        btn.onclick = () => {
          const pIdx = parseInt(btn.getAttribute('data-photoidx'), 10);
          if (isNaN(pIdx)) return;
          slotAssignments[activeSlotIdx] = pIdx;
          slotTransforms[activeSlotIdx] = { zoom: 1.0, panX: 0, panY: 0, mirror: false };
          renderPhotosPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        };
      });

      const pickLocalBtn = panelPhotos.querySelector('#gfeBtnPickLocal');
      if (pickLocalBtn) {
        pickLocalBtn.onclick = () => {
          fileInput.value = '';
          fileInput.click();
        };
      }

      const rangeZoom = panelPhotos.querySelector('#gfeRangeZoom');
      const rangePanX = panelPhotos.querySelector('#gfeRangePanX');
      const rangePanY = panelPhotos.querySelector('#gfeRangePanY');
      const valZoom = panelPhotos.querySelector('#gfeValZoom');
      const valPanX = panelPhotos.querySelector('#gfeValPanX');
      const valPanY = panelPhotos.querySelector('#gfeValPanY');

      if (rangeZoom) {
        rangeZoom.oninput = () => {
          const z = Number(rangeZoom.value) / 100;
          slotTransforms[activeSlotIdx].zoom = z;
          if (valZoom) valZoom.textContent = `${rangeZoom.value}%`;
          renderCompositeOnCanvas(previewCanvas, true);
        };
      }
      if (rangePanX) {
        rangePanX.oninput = () => {
          slotTransforms[activeSlotIdx].panX = Number(rangePanX.value);
          if (valPanX) valPanX.textContent = rangePanX.value;
          renderCompositeOnCanvas(previewCanvas, true);
        };
      }
      if (rangePanY) {
        rangePanY.oninput = () => {
          slotTransforms[activeSlotIdx].panY = Number(rangePanY.value);
          if (valPanY) valPanY.textContent = rangePanY.value;
          renderCompositeOnCanvas(previewCanvas, true);
        };
      }
      const btnMirror = panelPhotos.querySelector('#gfeBtnMirrorSlot');
      if (btnMirror) {
        btnMirror.onclick = () => {
          slotTransforms[activeSlotIdx].mirror = !slotTransforms[activeSlotIdx].mirror;
          renderPhotosPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        };
      }
      const btnResetSlot = panelPhotos.querySelector('#gfeBtnResetSlot');
      if (btnResetSlot) {
        btnResetSlot.onclick = () => {
          slotTransforms[activeSlotIdx] = { zoom: 1.0, panX: 0, panY: 0, mirror: false };
          renderPhotosPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        };
      }
    }

    function renderFiltersPanel() {
      panelFilters.innerHTML = `
        <div style="font-size: 12px; color: #8C7569; margin-bottom: 10px; line-height: 1.4;">
          Tambahkan sentuhan warna estetik pada foto (warna bingkai acara tetap asli &amp; tajam).
        </div>
        <div class="gfe-filter-grid">
          ${FILTER_PRESETS.map((f) => `
            <button type="button" class="gfe-filter-card ${f.id === activeFilterId ? 'active' : ''}" data-filterid="${f.id}">
              <span style="font-size: 20px;">${f.emoji}</span>
              <span>${escHtml(f.label)}</span>
            </button>
          `).join('')}
        </div>
      `;
      panelFilters.querySelectorAll('.gfe-filter-card').forEach((btn) => {
        btn.onclick = () => {
          activeFilterId = btn.getAttribute('data-filterid') || 'normal';
          renderFiltersPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        };
      });
    }

    function setActiveTab(tab) {
      activeTab = tab;
      overlay.querySelectorAll('.gfe-tab-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-gfetab') === tab);
      });
      panelFrames.style.display = tab === 'frames' ? 'block' : 'none';
      panelPhotos.style.display = tab === 'photos' ? 'block' : 'none';
      panelFilters.style.display = tab === 'filters' ? 'block' : 'none';
      if (tab === 'photos') renderPhotosPanel();
      if (tab === 'filters') renderFiltersPanel();
      if (previewHint) {
        previewHint.textContent = tab === 'photos'
          ? '👆 Ketuk kotak foto untuk pilih slot • Geser jari untuk atur posisi'
          : '✨ Preview HD langsung siap di-upload ke IG Story, TikTok, atau WA';
      }
      renderCompositeOnCanvas(previewCanvas, true);
    }

    overlay.querySelectorAll('.gfe-tab-btn').forEach((btn) => {
      btn.onclick = () => setActiveTab(btn.getAttribute('data-gfetab') || 'frames');
    });

    // Local gallery photo upload (100% client-side, never leaves user's phone!)
    fileInput.onchange = () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const blobUrl = URL.createObjectURL(file);
      localUploadUrls.push(blobUrl);
      const newIdx = photoPool.length;
      photoPool.push({ src: blobUrl, label: 'Foto HP', group: 'local' });
      slotAssignments[activeSlotIdx] = newIdx;
      slotTransforms[activeSlotIdx] = { zoom: 1.0, panX: 0, panY: 0, mirror: false };
      renderPhotosPanel();
      renderCompositeOnCanvas(previewCanvas, true);
      notify('✅ Foto dari galeri HP dipasang ke slot!');
    };

    // Direct tap-to-select slot & drag-to-pan on preview canvas
    let dragState = null;
    function getCanvasCoords(clientX, clientY) {
      const rect = previewCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return { x: 0, y: 0 };
      return {
        x: ((clientX - rect.left) / rect.width) * previewCanvas.width,
        y: ((clientY - rect.top) / rect.height) * previewCanvas.height
      };
    }

    function findSlotAtPoint(cx, cy) {
      const slots = (preparedFrame && preparedFrame.slots) || [];
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (cx >= s.x && cx <= s.x + s.width && cy >= s.y && cy <= s.y + s.height) {
          return i;
        }
      }
      return -1;
    }

    const onPointerDown = (clientX, clientY) => {
      const pt = getCanvasCoords(clientX, clientY);
      const hit = findSlotAtPoint(pt.x, pt.y);
      if (hit !== -1) {
        activeSlotIdx = hit;
        if (activeTab !== 'photos') setActiveTab('photos');
        else {
          renderPhotosPanel();
          renderCompositeOnCanvas(previewCanvas, true);
        }
        const tr = slotTransforms[activeSlotIdx] || { zoom: 1, panX: 0, panY: 0, mirror: false };
        dragState = { startX: clientX, startY: clientY, origPanX: tr.panX || 0, origPanY: tr.panY || 0 };
      }
    };

    const onPointerMove = (clientX, clientY) => {
      if (!dragState) return;
      const rect = previewCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dxPct = ((clientX - dragState.startX) / Math.max(80, rect.width * 0.45)) * 100;
      const dyPct = ((clientY - dragState.startY) / Math.max(80, rect.height * 0.45)) * 100;
      const nextX = Math.max(-100, Math.min(100, Math.round(dragState.origPanX + dxPct)));
      const nextY = Math.max(-100, Math.min(100, Math.round(dragState.origPanY + dyPct)));
      slotTransforms[activeSlotIdx].panX = nextX;
      slotTransforms[activeSlotIdx].panY = nextY;
      const rX = panelPhotos.querySelector('#gfeRangePanX');
      const rY = panelPhotos.querySelector('#gfeRangePanY');
      const vX = panelPhotos.querySelector('#gfeValPanX');
      const vY = panelPhotos.querySelector('#gfeValPanY');
      if (rX) rX.value = String(nextX);
      if (rY) rY.value = String(nextY);
      if (vX) vX.textContent = String(nextX);
      if (vY) vY.textContent = String(nextY);
      renderCompositeOnCanvas(previewCanvas, true);
    };

    const onPointerUp = () => { dragState = null; };

    onWinMouseMove = (e) => { if (dragState) onPointerMove(e.clientX, e.clientY); };
    previewCanvas.addEventListener('mousedown', (e) => onPointerDown(e.clientX, e.clientY));
    window.addEventListener('mousemove', onWinMouseMove);
    window.addEventListener('mouseup', onPointerUp);

    previewCanvas.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length === 1) {
        const pt = getCanvasCoords(e.touches[0].clientX, e.touches[0].clientY);
        const hit = findSlotAtPoint(pt.x, pt.y);
        if (hit !== -1) {
          activeSlotIdx = hit;
          if (activeTab !== 'photos') setActiveTab('photos');
          else {
            renderPhotosPanel();
            renderCompositeOnCanvas(previewCanvas, true);
          }
          // Hanya aktifkan drag-pan di sentuhan HP jika panel Atur Zoom & Posisi sedang dibuka agar scroll halaman tetap lancar!
          if (adjustDrawerOpen) {
            const tr = slotTransforms[activeSlotIdx] || { zoom: 1, panX: 0, panY: 0, mirror: false };
            dragState = { startX: e.touches[0].clientX, startY: e.touches[0].clientY, origPanX: tr.panX || 0, origPanY: tr.panY || 0 };
          }
        }
      }
    }, { passive: true });
    previewCanvas.addEventListener('touchmove', (e) => {
      if (dragState && adjustDrawerOpen && e.touches && e.touches.length === 1) {
        e.preventDefault();
        onPointerMove(e.touches[0].clientX, e.touches[0].clientY);
      }
    }, { passive: false });
    previewCanvas.addEventListener('touchend', onPointerUp);

    async function selectTemplateAndRender(forceResetSlots = false) {
      const tpl = validTemplates[selectedTemplateIdx] || validTemplates[0];
      renderFramesPanel();
      try {
        preparedFrame = await prepareTemplateCanvas(tpl);
        initSlotsForPreparedFrame(forceResetSlots);
        if (activeTab === 'photos') renderPhotosPanel();
        await renderCompositeOnCanvas(previewCanvas, true);
      } catch (e) {
        console.error('Frame editor load error:', e);
        notify('Gagal memuat gambar frame. Coba pilih frame lain.');
      }
    }

    overlay.querySelector('#gfeBtnReset').onclick = async () => {
      selectedTemplateIdx = Math.max(0, validTemplates.findIndex((t) => t.id && t.id === initialTemplateId));
      activeFilterId = 'normal';
      activeSlotIdx = 0;
      await selectTemplateAndRender(true);
      if (activeTab === 'filters') renderFiltersPanel();
      notify('↺ Pengaturan dikembalikan ke tampilan awal.');
    };

    async function buildCleanExportBlob() {
      const exportCanvas = document.createElement('canvas');
      await renderCompositeOnCanvas(exportCanvas, false);
      const dataUrl = exportCanvas.toDataURL('image/jpeg', 0.94);
      const blob = await new Promise((resolve) => exportCanvas.toBlob(resolve, 'image/jpeg', 0.94));
      return { blob, dataUrl };
    }

    btnDownload.onclick = async () => {
      if (isExporting) return;
      isExporting = true;
      const orig = btnDownload.innerHTML;
      btnDownload.innerHTML = '⏳ Menyiapkan HD...';
      try {
        const { blob } = await buildCleanExportBlob();
        const tplName = String((validTemplates[selectedTemplateIdx] && validTemplates[selectedTemplateIdx].name) || 'Frame')
          .replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 28);
        const fname = `Mafaza_${tplName}_${sessionId || Date.now()}.jpg`;
        if (typeof onDownloadFile === 'function') {
          await onDownloadFile(blob, fname, 'image/jpeg');
        } else {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fname;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        }
      } catch (e) {
        notify('Gagal menyimpan foto HD.');
      } finally {
        btnDownload.innerHTML = orig;
        isExporting = false;
      }
    };

    btnShare.onclick = async () => {
      if (isExporting) return;
      isExporting = true;
      const orig = btnShare.innerHTML;
      btnShare.innerHTML = '⏳ Menyiapkan...';
      try {
        const { blob } = await buildCleanExportBlob();
        const fname = `Mafaza_Custom_${sessionId || Date.now()}.jpg`;
        const shareText = `Foto seru di ${eventName}! ✨📸`;
        if (typeof onShareBlob === 'function') {
          await onShareBlob(blob, fname, 'image/jpeg', shareText);
        } else if (navigator.canShare && typeof navigator.share === 'function') {
          const file = new File([blob], fname, { type: 'image/jpeg' });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({ files: [file], title: eventName, text: shareText });
            return;
          }
          await btnDownload.onclick();
        } else {
          notify('Foto HD disimpan — siap di-upload ke IG Story / TikTok!');
          if (typeof onDownloadFile === 'function') await onDownloadFile(blob, fname, 'image/jpeg');
        }
      } catch (e) {
        if (!e || e.name !== 'AbortError') {
          notify('Gagal membuka menu bagikan, menyimpan foto HD...');
        }
      } finally {
        btnShare.innerHTML = orig;
        isExporting = false;
      }
    };

    if (btnApplyCard && typeof onApplyToGallery === 'function') {
      btnApplyCard.onclick = async () => {
        if (isExporting) return;
        isExporting = true;
        btnApplyCard.innerHTML = '⏳ Memasang...';
        try {
          const { blob, dataUrl } = await buildCleanExportBlob();
          const chosenTpl = validTemplates[selectedTemplateIdx];
          const chosenPhotoUrls = slotAssignments.map((idx) => (photoPool[idx] ? photoPool[idx].src : photoPool[0].src));
          onApplyToGallery({
            blob,
            dataUrl,
            template: chosenTpl,
            photoUrls: chosenPhotoUrls
          });
          notify(`✅ Frame "${chosenTpl.name || 'Baru'}" dipasang di galeri! Siap Simpan/Boomerang.`);
          closeEditor();
        } catch (e) {
          notify('Gagal menerapkan frame ke galeri.');
        } finally {
          isExporting = false;
        }
      };
    }

    // Boot initial render
    selectTemplateAndRender(true);
  }

  window.MafazaGalleryFrameEditor = {
    open,
    close: closeEditor,
    prepareTemplateCanvas
  };
})();
