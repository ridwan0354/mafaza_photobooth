/**
 * MAFAZA ADMIN — UPLOAD FOTO MANUAL (1 SESI) DENGAN KOMPRESI BROWSER & PILIH FRAME
 * ---------------------------------------------------------------------------------
 * - Mengompres gambar langsung di browser (Canvas + EXIF-aware createImageBitmap)
 *   sebelum dikirim ke server sehingga hemat kuota & aman untuk RAM VPS.
 * - Mendukung upload 1 s/d 20 foto menjadi 1 sesi lengkap (raw_capture + final_photo).
 * - Mendukung pilih frame langsung (live preview) atau upload polos lalu pilih/ganti
 *   frame kapan saja dari Menu Foto / Galeri Khusus.
 */
(function () {
  if (typeof window === 'undefined') return;

  const PRESETS = {
    standard: { maxDim: 1920, quality: 0.85, label: 'Standar Print HD' },
    light: { maxDim: 1440, quality: 0.78, label: 'Hemat Data' },
    high: { maxDim: 2200, quality: 0.90, label: 'Kualitas Tinggi 5R' }
  };

  const MAX_PHOTOS_PER_SESSION = 20;

  const state = {
    items: [], // [{ id, origFile, origName, origSize, compressedBlob, compressedSize, width, height, previewUrl, compressing }]
    templates: [],
    selectedEventId: '',
    selectedTemplateId: '', // '' = Tanpa Frame
    lastUploaded: null,
    historyRows: [],
    isUploading: false,
    dropzoneBound: false,
    renderSeq: 0,
    frameCache: new Map(),
    imgCache: new Map()
  };

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function notifyToast(msg, type = 'info', duration = 3500) {
    if (typeof window.pbToast === 'function') {
      window.pbToast(msg, type, duration);
    } else {
      console.log(`[ManualUpload:${type}]`, msg);
    }
  }

  function getAdminCtx() {
    if (typeof window.getAdminManualUploadContext === 'function') {
      return window.getAdminManualUploadContext();
    }
    return {
      events: [],
      activeEventId: '',
      isMaster: true,
      scopedEventId: null,
      templates: []
    };
  }

  function getPreset() {
    const sel = document.getElementById('muCompressPreset');
    const key = (sel && sel.value) || 'standard';
    return PRESETS[key] || PRESETS.standard;
  }

  // ===================== BROWSER IMAGE COMPRESSOR =====================
  async function decodeImageSource(fileOrUrl) {
    const isBlob = fileOrUrl instanceof Blob;
    if (isBlob && typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(fileOrUrl, { imageOrientation: 'from-image' });
        return { source: bmp, width: bmp.width, height: bmp.height, cleanup: () => { try { bmp.close(); } catch (_) {} } };
      } catch (_) {}
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (!isBlob) img.crossOrigin = 'anonymous';
      const objUrl = isBlob ? URL.createObjectURL(fileOrUrl) : null;
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: () => { if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (_) {} } }
        });
      };
      img.onerror = () => {
        if (objUrl) { try { URL.revokeObjectURL(objUrl); } catch (_) {} }
        reject(new Error('Gagal membaca file gambar'));
      };
      img.src = objUrl || fileOrUrl;
    });
  }

  async function compressImageFile(file, preset) {
    const { maxDim, quality } = preset || PRESETS.standard;
    const decoded = await decodeImageSource(file);
    try {
      const origW = decoded.width || 1200;
      const origH = decoded.height || 900;
      let targetW = origW;
      let targetH = origH;
      if (origW > maxDim || origH > maxDim) {
        const ratio = Math.min(maxDim / origW, maxDim / origH);
        targetW = Math.max(1, Math.round(origW * ratio));
        targetH = Math.max(1, Math.round(origH * ratio));
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, targetW, targetH);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) throw new Error('Browser gagal mengompres gambar');

      // Jika file asli sudah JPEG kecil & tidak perlu resize serta lebih kecil dari hasil encode ulang, pakai asli
      const isOrigJpeg = /^image\/jpe?g$/i.test(file.type || '') || /\.jpe?g$/i.test(file.name || '');
      const finalBlob = (isOrigJpeg && targetW === origW && targetH === origH && file.size > 0 && file.size <= blob.size)
        ? file
        : blob;

      return {
        blob: finalBlob,
        width: targetW,
        height: targetH,
        size: finalBlob.size
      };
    } finally {
      decoded.cleanup();
    }
  }

  // ===================== FRAME PREPARATION & PREVIEW =====================
  function isChromaGreenPixel(r, g, b, a) {
    if (a < 20) return false;
    return (g > 110 && g > r * 1.25 && g > b * 1.25) || (g > 150 && r < 110 && b < 110);
  }

  function loadImageCached(url) {
    if (!url) return Promise.resolve(null);
    if (state.imgCache.has(url)) return state.imgCache.get(url);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
    state.imgCache.set(url, p);
    return p;
  }

  async function prepareFrame(tpl) {
    if (!tpl || !tpl.image_storage_key) return null;
    if (typeof window.prepareSpecialGalleryFrame === 'function') {
      try {
        const shared = await window.prepareSpecialGalleryFrame(tpl);
        if (shared) return shared;
      } catch (_) {}
    }

    const cacheKey = `${tpl.id}:${tpl.image_storage_key}:${Boolean(tpl.chroma_key)}:${JSON.stringify(tpl.slots || [])}`;
    if (state.frameCache.has(cacheKey)) return state.frameCache.get(cacheKey);

    const img = await loadImageCached(tpl.image_storage_key);
    if (!img) return null;

    const isSvgTpl = /\.svg(\?|$)/i.test(tpl.image_storage_key || '');
    const dbW = Number(tpl.width) || 1200;
    const dbH = Number(tpl.height) || 1800;
    const tplW = isSvgTpl ? dbW : (img.naturalWidth || dbW);
    const tplH = isSvgTpl ? dbH : (img.naturalHeight || dbH);

    const rawSlots = Array.isArray(tpl.slots) ? tpl.slots : [];
    const fitsNatural = rawSlots.every((s) =>
      (Number(s.x) || 0) >= -4 &&
      (Number(s.y) || 0) >= -4 &&
      ((Number(s.x) || 0) + (Number(s.width) || 0)) <= tplW + 4 &&
      ((Number(s.y) || 0) + (Number(s.height) || 0)) <= tplH + 4
    );
    const shouldScale = (dbW > 0 && dbH > 0) && (dbW !== tplW || dbH !== tplH) && (isSvgTpl || !fitsNatural);
    const sx = shouldScale ? (tplW / dbW) : 1;
    const sy = shouldScale ? (tplH / dbH) : 1;

    const slots = rawSlots.length > 0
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
          for (let y = sy0; y < ey0; y++) {
            for (let x = sx0; x < ex0; x++) {
              const i = (y * tplW + x) * 4;
              if (isChromaGreenPixel(data[i], data[i + 1], data[i + 2], data[i + 3])) data[i + 3] = 0;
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
    } catch (_) {}

    const result = { frameCanvas, slots, tplW, tplH };
    state.frameCache.set(cacheKey, result);
    return result;
  }

  function getSelectedTemplate() {
    if (!state.selectedTemplateId) return null;
    return state.templates.find((t) => t.id === state.selectedTemplateId) || null;
  }

  async function renderPreviewCanvas(forExport = false) {
    const seq = ++state.renderSeq;
    const canvas = document.getElementById('muPreviewCanvas');
    const placeholder = document.getElementById('muPreviewPlaceholder');
    const titleEl = document.getElementById('muPreviewTitle');
    const metaEl = document.getElementById('muPreviewMeta');

    const readyItems = state.items.filter((it) => it.previewUrl && !it.compressing);
    if (readyItems.length === 0) {
      if (canvas) canvas.style.display = 'none';
      if (placeholder) placeholder.style.display = 'block';
      if (titleEl) titleEl.textContent = '👁️ Pratinjau Hasil Sesi';
      if (metaEl) metaEl.textContent = 'Belum ada foto';
      return null;
    }

    const tpl = getSelectedTemplate();
    const loadedImgs = await Promise.all(readyItems.map((it) => loadImageCached(it.previewUrl)));
    if (!forExport && seq !== state.renderSeq) return null;

    if (!tpl) {
      // Tanpa Frame — tampilkan Pose #1 apa adanya
      const firstImg = loadedImgs[0];
      if (!firstImg || !canvas) return null;
      const w = firstImg.naturalWidth || firstImg.width || 1200;
      const h = firstImg.naturalHeight || firstImg.height || 900;
      const outCanvas = forExport ? document.createElement('canvas') : canvas;
      outCanvas.width = w;
      outCanvas.height = h;
      const ctx = outCanvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(firstImg, 0, 0, w, h);
      if (!forExport) {
        canvas.style.display = 'block';
        if (placeholder) placeholder.style.display = 'none';
        if (titleEl) titleEl.textContent = '👁️ Pratinjau Foto Polos (Pose #1)';
        if (metaEl) metaEl.textContent = `${readyItems.length} pose tersimpan · Bisa pilih frame nanti di Menu Foto`;
      }
      return outCanvas;
    }

    const prepared = await prepareFrame(tpl);
    if (!prepared) return null;
    if (!forExport && seq !== state.renderSeq) return null;

    const { frameCanvas, slots, tplW, tplH } = prepared;
    const outCanvas = forExport ? document.createElement('canvas') : canvas;
    if (!outCanvas) return null;

    // Jaga dimensi kanvas hasil minimal 2100px sisi panjang agar frame 1536x1024 tetap tajam saat di-zoom, maksimal 2400px
    let outW = tplW;
    let outH = tplH;
    const natLong = Math.max(tplW, tplH);
    const minHdLong = (String(tpl.orientation || '').toLowerCase() === 'strip' || String(tpl.paper_size || '').toLowerCase() === '2x6') ? 1800 : 2100;
    if (forExport && natLong > 0 && natLong < minHdLong) {
      const upR = Math.min(2.0, minHdLong / natLong);
      outW = Math.round(tplW * upR);
      outH = Math.round(tplH * upR);
    }
    const presetMax = forExport ? Math.max(2100, getPreset().maxDim) : 1920;
    if (forExport && (outW > presetMax || outH > presetMax)) {
      const r = Math.min(presetMax / outW, presetMax / outH);
      outW = Math.round(outW * r);
      outH = Math.round(outH * r);
    }

    outCanvas.width = outW;
    outCanvas.height = outH;
    const scaleRatioX = outW / tplW;
    const scaleRatioY = outH / tplH;
    const ctx = outCanvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const poseIdx = i % loadedImgs.length;
      const pImg = loadedImgs[poseIdx] || loadedImgs[0];
      if (!pImg) continue;

      const sx = slot.x * scaleRatioX;
      const sy = slot.y * scaleRatioY;
      const sw = slot.width * scaleRatioX;
      const sh = slot.height * scaleRatioY;

      const iw = pImg.naturalWidth || pImg.width || 1200;
      const ih = pImg.naturalHeight || pImg.height || 900;
      const coverScale = Math.max(sw / iw, sh / ih);
      const dw = iw * coverScale;
      const dh = ih * coverScale;
      const dx = sx + (sw - dw) / 2;
      const dy = sy + (sh - dh) / 2;

      ctx.save();
      ctx.beginPath();
      ctx.rect(sx - 1, sy - 1, sw + 2, sh + 2);
      ctx.clip();
      ctx.drawImage(pImg, dx, dy, dw, dh);
      ctx.restore();
    }

    ctx.drawImage(frameCanvas, 0, 0, outW, outH);

    if (!forExport) {
      canvas.style.display = 'block';
      if (placeholder) placeholder.style.display = 'none';
      if (titleEl) titleEl.textContent = `👁️ Pratinjau Frame: ${tpl.name || 'Frame'}`;
      if (metaEl) metaEl.textContent = `${slots.length} slot terisi otomatis dari ${readyItems.length} pose`;
    }
    return outCanvas;
  }

  // ===================== UI RENDERERS =====================
  function populateEventSelect() {
    const sel = document.getElementById('muEventSelect');
    if (!sel) return;
    const ctx = getAdminCtx();
    const events = Array.isArray(ctx.events) ? ctx.events : [];
    const isLocked = !ctx.isMaster && Boolean(ctx.scopedEventId);

    if (events.length === 0) {
      sel.innerHTML = '<option value="">Belum ada event</option>';
      return;
    }

    const filtered = isLocked ? events.filter((e) => e.id === ctx.scopedEventId) : events;
    sel.innerHTML = filtered.map((ev) => `<option value="${escHtml(ev.id)}">${escHtml(ev.name)}</option>`).join('');

    if (state.selectedEventId && filtered.some((e) => e.id === state.selectedEventId)) {
      sel.value = state.selectedEventId;
    } else if (ctx.activeEventId && filtered.some((e) => e.id === ctx.activeEventId)) {
      sel.value = ctx.activeEventId;
      state.selectedEventId = ctx.activeEventId;
    } else if (filtered[0]) {
      sel.value = filtered[0].id;
      state.selectedEventId = filtered[0].id;
    }
    sel.disabled = isLocked;
  }

  async function loadTemplatesPool() {
    try {
      const res = await fetch('/api/templates', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        state.templates = Array.isArray(data) ? data : [];
      }
    } catch (_) {
      const ctx = getAdminCtx();
      state.templates = Array.isArray(ctx.templates) ? ctx.templates : [];
    }
    renderTemplatePicker();
  }

  function renderTemplatePicker() {
    const strip = document.getElementById('muFrameStrip');
    if (!strip) return;
    const scope = (document.getElementById('muTplScopeSelect')?.value) || 'event';
    const evId = state.selectedEventId || '';

    let pool = state.templates || [];
    if (scope === 'event' && evId) {
      // Samakan persis dengan menu Template -> Event Ini (hanya frame milik event terpilih)
      pool = pool.filter((t) => t.event_id === evId);
    } else if (evId) {
      // Untuk "Semua Frame", urutkan frame milik event terpilih di posisi paling depan
      pool = [...pool].sort((a, b) => {
        const am = a.event_id === evId ? 0 : 1;
        const bm = b.event_id === evId ? 0 : 1;
        return am - bm;
      });
    }

    if (state.selectedTemplateId && !pool.some((t) => t.id === state.selectedTemplateId)) {
      state.selectedTemplateId = '';
    }

    const isNoneActive = !state.selectedTemplateId;
    const noneCard = `
      <div class="mu-frame-card ${isNoneActive ? 'active' : ''}" onclick="window.AdminManualUpload.selectTemplate('')" title="Upload foto polos tanpa frame — tetap bisa pilih frame nanti di Menu Foto">
        <div style="width: 100%; height: 68px; border-radius: 8px; background: var(--cream-bg); border: 1.5px dashed var(--border-soft); display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 22px;">
          🖼️
        </div>
        <div style="font-size: 11px; font-weight: 800; color: var(--caramel-brown); line-height: 1.2;">Tanpa Frame</div>
        <div style="font-size: 9.5px; color: var(--text-muted);">Pilih nanti di Foto</div>
      </div>
    `;

    const tplCards = pool.map((t) => {
      const active = state.selectedTemplateId === t.id;
      const slotCount = Array.isArray(t.slots) && t.slots.length > 0 ? t.slots.length : 1;
      const paperLbl = t.paper_size === '5x7' ? '5R' : (t.orientation === 'strip' ? 'Strip' : '4R');
      const imgUrl = t.image_storage_key || '';
      return `
        <div class="mu-frame-card ${active ? 'active' : ''}" onclick="window.AdminManualUpload.selectTemplate('${escHtml(t.id)}')" title="${escHtml(t.name || 'Frame')}">
          <div style="width: 100%; height: 68px; border-radius: 8px; background: var(--cream-bg); overflow: hidden; display: flex; align-items: center; justify-content: center; border: 1px solid var(--border-soft);">
            ${imgUrl ? `<img src="${escHtml(imgUrl)}" loading="lazy" style="max-width: 100%; max-height: 100%; object-fit: contain;">` : '🖼️'}
          </div>
          <div style="font-size: 11px; font-weight: 800; color: var(--caramel-brown); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 96px;">${escHtml(t.name || 'Frame')}</div>
          <div style="font-size: 9.5px; color: var(--dusty-teal); font-weight: 700;">${paperLbl} · ${slotCount} slot</div>
        </div>
      `;
    }).join('');

    const emptyNote = (scope === 'event' && evId && pool.length === 0)
      ? `<div style="grid-column: span 2; display: flex; align-items: center; justify-content: center; text-align: center; padding: 10px; font-size: 11px; color: var(--text-muted); background: var(--cream-bg); border-radius: 10px; border: 1px dashed var(--border-soft);">Belum ada frame khusus di event ini. Pilih "Semua Frame" atau upload frame baru di menu Template.</div>`
      : '';

    strip.innerHTML = noneCard + tplCards + emptyNote;
  }

  function renderPoseGrid() {
    const grid = document.getElementById('muPoseGrid');
    const summaryBox = document.getElementById('muCompressSummary');
    const summaryText = document.getElementById('muCompressSummaryText');
    if (!grid) return;

    if (state.items.length === 0) {
      grid.innerHTML = '';
      if (summaryBox) summaryBox.style.display = 'none';
      renderPreviewCanvas(false);
      return;
    }

    let totalOrig = 0;
    let totalComp = 0;
    let compressingCount = 0;
    state.items.forEach((it) => {
      totalOrig += it.origSize || 0;
      totalComp += it.compressedSize || 0;
      if (it.compressing) compressingCount++;
    });

    if (summaryBox && summaryText) {
      summaryBox.style.display = 'flex';
      if (compressingCount > 0) {
        summaryText.innerHTML = `⏳ Sedang mengompres <strong>${compressingCount}</strong> dari <strong>${state.items.length}</strong> foto di browser...`;
      } else {
        const savedPct = totalOrig > 0 ? Math.max(0, Math.round((1 - totalComp / totalOrig) * 100)) : 0;
        summaryText.innerHTML = `✅ <strong>${state.items.length} foto</strong> siap (1 Sesi) · Asli <strong>${formatBytes(totalOrig)}</strong> ➔ Terkompres <strong>${formatBytes(totalComp)}</strong> <span style="background: #166534; color: #fff; padding: 2px 7px; border-radius: 99px; font-size: 11px; margin-left: 4px;">Hemat ${savedPct}%</span>`;
      }
    }

    grid.innerHTML = state.items.map((it, idx) => {
      const savedPct = (it.origSize > 0 && it.compressedSize > 0)
        ? Math.max(0, Math.round((1 - it.compressedSize / it.origSize) * 100))
        : 0;
      const sizeHtml = it.compressing
        ? '<span style="color: #D97706;">⏳ Mengompres...</span>'
        : `<span style="color: #15803D;">${formatBytes(it.origSize)} → <strong>${formatBytes(it.compressedSize)}</strong>${savedPct > 0 ? ` (-${savedPct}%)` : ''}</span>`;

      return `
        <div class="mu-pose-card">
          <div class="mu-pose-thumb">
            ${it.previewUrl ? `<img src="${escHtml(it.previewUrl)}" alt="Pose ${idx + 1}">` : '<span style="font-size: 20px;">⏳</span>'}
            <span class="mu-pose-badge">Pose #${idx + 1}</span>
            <button type="button" onclick="window.AdminManualUpload.removeItem('${it.id}')" title="Hapus pose ini" style="position: absolute; top: 5px; right: 5px; width: 22px; height: 22px; border-radius: 50%; border: none; background: rgba(179,64,47,0.92); color: #fff; font-size: 11px; font-weight: 800; cursor: pointer; display: flex; align-items: center; justify-content: center;">✕</button>
          </div>
          <div style="font-size: 10.5px; font-weight: 700; color: var(--caramel-brown); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escHtml(it.origName)}">${escHtml(it.origName)}</div>
          <div style="font-size: 10px; line-height: 1.25;">${sizeHtml}</div>
          <div style="display: flex; gap: 4px; margin-top: auto;">
            <button type="button" onclick="window.AdminManualUpload.moveItem(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} style="flex: 1; padding: 3px; font-size: 11px; font-weight: 800; border-radius: 7px; border: 1px solid var(--border-soft); background: var(--cream-bg); cursor: ${idx === 0 ? 'not-allowed' : 'pointer'}; opacity: ${idx === 0 ? '0.45' : '1'};" title="Geser kiri">◀</button>
            <button type="button" onclick="window.AdminManualUpload.moveItem(${idx}, 1)" ${idx === state.items.length - 1 ? 'disabled' : ''} style="flex: 1; padding: 3px; font-size: 11px; font-weight: 800; border-radius: 7px; border: 1px solid var(--border-soft); background: var(--cream-bg); cursor: ${idx === state.items.length - 1 ? 'not-allowed' : 'pointer'}; opacity: ${idx === state.items.length - 1 ? '0.45' : '1'};" title="Geser kanan">▶</button>
          </div>
        </div>
      `;
    }).join('');

    renderPreviewCanvas(false);
  }

  // ===================== FILE HANDLING & COMPRESSION =====================
  async function handleFiles(fileList) {
    const inputEl = document.getElementById('muFileInput');
    const files = Array.from(fileList || []).filter((f) => {
      const mime = (f.type || '').toLowerCase();
      return mime.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name || '');
    });
    if (inputEl) inputEl.value = '';

    if (files.length === 0) {
      notifyToast('Pilih file gambar yang valid (JPG, PNG, atau WEBP).', 'warn');
      return;
    }

    const remaining = MAX_PHOTOS_PER_SESSION - state.items.length;
    if (remaining <= 0) {
      notifyToast(`Maksimal ${MAX_PHOTOS_PER_SESSION} foto dalam 1 sesi.`, 'warn');
      return;
    }
    const accepted = files.slice(0, remaining);
    if (files.length > remaining) {
      notifyToast(`Hanya ${remaining} foto pertama ditambahkan (batas ${MAX_PHOTOS_PER_SESSION} foto/sesi).`, 'warn');
    }

    const successBanner = document.getElementById('muSuccessBanner');
    if (successBanner) successBanner.style.display = 'none';

    const preset = getPreset();
    const addedItems = accepted.map((file) => {
      const item = {
        id: 'mu_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        origFile: file,
        origName: file.name || 'foto.jpg',
        origSize: file.size || 0,
        compressedBlob: null,
        compressedSize: 0,
        width: 0,
        height: 0,
        previewUrl: '',
        compressing: true
      };
      state.items.push(item);
      return item;
    });

    renderPoseGrid();

    // Kompres satu per satu secara serial agar memori browser & HP/tablet tetap super stabil
    for (const item of addedItems) {
      try {
        const res = await compressImageFile(item.origFile, preset);
        // Cek apakah item belum dihapus user saat proses kompresi berjalan
        if (!state.items.some((x) => x.id === item.id)) continue;
        item.compressedBlob = res.blob;
        item.compressedSize = res.size;
        item.width = res.width;
        item.height = res.height;
        item.previewUrl = URL.createObjectURL(res.blob);
        item.compressing = false;
      } catch (err) {
        state.items = state.items.filter((x) => x.id !== item.id);
        notifyToast(`Gagal membaca "${item.origName}": ${err.message}`, 'error');
      }
      renderPoseGrid();
    }
  }

  async function onPresetChange() {
    if (state.items.length === 0) return;
    const preset = getPreset();
    for (const item of state.items) {
      item.compressing = true;
    }
    renderPoseGrid();

    for (const item of state.items) {
      try {
        const oldUrl = item.previewUrl;
        const res = await compressImageFile(item.origFile, preset);
        item.compressedBlob = res.blob;
        item.compressedSize = res.size;
        item.width = res.width;
        item.height = res.height;
        item.previewUrl = URL.createObjectURL(res.blob);
        item.compressing = false;
        if (oldUrl) {
          state.imgCache.delete(oldUrl);
          try { URL.revokeObjectURL(oldUrl); } catch (_) {}
        }
      } catch (_) {
        item.compressing = false;
      }
      renderPoseGrid();
    }
  }

  function removeItem(id) {
    const target = state.items.find((x) => x.id === id);
    if (target && target.previewUrl) {
      state.imgCache.delete(target.previewUrl);
      try { URL.revokeObjectURL(target.previewUrl); } catch (_) {}
    }
    state.items = state.items.filter((x) => x.id !== id);
    renderPoseGrid();
  }

  function moveItem(index, delta) {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= state.items.length) return;
    const tmp = state.items[index];
    state.items[index] = state.items[nextIdx];
    state.items[nextIdx] = tmp;
    renderPoseGrid();
  }

  function clearFiles() {
    for (const it of state.items) {
      if (it.previewUrl) {
        state.imgCache.delete(it.previewUrl);
        try { URL.revokeObjectURL(it.previewUrl); } catch (_) {}
      }
    }
    state.items = [];
    renderPoseGrid();
  }

  function resetForm() {
    clearFiles();
    const banner = document.getElementById('muSuccessBanner');
    if (banner) banner.style.display = 'none';
    const progWrap = document.getElementById('muUploadProgressWrap');
    if (progWrap) progWrap.style.display = 'none';
  }

  function selectTemplate(tplId) {
    state.selectedTemplateId = tplId || '';
    renderTemplatePicker();
    renderPreviewCanvas(false);
  }

  function onEventChange(evId) {
    state.selectedEventId = evId || '';
    state.selectedTemplateId = '';
    renderTemplatePicker();
    renderPreviewCanvas(false);
    loadHistory();
  }

  // ===================== UPLOAD 1 SESI KE SERVER =====================
  function setProgress(pct, label) {
    const wrap = document.getElementById('muUploadProgressWrap');
    const bar = document.getElementById('muUploadProgressBar');
    const pctEl = document.getElementById('muUploadProgressPct');
    const lblEl = document.getElementById('muUploadProgressLabel');
    if (wrap) wrap.style.display = 'block';
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (bar) bar.style.width = `${clamped}%`;
    if (pctEl) pctEl.textContent = `${clamped}%`;
    if (lblEl && label) lblEl.textContent = label;
  }

  function uploadFormDataWithProgress(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && typeof onProgress === 'function') {
          onProgress((ev.loaded / ev.total) * 100);
        }
      };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else {
          reject(new Error(data.error || `Gagal upload (HTTP ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Koneksi terputus saat mengunggah ke server.'));
      xhr.send(formData);
    });
  }

  async function submitSession() {
    if (state.isUploading) return;
    if (state.items.length === 0) {
      notifyToast('Pilih minimal 1 gambar terlebih dahulu.', 'warn');
      return;
    }
    if (state.items.some((it) => it.compressing || !it.compressedBlob)) {
      notifyToast('Tunggu sebentar, kompresi gambar di browser masih berlangsung...', 'info');
      return;
    }

    const eventId = document.getElementById('muEventSelect')?.value || state.selectedEventId;
    if (!eventId) {
      notifyToast('Pilih Event tujuan terlebih dahulu.', 'warn');
      return;
    }

    state.isUploading = true;
    const submitBtn = document.getElementById('btnMuSubmit');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ Menyiapkan & Mengunggah Sesi...';
    }

    try {
      const form = new FormData();
      form.append('eventId', eventId);
      const createQr = Boolean(document.getElementById('muCreateQrChk')?.checked);
      form.append('createGuestQr', createQr ? 'true' : 'false');

      const tpl = getSelectedTemplate();
      if (tpl) {
        setProgress(15, `Merender & mengompres frame "${tpl.name}"...`);
        form.append('templateId', tpl.id);
        const framedCanvas = await renderPreviewCanvas(true);
        if (framedCanvas) {
          const framedBlob = await new Promise((resolve) => framedCanvas.toBlob(resolve, 'image/jpeg', 0.94));
          if (framedBlob) {
            form.append('finalImage', framedBlob, `manual_framed_${Date.now()}.jpg`);
          }
        }
      } else {
        // Tanpa frame — tentukan orientasi dari pose pertama
        const first = state.items[0];
        if (first && first.width && first.height) {
          form.append('mode', first.width > first.height ? 'landscape' : 'portrait');
        }
      }

      // Lampirkan seluruh foto pose hasil kompresi browser sebagai 1 sesi
      state.items.forEach((it, idx) => {
        const cleanBase = (it.origName || `pose_${idx + 1}`).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
        form.append('captures', it.compressedBlob, `${cleanBase || 'pose'}_${idx + 1}.jpg`);
      });

      const totalOrigBytes = state.items.reduce((acc, it) => acc + (it.origSize || 0), 0);
      const totalCompBytes = state.items.reduce((acc, it) => acc + (it.compressedSize || 0), 0);

      setProgress(25, 'Mengirim foto terkompres ke server...');
      const data = await uploadFormDataWithProgress('/api/photos/manual-session', form, (pct) => {
        setProgress(25 + pct * 0.72, `Mengunggah ke server (${Math.round(pct)}%)...`);
      });

      setProgress(100, '✅ Selesai! Sesi foto sudah masuk ke Menu Foto.');
      state.lastUploaded = { ...data, totalOrigBytes, totalCompBytes };

      // Tampilkan Banner Sukses
      const banner = document.getElementById('muSuccessBanner');
      const thumb = document.getElementById('muSuccessThumb');
      const title = document.getElementById('muSuccessTitle');
      const detail = document.getElementById('muSuccessDetail');
      if (banner) banner.style.display = 'block';
      if (thumb) thumb.src = data.thumbUrl || data.finalImageUrl || '';
      if (title) title.textContent = `✅ Berhasil! 1 Sesi (${data.poseCount} Foto) Masuk ke Menu Foto`;
      if (detail) {
        const savedPct = totalOrigBytes > 0 ? Math.max(0, Math.round((1 - totalCompBytes / totalOrigBytes) * 100)) : 0;
        const tplInfo = data.templateName ? `Frame: <strong>${escHtml(data.templateName)}</strong>` : 'Status: <strong>Foto Polos</strong> (bisa pasang frame lewat Galeri Khusus)';
        detail.innerHTML = `Event: <strong>${escHtml(data.eventName || '-')}</strong> · ${tplInfo} · Kompresi: <strong>${formatBytes(totalOrigBytes)} ➔ ${formatBytes(totalCompBytes)} (-${savedPct}%)</strong>`;
      }

      // Bersihkan antrean file di form agar siap untuk sesi selanjutnya
      clearFiles();
      notifyToast(`✅ 1 sesi (${data.poseCount} foto) berhasil masuk ke Menu Foto!`, 'ok', 4500);

      // Segarkan Menu Foto, Beranda & Riwayat Upload Manual
      if (typeof window.loadRecentPhotos === 'function') {
        window.loadRecentPhotos(eventId, 1);
      }
      if (typeof window.loadOverview === 'function') {
        window.loadOverview();
      }
      await loadHistory();
    } catch (err) {
      notifyToast(`Gagal upload sesi: ${err.message}`, 'error', 5000);
    } finally {
      state.isUploading = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '🚀 Kompres & Upload 1 Sesi ke Menu Foto';
      }
      setTimeout(() => {
        const progWrap = document.getElementById('muUploadProgressWrap');
        if (progWrap && !state.isUploading) progWrap.style.display = 'none';
      }, 2200);
    }
  }

  // ===================== QUICK ACTIONS POST-UPLOAD =====================
  function openLastInSpecialGallery() {
    if (!state.lastUploaded) return;
    if (typeof window.openSpecialGalleryModal === 'function') {
      window.openSpecialGalleryModal(state.lastUploaded.sessionId, state.lastUploaded.eventId);
    }
  }

  function openLastInPhotoPreview() {
    if (!state.lastUploaded) return;
    const u = state.lastUploaded;
    if (typeof window.openPhotoPreviewModal === 'function') {
      window.openPhotoPreviewModal({
        asset_id: u.mediaAssetId,
        file_path: u.finalImageUrl,
        thumb_url: u.thumbUrl,
        event_id: u.eventId,
        event_name: u.eventName,
        session_id: u.sessionId,
        guest_pass_id: u.guestPassId,
        guest_token: u.guestToken,
        qr_flow_type: 'manual_upload',
        created_at: u.createdAt
      });
    }
  }

  function goToPhotosMenu() {
    const evId = state.lastUploaded?.eventId || state.selectedEventId || '';
    const filterSelect = document.getElementById('galleryEventFilter');
    if (filterSelect && evId) {
      filterSelect.value = evId;
      filterSelect.dataset.userInteracted = 'true';
    }
    if (typeof window.switchTab === 'function') {
      window.switchTab('photos', document.querySelectorAll('.nav-btn')[1]);
    }
  }

  // ===================== RIWAYAT UPLOAD MANUAL =====================
  async function loadHistory() {
    const grid = document.getElementById('muHistoryGrid');
    if (!grid) return;
    const evId = state.selectedEventId || '';
    try {
      const qs = evId ? `?eventId=${encodeURIComponent(evId)}` : '';
      const res = await fetch(`/api/photos/manual-sessions${qs}`, { cache: 'no-store' });
      if (!res.ok) throw new Error('Gagal memuat riwayat');
      const rows = await res.json();
      state.historyRows = Array.isArray(rows) ? rows : [];

      if (state.historyRows.length === 0) {
        grid.innerHTML = `
          <div style="grid-column: 1 / -1; text-align: center; padding: 26px; background: #fff; border-radius: 14px; border: 2px dashed var(--border-soft); color: var(--text-muted); font-size: 13px;">
            Belum ada riwayat upload manual untuk event ini. Foto yang Anda upload di atas akan langsung muncul di sini &amp; di Menu Foto.
          </div>
        `;
        return;
      }

      grid.innerHTML = state.historyRows.map((row, idx) => {
        const thumb = row.thumb_url || row.file_path || '';
        const isPrinted = Boolean(row.print_job_id);
        const timeStr = row.created_at
          ? (typeof window.formatAdminDateTime === 'function' ? window.formatAdminDateTime(row.created_at, row.event_timezone || row.event_id) : row.created_at)
          : '-';
        const poseBadge = `${row.pose_count || 1} Pose`;
        const tplName = row.template_name ? `🖼️ ${escHtml(row.template_name)}` : 'Foto Polos';

        return `
          <div class="card-pop" style="padding: 11px; background: #fff; border-radius: 15px; display: flex; flex-direction: column; gap: 7px; border: 1.5px solid var(--border-soft);">
            <div style="height: 175px; background: var(--cream-bg); border-radius: 10px; overflow: hidden; display: flex; align-items: center; justify-content: center; cursor: pointer; position: relative;" onclick="window.AdminManualUpload.openHistoryPreview(${idx})">
              <img src="${escHtml(thumb)}" loading="lazy" style="max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 6px;">
              <span style="position: absolute; top: 6px; left: 6px; background: rgba(56,30,17,0.85); color: #FFF8EF; font-size: 10px; font-weight: 800; padding: 2px 7px; border-radius: 99px;">${poseBadge}</span>
              ${isPrinted ? `<span style="position: absolute; bottom: 6px; right: 6px; background: #16A34A; color: #fff; font-size: 10px; font-weight: 800; padding: 2px 7px; border-radius: 99px;">🟢 Dicetak (${row.print_copies || 1}×)</span>` : ''}
            </div>
            <div style="font-size: 11.5px; font-weight: 800; color: var(--caramel-brown); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${tplName}</div>
            <div style="font-size: 10.5px; color: var(--text-muted);">${escHtml(timeStr)}</div>
            <div style="display: flex; gap: 6px; margin-top: auto;">
              <button type="button" class="btn btn-secondary" style="flex: 1; padding: 6px 8px; font-size: 11.5px; font-weight: 800; background: #FFF8E6; border-color: #D4A754; color: #7A4B0E;" onclick="window.AdminManualUpload.openHistoryFrame(${idx})">
                🎨 Frame
              </button>
              <button type="button" class="btn btn-coral" style="flex: 1; padding: 6px 8px; font-size: 11.5px; font-weight: 800;" onclick="window.AdminManualUpload.openHistoryPreview(${idx})">
                🖨️ Print
              </button>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      grid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 18px; color: #B3402F; font-size: 12.5px;">${escHtml(err.message)}</div>`;
    }
  }

  function openHistoryFrame(idx) {
    const row = state.historyRows[idx];
    if (!row) return;
    if (typeof window.openSpecialGalleryModal === 'function') {
      window.openSpecialGalleryModal(row.session_id, row.event_id);
    }
  }

  function openHistoryPreview(idx) {
    const row = state.historyRows[idx];
    if (!row) return;
    if (typeof window.openPhotoPreviewModal === 'function') {
      window.openPhotoPreviewModal(row);
    }
  }

  // ===================== DROPZONE & TAB INIT =====================
  function bindDropzone() {
    if (state.dropzoneBound) return;
    const dz = document.getElementById('muDropzone');
    if (!dz) return;
    state.dropzoneBound = true;

    ['dragenter', 'dragover'].forEach((evt) => {
      dz.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dz.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.remove('dragover');
      });
    });
    dz.addEventListener('drop', (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length > 0) handleFiles(files);
    });
  }

  function syncActiveEvent(evId) {
    if (!evId) return;
    state.selectedEventId = evId;
    state.selectedTemplateId = '';
    populateEventSelect();
    renderTemplatePicker();
    renderPreviewCanvas(false);
    const tab = document.getElementById('tab-manualupload');
    if (tab && tab.classList.contains('active')) {
      loadHistory();
    }
  }

  async function initTab() {
    bindDropzone();
    const ctx = getAdminCtx();
    if (ctx.activeEventId && !state.selectedEventId) {
      state.selectedEventId = ctx.activeEventId;
    }
    populateEventSelect();
    await loadTemplatesPool();
    renderPoseGrid();
    await loadHistory();
  }

  window.AdminManualUpload = {
    initTab,
    syncActiveEvent,
    handleFiles,
    onPresetChange,
    onEventChange,
    selectTemplate,
    removeItem,
    moveItem,
    clearFiles,
    resetForm,
    submitSession,
    loadHistory,
    openLastInSpecialGallery,
    openLastInPhotoPreview,
    goToPhotosMenu,
    openHistoryFrame,
    openHistoryPreview
  };
})();
