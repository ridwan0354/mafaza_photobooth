/**
 * MAFAZA MINGLE RUNNING MODULE (/mingle)
 * ---------------------------------------------------------------------------
 * Hanya aktif jika event yang sedang dibuka mengaktifkan Mode Event Lari.
 * Event reguler / wedding tidak terpengaruh sama sekali (seluruh UI disembunyikan).
 */
(function (global) {
  'use strict';

  const STATION_KEY = 'pb_mingle_printer_station';
  const CREW_CODE_SESSION_KEY = 'pb_mingle_running_crew_code';

  function formatRp(n) {
    return 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  const MingleRunning = {
    enabled: false,
    runCfg: null,
    mingleRef: null,
    printerStation: '',
    activeOrder: null,
    stickerState: null,
    stickerHitBoxes: [],
    draggingStickerKey: null,
    dragLastCanvasX: 0,
    dragLastCanvasY: 0,
    walkinCart: [],
    walkinSoftcopyOnly: false,
    scannerStream: null,
    scannerRafId: null,
    scannerDetector: null,
    scannerActive: false,

    getSavedStation() {
      try { return String(localStorage.getItem(STATION_KEY) || '').trim(); } catch (e) { return ''; }
    },

    setStation(stationId) {
      this.printerStation = String(stationId || '').trim();
      try { localStorage.setItem(STATION_KEY, this.printerStation); } catch (e) {}
      this.syncStationSelectors();
      if (this.mingleRef && this.printerStation) {
        const lbl = this.getStationLabel(this.printerStation);
        this.mingleRef.showToast(`🖨️ Jalur cetak diarahkan ke ${lbl}`, '🖨️', 2200);
      }
    },

    getStationLabel(stationId) {
      const stations = (this.runCfg && Array.isArray(this.runCfg.stations)) ? this.runCfg.stations : [
        { id: 'operator_1', label: 'Operator 1' },
        { id: 'operator_2', label: 'Operator 2' }
      ];
      const found = stations.find(s => s.id === stationId);
      return found ? found.label : (stationId || 'Default');
    },

    onEventConfigUpdated(mingle) {
      this.mingleRef = mingle;
      const cfg = (mingle && mingle.eventConfig && mingle.eventConfig.runningMode) || null;
      this.enabled = Boolean(cfg && cfg.enabled);
      this.runCfg = this.enabled ? cfg : null;

      if (this.enabled) {
        const stations = Array.isArray(cfg.stations) && cfg.stations.length > 0
          ? cfg.stations
          : [{ id: 'operator_1', label: 'Operator 1' }, { id: 'operator_2', label: 'Operator 2' }];
        const saved = this.getSavedStation();
        this.printerStation = stations.some(s => s.id === saved) ? saved : stations[0].id;
      } else {
        this.activeOrder = null;
        this.stickerState = null;
        this.walkinCart = [];
      }

      this.syncAllVisibility();
      this.syncStationSelectors();
      this.renderActiveOrderBanner();
      this.renderResultPanels();
    },

    syncAllVisibility() {
      const show = this.enabled;
      const ids = [
        'btnMingleRunScanWelcome',
        'btnMingleRunScanTop',
        'mingleRunStationWrapTop',
        'mingleRunStationWrapWelcome',
        'mingleRunBorderlessCard',
        'mingleRunActiveOrderBar'
      ];
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (id === 'mingleRunActiveOrderBar') {
          el.style.display = (show && this.activeOrder) ? 'flex' : 'none';
        } else {
          el.style.display = show ? '' : 'none';
        }
      });

      const stickerBar = document.getElementById('mingleRunningStickerBar');
      if (stickerBar) stickerBar.style.display = show ? 'flex' : 'none';
      const orderPanel = document.getElementById('mingleRunningOrderPanel');
      if (orderPanel) orderPanel.style.display = show ? 'flex' : 'none';
    },

    syncStationSelectors() {
      if (!this.enabled || !this.runCfg) return;
      const stations = Array.isArray(this.runCfg.stations) && this.runCfg.stations.length > 0
        ? this.runCfg.stations
        : [{ id: 'operator_1', label: 'Operator 1' }, { id: 'operator_2', label: 'Operator 2' }];

      ['mingleRunStationSelectTop', 'mingleRunStationSelectWelcome'].forEach((id) => {
        const sel = document.getElementById(id);
        if (!sel) return;
        sel.innerHTML = stations.map(s =>
          `<option value="${esc(s.id)}" ${s.id === this.printerStation ? 'selected' : ''}>🖨️ ${esc(s.label)}</option>`
        ).join('');
        sel.value = this.printerStation;
      });
    },

    // =========================================================================
    // FULL FOTO TANPA FRAME (BORDERLESS 4R / 5R + STIKER STRAVA)
    // =========================================================================
    createBorderlessTemplate(preset = '4R_portrait') {
      const map = {
        '4R_portrait': { id: 'tpl_run_borderless_4r_p', name: 'Full Foto Potret (Tanpa Frame)', width: 1200, height: 1800, orientation: 'portrait', paper_size: '4R' },
        '4R_landscape': { id: 'tpl_run_borderless_4r_l', name: 'Full Foto Lanskap (Tanpa Frame)', width: 1800, height: 1200, orientation: 'landscape', paper_size: '4R' },
        '5R_portrait': { id: 'tpl_run_borderless_5r_p', name: 'Full Foto 5R Potret (Tanpa Frame)', width: 1500, height: 2100, orientation: 'portrait', paper_size: '5R' },
        '5R_landscape': { id: 'tpl_run_borderless_5r_l', name: 'Full Foto 5R Lanskap (Tanpa Frame)', width: 2100, height: 1500, orientation: 'landscape', paper_size: '5R' }
      };
      const p = map[preset] || map['4R_portrait'];
      return {
        ...p,
        isBorderlessRunning: true,
        image_storage_key: '',
        qr_position: 'bottom-right',
        qr_coords: [],
        shots_mode: String((this.runCfg && this.runCfg.defaultShotsCount) || 3),
        booth_mode: 'mingle',
        slots: [{ id: 'slot_full', pose_index: 1, x: 0, y: 0, width: p.width, height: p.height }]
      };
    },

    async startBorderlessSession(preset = '4R_portrait') {
      const m = this.mingleRef || window.mingle;
      if (!m) return;
      const tpl = this.createBorderlessTemplate(preset);
      m.filesOnlyMode = false;
      m.selectedTemplate = tpl;
      m.activeTargetShots = (this.runCfg && this.runCfg.defaultShotsCount) || 3;
      m.resetSessionCaptureState();
      this.applyActiveOrderGuestPassToMingle();

      const thumb = document.getElementById('mingleSelectedThumb');
      const nameEl = document.getElementById('mingleSelectedName');
      const fmtBadge = document.getElementById('mingleSelectedFormatBadge');
      const readySel = document.getElementById('mingleReadyShotsSelect');
      if (thumb) thumb.src = '/assets/logo-mafaza.jpg';
      if (nameEl) nameEl.innerText = tpl.name;
      if (fmtBadge) fmtBadge.innerText = `${tpl.paper_size} ${tpl.orientation === 'landscape' ? 'Lanskap' : 'Potret'}`;
      if (readySel) readySel.value = String(m.activeTargetShots);

      m.applyOrientationLayout(tpl.width, tpl.height);
      m.updateReadyCaptureUI();
      m.showScreen('screenMingleReady');
      await m.armPhysicalCaptureBaseline();
      m.syncViewfinderForReadyScreen();
    },

    async switchResultToBorderless(preset = '4R_portrait') {
      const m = this.mingleRef || window.mingle;
      if (!m) return;
      const tpl = this.createBorderlessTemplate(preset);
      m.closeChangeFrameModal();
      m.selectedTemplate = tpl;
      m.filesOnlyMode = false;
      m.applyOrientationLayout(tpl.width, tpl.height);
      await m.loadAndKeySelectedTemplate();
      m.slotAssignments = [m.slotAssignments && m.slotAssignments[0] !== undefined ? m.slotAssignments[0] : 0];
      m.slotTransforms = [{ panX: 0, panY: 0, zoom: 1.0 }];
      m.selectedSlotIdx = 0;
      m.renderResultSlotBar();
      await m.renderResultCanvas();
      m.updateSlotZoomBadge();
      m.showToast(`✨ Beralih ke ${tpl.name}`, '🖼️', 2000);
    },

    async syncBorderlessOrientationForPhoto(photoIdx = 0) {
      const m = this.mingleRef || window.mingle;
      if (!m || !m.selectedTemplate || !m.selectedTemplate.isBorderlessRunning) return false;
      const photos = Array.isArray(m.capturedPhotos) ? m.capturedPhotos : [];
      if (photos.length === 0) return false;
      const safeIdx = Math.max(0, Math.min(photos.length - 1, Number(photoIdx) || 0));
      const pImg = typeof m.getCachedImage === 'function' ? await m.getCachedImage(photos[safeIdx]) : null;
      const iw = (pImg && (pImg.naturalWidth || pImg.width)) || 0;
      const ih = (pImg && (pImg.naturalHeight || pImg.height)) || 0;
      if (!iw || !ih) return false;

      const photoOrient = iw > ih ? 'landscape' : 'portrait';
      const curOrient = m.selectedTemplate.orientation === 'landscape' ? 'landscape' : 'portrait';
      if (photoOrient === curOrient) return false;

      const paperPrefix = String(m.selectedTemplate.paper_size || '4R').toUpperCase() === '5R' ? '5R' : '4R';
      const nextTpl = this.createBorderlessTemplate(`${paperPrefix}_${photoOrient}`);
      m.selectedTemplate = nextTpl;
      const nameEl = document.getElementById('mingleSelectedName');
      const fmtBadge = document.getElementById('mingleSelectedFormatBadge');
      if (nameEl) nameEl.innerText = nextTpl.name;
      if (fmtBadge) fmtBadge.innerText = `${nextTpl.paper_size} ${photoOrient === 'landscape' ? 'Lanskap' : 'Potret'}`;
      await m.loadAndKeySelectedTemplate();
      m.slotTransforms = [{ panX: 0, panY: 0, zoom: 1.0 }];
      return true;
    },

    // =========================================================================
    // SCAN QR PELARI / CARI ORDER
    // =========================================================================
    openScanOrderModal() {
      const modal = document.getElementById('mingleRunScanModal');
      if (!modal) return;
      const errEl = document.getElementById('mingleRunScanErr');
      if (errEl) { errEl.style.display = 'none'; errEl.innerText = ''; }
      const inp = document.getElementById('mingleRunManualQuery');
      if (inp) inp.value = '';
      const preview = document.getElementById('mingleRunFoundOrderBox');
      if (preview) { preview.style.display = 'none'; preview.innerHTML = ''; }
      modal.style.display = 'flex';
      this.startQrCameraScanner();
    },

    closeScanOrderModal() {
      this.stopQrCameraScanner();
      const modal = document.getElementById('mingleRunScanModal');
      if (modal) modal.style.display = 'none';
    },

    async startQrCameraScanner() {
      const video = document.getElementById('mingleRunQrVideo');
      const statusEl = document.getElementById('mingleRunQrCamStatus');
      if (!video || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (statusEl) statusEl.innerText = 'Kamera scanner tidak tersedia — ketik nomor order (mis. 014) di bawah.';
        return;
      }
      this.stopQrCameraScanner();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false
        });
        this.scannerStream = stream;
        video.srcObject = stream;
        await video.play().catch(() => {});
        this.scannerActive = true;
        if (statusEl) statusEl.innerText = '📷 Arahkan kamera ke QR Tiket Pelari...';

        if (!this.scannerDetector && typeof window.BarcodeDetector === 'function') {
          try { this.scannerDetector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (e) {}
        }

        let jsQrFn = null;
        if (!this.scannerDetector) {
          try {
            const mod = await import('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm');
            jsQrFn = mod && (mod.default || mod.jsQR);
          } catch (e) {}
        }

        const offCanvas = document.createElement('canvas');
        const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });
        let lastScanTs = 0;

        const scanLoop = async (ts) => {
          if (!this.scannerActive) return;
          if (ts - lastScanTs > 220 && video.readyState >= 2 && video.videoWidth > 0) {
            lastScanTs = ts;
            try {
              let foundVal = '';
              if (this.scannerDetector) {
                const codes = await this.scannerDetector.detect(video);
                if (codes && codes[0] && codes[0].rawValue) foundVal = codes[0].rawValue;
              } else if (jsQrFn) {
                const sw = Math.min(640, video.videoWidth);
                const sh = Math.round(video.videoHeight * (sw / video.videoWidth));
                offCanvas.width = sw;
                offCanvas.height = sh;
                offCtx.drawImage(video, 0, 0, sw, sh);
                const imgData = offCtx.getImageData(0, 0, sw, sh);
                const decoded = jsQrFn(imgData.data, sw, sh, { inversionAttempts: 'dontInvert' });
                if (decoded && decoded.data) foundVal = decoded.data;
              }
              if (foundVal) {
                this.stopQrCameraScanner();
                document.getElementById('mingleRunManualQuery').value = foundVal;
                await this.lookupOrderQuery(foundVal);
                return;
              }
            } catch (e) {}
          }
          this.scannerRafId = requestAnimationFrame(scanLoop);
        };
        this.scannerRafId = requestAnimationFrame(scanLoop);
      } catch (e) {
        if (statusEl) statusEl.innerText = 'Izin kamera tidak aktif — gunakan pencarian nomor order di bawah.';
      }
    },

    stopQrCameraScanner() {
      this.scannerActive = false;
      if (this.scannerRafId) { cancelAnimationFrame(this.scannerRafId); this.scannerRafId = null; }
      if (this.scannerStream) {
        try { this.scannerStream.getTracks().forEach(t => t.stop()); } catch (e) {}
        this.scannerStream = null;
      }
      const video = document.getElementById('mingleRunQrVideo');
      if (video) video.srcObject = null;
    },

    async lookupOrderQuery(explicitQuery) {
      const m = this.mingleRef || window.mingle;
      const inp = document.getElementById('mingleRunManualQuery');
      const errEl = document.getElementById('mingleRunScanErr');
      const box = document.getElementById('mingleRunFoundOrderBox');
      const query = String(explicitQuery !== undefined ? explicitQuery : (inp ? inp.value : '')).trim();
      if (!query) {
        if (errEl) { errEl.innerText = 'Masukkan nomor order (mis. 014) atau scan QR pelari.'; errEl.style.display = 'block'; }
        return;
      }
      if (errEl) errEl.style.display = 'none';
      try {
        const res = await fetch('/api/running/mingle/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventId: m ? m.eventId : null, query })
        });
        const data = await res.json();
        if (!res.ok || !data.order) throw new Error(data.error || 'Order tidak ditemukan.');
        const order = data.order;
        if (order.paymentStatus !== 'paid') {
          if (box) {
            box.style.display = 'block';
            box.innerHTML = `
              <div style="font-size:14px;font-weight:800;color:#92400E;">⚠️ ${esc(order.orderCode)} — ${esc(order.runnerName || 'Pelari')} BELUM LUNAS</div>
              <div style="font-size:12px;color:#7A4B0E;margin:4px 0 10px;">Tagihan: <strong>${formatRp(order.totalAmount)}</strong> (${esc(order.paymentMethod)})</div>
              <div style="display:flex;gap:6px;">
                <input type="password" id="mingleQuickConfirmCode" inputmode="numeric" placeholder="Kode kru..." style="flex:1;padding:8px 10px;border-radius:10px;border:1.5px solid #D4A754;font-weight:700;">
                <button type="button" class="btn btn-coral" style="padding:8px 12px;font-size:12px;" onclick="window.MafazaMingleRunning.quickConfirmAndLoadOrder('${order.id}')">✅ Konfirmasi &amp; Mulai</button>
              </div>
            `;
          }
          return;
        }
        await this.attachOrderToSession(order);
        this.closeScanOrderModal();
      } catch (e) {
        if (errEl) { errEl.innerText = e.message || 'Gagal mencari order.'; errEl.style.display = 'block'; }
      }
    },

    async quickConfirmAndLoadOrder(orderId) {
      const code = (document.getElementById('mingleQuickConfirmCode')?.value || '').trim();
      const errEl = document.getElementById('mingleRunScanErr');
      if (!code) {
        if (errEl) { errEl.innerText = 'Masukkan kode konfirmasi kru.'; errEl.style.display = 'block'; }
        return;
      }
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(orderId)}/confirm-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ crewCode: code, actorName: 'Kru Mingle' })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Kode kru salah.');
        try { sessionStorage.setItem(CREW_CODE_SESSION_KEY, code); } catch (e) {}
        await this.attachOrderToSession(data.order);
        this.closeScanOrderModal();
      } catch (e) {
        if (errEl) { errEl.innerText = e.message; errEl.style.display = 'block'; }
      }
    },

    async attachOrderToSession(order) {
      const m = this.mingleRef || window.mingle;
      this.activeOrder = order;
      this.walkinCart = [];
      this.initStickerStateFromOrder(order);
      this.applyActiveOrderGuestPassToMingle();
      this.renderActiveOrderBanner();
      this.renderResultPanels();

      if (m) {
        const defaultShots = (this.runCfg && this.runCfg.defaultShotsCount) || 3;
        m.shotsOverride = String(defaultShots);
        const selTop = document.getElementById('mingleSelectShotsOverride');
        if (selTop) selTop.value = String(defaultShots);
        m.showToast(`🏃 Order ${order.orderCode} (${order.runnerName || 'Pelari'}) siap difoto!`, '✅', 3200);
        if (m.currentScreen === 'screenMingleWelcome') {
          m.enterFrameSelection();
        } else if (m.currentScreen === 'screenMingleResult') {
          await m.renderResultCanvas();
        }
      }
    },

    clearActiveOrder(silent = false) {
      this.activeOrder = null;
      this.stickerState = null;
      this.stickerHitBoxes = [];
      this.walkinCart = [];
      this.walkinSoftcopyOnly = false;
      this.renderActiveOrderBanner();
      this.renderResultPanels();
      if (!silent && this.mingleRef) {
        this.mingleRef.showToast('Mode pelari direset — siap untuk tamu berikutnya.', '🔄', 1800);
      }
    },

    applyActiveOrderGuestPassToMingle() {
      const m = this.mingleRef || window.mingle;
      if (!m || !this.activeOrder || !this.activeOrder.guestPassId || !this.activeOrder.guestToken) return;
      m.guestPass = {
        id: this.activeOrder.guestPassId,
        token: this.activeOrder.guestToken,
        token_plain: this.activeOrder.guestToken,
        galleryUrl: this.activeOrder.galleryUrl || `/gallery/g/${this.activeOrder.guestToken}`,
        fullQrUrl: `${window.location.origin}/gallery/g/${this.activeOrder.guestToken}`,
        qrDataUrl: `/api/running/ticket-qr/${encodeURIComponent(this.activeOrder.guestToken)}`
      };
    },

    initStickerStateFromOrder(order) {
      if (!window.MafazaStravaStickers) return;
      const strava = (order && order.strava) || {};
      this.stickerState = window.MafazaStravaStickers.createState(strava, {
        theme: (this.runCfg && this.runCfg.defaultStickerTheme) || 'white',
        layout: (this.runCfg && this.runCfg.defaultStickerLayout) || 'strava_vertical',
        groupMode: true,
        showBrandWordmark: true,
        showRunner: false
      });
      if (this.stickerState.data.routeMapUrl) {
        window.MafazaStravaStickers.loadMapImage(this.stickerState.data.routeMapUrl).then(() => {
          if (this.mingleRef && this.mingleRef.currentScreen === 'screenMingleResult') {
            this.mingleRef.renderResultCanvas();
          }
        });
      }
    },

    renderActiveOrderBanner() {
      const bar = document.getElementById('mingleRunActiveOrderBar');
      if (!bar) return;
      if (!this.enabled || !this.activeOrder) {
        bar.style.display = 'none';
        return;
      }
      const o = this.activeOrder;
      const q = o.quota || {};
      const stravaTxt = (o.strava && o.strava.enabled && (o.strava.distanceKm || o.strava.duration))
        ? ` · 📏 ${o.strava.distanceKm || '-'} km · ⏱️ ${o.strava.duration || '-'} · ⚡ ${o.strava.pace || '-'}`
        : ' · Tanpa Strava';
      bar.style.display = 'flex';
      bar.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;">
          <span style="background:#FC4C02;color:#FFF;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:900;">🏃 ${esc(o.orderCode)}</span>
          <strong style="font-size:13.5px;color:#381E11;">${esc(o.runnerName || 'Pelari')}${o.bibNumber ? ` (#${esc(o.bibNumber)})` : ''}</strong>
          <span style="font-size:12px;font-weight:700;color:#1F5B56;">Kuota: 4R (${q.remaining4R ?? o.qty4R}/${o.qty4R}) · 5R (${q.remaining5R ?? o.qty5R}/${o.qty5R})${o.qtyMagnet > 0 ? ` · 🧲 ${q.remainingMagnet ?? o.qtyMagnet}/${o.qtyMagnet}` : ''}${esc(stravaTxt)}</span>
        </div>
        <button type="button" class="btn btn-secondary" style="padding:5px 10px;font-size:11.5px;" onclick="window.MafazaMingleRunning.clearActiveOrder()">✕ Lepas Order</button>
      `;
    },

    // =========================================================================
    // CANVAS STIKER STRAVA (DRAW + DRAG & RESIZE INTERAKTIF)
    // =========================================================================
    drawStickersOnResultCanvas(ctx, w, h) {
      if (!this.enabled || !this.stickerState || !this.stickerState.enabled || !window.MafazaStravaStickers) {
        this.stickerHitBoxes = [];
        return;
      }
      this.stickerHitBoxes = window.MafazaStravaStickers.drawOnCanvas(ctx, w, h, this.stickerState, {
        showSelectionBox: Boolean(this.draggingStickerKey || this.stickerState.selectedKey)
      });
    },

    handleCanvasPointerDown(coords) {
      if (!this.enabled || !this.stickerState || !this.stickerState.enabled || !window.MafazaStravaStickers) return false;
      const hitKey = window.MafazaStravaStickers.hitTest(this.stickerHitBoxes, coords.x, coords.y);
      if (!hitKey) {
        if (this.stickerState.selectedKey) {
          this.stickerState.selectedKey = null;
          this.renderStickerToolbar();
          if (this.mingleRef) this.mingleRef.renderResultCanvas();
        }
        return false;
      }
      this.draggingStickerKey = hitKey;
      if (hitKey === 'group_resize') {
        this.stickerState.selectedKey = 'group';
        const grpBox = this.stickerHitBoxes.find(b => b.key === 'group');
        const cx = grpBox ? grpBox.cx : coords.x;
        const cy = grpBox ? grpBox.cy : coords.y;
        this._resizeStartDist = Math.max(20, Math.hypot(coords.x - cx, coords.y - cy));
        this._resizeStartScale = Number(this.stickerState.group?.scale) || 0.88;
        this._resizeCenterX = cx;
        this._resizeCenterY = cy;
      } else {
        this.stickerState.selectedKey = hitKey;
      }
      this.dragLastCanvasX = coords.x;
      this.dragLastCanvasY = coords.y;
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
      return true;
    },

    handleCanvasPointerMove(coords, canvas) {
      if (!this.draggingStickerKey || !this.stickerState || !canvas) return false;
      if (this.draggingStickerKey === 'group_resize') {
        if (!this.stickerState.group) this.stickerState.group = { x: 0.5, y: 0.52, scale: 0.88 };
        const dist = Math.max(20, Math.hypot(coords.x - (this._resizeCenterX || 0), coords.y - (this._resizeCenterY || 0)));
        const factor = dist / Math.max(20, this._resizeStartDist || 100);
        const nextScale = Math.max(0.35, Math.min(2.2, Number(((this._resizeStartScale || 0.88) * factor).toFixed(2))));
        this.stickerState.group.scale = nextScale;
        const slider = document.getElementById('mingleStickerScaleSlider');
        const pctEl = document.getElementById('mingleStickerScalePct');
        if (slider) slider.value = String(Math.round(nextScale * 100));
        if (pctEl) pctEl.textContent = `${Math.round(nextScale * 100)}%`;
        if (this.mingleRef) this.mingleRef.renderResultCanvas();
        return true;
      }
      if (this.draggingStickerKey === 'group') {
        if (!this.stickerState.group) this.stickerState.group = { x: 0.5, y: 0.52, scale: 0.88 };
        const dx = (coords.x - this.dragLastCanvasX) / Math.max(1, canvas.width);
        const dy = (coords.y - this.dragLastCanvasY) / Math.max(1, canvas.height);
        this.stickerState.group.x = Math.max(0.06, Math.min(0.94, (Number(this.stickerState.group.x) || 0.5) + dx));
        this.stickerState.group.y = Math.max(0.06, Math.min(0.94, (Number(this.stickerState.group.y) || 0.52) + dy));
        this.dragLastCanvasX = coords.x;
        this.dragLastCanvasY = coords.y;
        if (this.mingleRef) this.mingleRef.renderResultCanvas();
        return true;
      }
      const item = this.stickerState.items[this.draggingStickerKey];
      if (!item) return false;
      const dx = (coords.x - this.dragLastCanvasX) / Math.max(1, canvas.width);
      const dy = (coords.y - this.dragLastCanvasY) / Math.max(1, canvas.height);
      item.x = Math.max(0.06, Math.min(0.94, (Number(item.x) || 0.5) + dx));
      item.y = Math.max(0.05, Math.min(0.95, (Number(item.y) || 0.5) + dy));
      this.dragLastCanvasX = coords.x;
      this.dragLastCanvasY = coords.y;
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
      return true;
    },

    handleCanvasPointerUp() {
      if (!this.draggingStickerKey) return false;
      this.draggingStickerKey = null;
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
      return true;
    },

    ensureStickerStateForManualEdit() {
      if (this.stickerState) return this.stickerState;
      const maps = (this.runCfg && Array.isArray(this.runCfg.routeMaps)) ? this.runCfg.routeMaps : [];
      this.stickerState = window.MafazaStravaStickers.createState({
        enabled: true,
        distanceKm: '',
        duration: '',
        pace: '',
        routeCategory: maps[0] ? maps[0].label : '',
        routeMapUrl: maps[0] ? maps[0].imageUrl : ''
      }, {
        theme: (this.runCfg && this.runCfg.defaultStickerTheme) || 'white',
        layout: (this.runCfg && this.runCfg.defaultStickerLayout) || 'strava_vertical',
        groupMode: true,
        showBrandWordmark: true
      });
      return this.stickerState;
    },

    toggleStickerMaster() {
      const st = this.ensureStickerStateForManualEdit();
      st.enabled = !st.enabled;
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    toggleStickerGroupMode() {
      const st = this.ensureStickerStateForManualEdit();
      st.groupMode = st.groupMode === false;
      st.selectedKey = st.groupMode ? 'group' : null;
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    toggleStickerBrandWordmark() {
      const st = this.ensureStickerStateForManualEdit();
      st.showBrandWordmark = st.showBrandWordmark === false;
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    toggleStickerLang() {
      const st = this.ensureStickerStateForManualEdit();
      st.lang = st.lang === 'id' ? 'en' : 'id';
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    toggleStickerItem(key) {
      const st = this.ensureStickerStateForManualEdit();
      st.enabled = true;
      if (st.items[key]) {
        st.items[key].visible = !st.items[key].visible;
        if (st.groupMode === false) {
          st.selectedKey = st.items[key].visible ? key : null;
        }
      }
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    setStickerTheme(theme) {
      const st = this.ensureStickerStateForManualEdit();
      st.theme = theme;
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    applyStickerPreset(layout) {
      const st = this.ensureStickerStateForManualEdit();
      window.MafazaStravaStickers.applyPreset(st, layout);
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    toggleStickerBackdrop() {
      const st = this.ensureStickerStateForManualEdit();
      st.showPillBackdrop = !st.showPillBackdrop;
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    setStickerScalePercent(pctVal) {
      const st = this.ensureStickerStateForManualEdit();
      const scale = Math.max(0.35, Math.min(2.2, (parseInt(pctVal, 10) || 88) / 100));
      if (st.groupMode !== false) {
        if (!st.group) st.group = { x: 0.5, y: 0.52, scale: 0.88 };
        st.group.scale = Number(scale.toFixed(2));
      } else if (st.selectedKey && st.items[st.selectedKey]) {
        st.items[st.selectedKey].scale = Number(scale.toFixed(2));
      } else {
        st.globalScale = Number(scale.toFixed(2));
      }
      const pctEl = document.getElementById('mingleStickerScalePct');
      if (pctEl) pctEl.textContent = `${Math.round(scale * 100)}%`;
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    adjustStickerScale(delta) {
      const st = this.ensureStickerStateForManualEdit();
      if (st.groupMode !== false) {
        if (!st.group) st.group = { x: 0.5, y: 0.52, scale: 0.88 };
        st.group.scale = Math.max(0.35, Math.min(2.2, Number(((st.group.scale || 0.88) + delta).toFixed(2))));
      } else if (st.selectedKey && st.items[st.selectedKey]) {
        const cur = Number(st.items[st.selectedKey].scale) || 1.0;
        st.items[st.selectedKey].scale = Math.max(0.4, Math.min(2.2, Number((cur + delta).toFixed(2))));
      } else {
        st.globalScale = Math.max(0.5, Math.min(2.0, Number(((st.globalScale || 1.0) + delta).toFixed(2))));
      }
      this.renderStickerToolbar();
      if (this.mingleRef) this.mingleRef.renderResultCanvas();
    },

    openManualStravaModal() {
      const st = this.ensureStickerStateForManualEdit();
      const d = st.data || {};
      const modal = document.getElementById('mingleRunManualStravaModal');
      if (!modal) return;
      document.getElementById('mingleManualRunnerName').value = d.runnerName || (this.activeOrder?.runnerName || '');
      document.getElementById('mingleManualBib').value = d.bibNumber || (this.activeOrder?.bibNumber || '');
      document.getElementById('mingleManualDist').value = d.distanceKm || '';
      document.getElementById('mingleManualDur').value = d.duration || '';
      document.getElementById('mingleManualPace').value = d.pace || '';

      const selMap = document.getElementById('mingleManualRouteSelect');
      const maps = (this.runCfg && Array.isArray(this.runCfg.routeMaps)) ? this.runCfg.routeMaps : [];
      if (selMap) {
        selMap.innerHTML = '<option value="">Tanpa Maps Rute</option>' + maps.map(rm =>
          `<option value="${esc(rm.imageUrl)}" data-label="${esc(rm.label)}" ${rm.imageUrl === d.routeMapUrl ? 'selected' : ''}>🗺️ ${esc(rm.label)}</option>`
        ).join('');
      }
      modal.style.display = 'flex';
    },

    saveManualStravaModal() {
      const st = this.ensureStickerStateForManualEdit();
      const dist = document.getElementById('mingleManualDist').value.trim().replace(',', '.');
      const dur = document.getElementById('mingleManualDur').value.trim();
      let pace = document.getElementById('mingleManualPace').value.trim();
      if (!pace && dist && dur && window.MafazaStravaStickers) {
        pace = window.MafazaStravaStickers.computePace(dist, dur);
      }
      const selMap = document.getElementById('mingleManualRouteSelect');
      const mapUrl = selMap ? selMap.value : '';
      const mapLabel = selMap && selMap.selectedOptions[0] ? (selMap.selectedOptions[0].dataset.label || '') : '';

      st.data.runnerName = document.getElementById('mingleManualRunnerName').value.trim();
      st.data.bibNumber = document.getElementById('mingleManualBib').value.trim();
      st.data.distanceKm = dist;
      st.data.duration = dur;
      st.data.pace = pace;
      st.data.routeMapUrl = mapUrl;
      st.data.routeCategory = mapLabel;
      st.items.distance.visible = Boolean(dist);
      st.items.duration.visible = Boolean(dur);
      st.items.pace.visible = Boolean(pace);
      st.items.map.visible = Boolean(mapUrl);
      st.enabled = Boolean(dist || dur || pace || mapUrl || st.data.runnerName);

      document.getElementById('mingleRunManualStravaModal').style.display = 'none';
      if (mapUrl && window.MafazaStravaStickers) {
        window.MafazaStravaStickers.loadMapImage(mapUrl).then(() => {
          this.renderStickerToolbar();
          if (this.mingleRef) this.mingleRef.renderResultCanvas();
        });
      } else {
        this.renderStickerToolbar();
        if (this.mingleRef) this.mingleRef.renderResultCanvas();
      }
    },

    renderStickerToolbar() {
      const bar = document.getElementById('mingleRunningStickerBar');
      if (!bar) return;
      if (!this.enabled) {
        bar.style.display = 'none';
        return;
      }
      bar.style.display = 'flex';
      const st = this.stickerState;
      const isOn = Boolean(st && st.enabled);
      const isGrouped = !st || st.groupMode !== false;
      const curScale = isGrouped
        ? (Number(st?.group?.scale) || 0.88)
        : ((st?.selectedKey && st?.items?.[st.selectedKey]?.scale) ? Number(st.items[st.selectedKey].scale) : (Number(st?.globalScale) || 1.0));
      const scalePct = Math.round(curScale * 100);

      const elemBtns = (window.MafazaStravaStickers ? window.MafazaStravaStickers.ELEMENT_META : []).map(em => {
        const vis = Boolean(st && st.items && st.items[em.key] && st.items[em.key].visible);
        const sel = Boolean(!isGrouped && st && st.selectedKey === em.key);
        return `<button type="button" class="mingle-filter-btn ${vis ? 'active' : ''}" style="${sel ? 'box-shadow:0 0 0 2px #FC4C02;' : ''}" onclick="window.MafazaMingleRunning.toggleStickerItem('${em.key}')">${em.icon} ${em.label}</button>`;
      }).join('');

      const presetBtns = isGrouped
        ? `
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('strava_vertical')">🎯 Tengah</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('left_stack')">⬅ Kiri</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('right_stack')">➡ Kanan</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('bottom_bar')">⬇ Bawah</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('top_bar')">⬆ Atas</button>
        `
        : `
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('bottom_bar')">⬇ Bawah</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('top_bar')">⬆ Atas</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('left_stack')">⬅ Kiri</button>
          <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.applyStickerPreset('split_corners')">⊞ Pojok</button>
        `;

      bar.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;width:100%;">
          <strong style="font-size:11.5px;color:#FC4C02;">🏃 Stiker Strava (${isGrouped ? 'Gabung · Geser &amp; Tarik Sudut ⤢' : 'Pisah Per Elemen'})</strong>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="mingle-filter-btn ${isOn ? 'active' : ''}" onclick="window.MafazaMingleRunning.toggleStickerMaster()">${isOn ? '👁️ ON' : '🚫 OFF'}</button>
            <button type="button" class="mingle-filter-btn ${isGrouped ? 'active' : ''}" onclick="window.MafazaMingleRunning.toggleStickerGroupMode()" title="Gabung semua stiker jadi 1 blok atau pisahkan tiap elemen">${isGrouped ? '🔗 Gabung' : '🔀 Pisah'}</button>
            <button type="button" class="mingle-filter-btn ${st?.lang === 'id' ? 'active' : ''}" onclick="window.MafazaMingleRunning.toggleStickerLang()" title="Ganti bahasa label stiker (Inggris: Distance/Pace/Time ↔ Indonesia: Jarak/Kecepatan/Waktu)">🌐 ${st?.lang === 'id' ? 'ID' : 'EN'}</button>
            <button type="button" class="mingle-filter-btn" onclick="window.MafazaMingleRunning.openManualStravaModal()">✏️ Edit</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;width:100%;background:#FFF;border:1px solid var(--border-soft);border-radius:9px;padding:4px 8px;">
          <span style="font-size:11px;font-weight:800;color:var(--caramel-brown);white-space:nowrap;">🔎 Ukuran</span>
          <button type="button" class="mingle-filter-btn" style="padding:2px 7px;" onclick="window.MafazaMingleRunning.adjustStickerScale(-0.1)">−</button>
          <input type="range" id="mingleStickerScaleSlider" min="35" max="220" step="5" value="${scalePct}" oninput="window.MafazaMingleRunning.setStickerScalePercent(this.value)" style="flex:1;accent-color:#FC4C02;cursor:pointer;">
          <button type="button" class="mingle-filter-btn" style="padding:2px 7px;" onclick="window.MafazaMingleRunning.adjustStickerScale(0.1)">+</button>
          <span id="mingleStickerScalePct" style="font-size:11px;font-weight:900;color:#FC4C02;min-width:36px;text-align:right;">${scalePct}%</span>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;width:100%;">
          ${elemBtns}
          ${isGrouped ? `<button type="button" class="mingle-filter-btn ${!st || st.showBrandWordmark !== false ? 'active' : ''}" onclick="window.MafazaMingleRunning.toggleStickerBrandWordmark()">🏷️ STRAVA</button>` : ''}
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;width:100%;">
          ${presetBtns}
          <button type="button" class="mingle-filter-btn ${st?.theme === 'white' ? 'active' : ''}" onclick="window.MafazaMingleRunning.setStickerTheme('white')">⚪</button>
          <button type="button" class="mingle-filter-btn ${st?.theme === 'dark' ? 'active' : ''}" onclick="window.MafazaMingleRunning.setStickerTheme('dark')">⚫</button>
          <button type="button" class="mingle-filter-btn ${st?.theme === 'strava' ? 'active' : ''}" onclick="window.MafazaMingleRunning.setStickerTheme('strava')">🟠</button>
          <button type="button" class="mingle-filter-btn ${st?.theme === 'neon' ? 'active' : ''}" onclick="window.MafazaMingleRunning.setStickerTheme('neon')">🟡</button>
          <button type="button" class="mingle-filter-btn ${st?.showPillBackdrop ? 'active' : ''}" onclick="window.MafazaMingleRunning.toggleStickerBackdrop()">⬛ BG</button>
        </div>
      `;
    },

    // =========================================================================
    // RENDER CANVAS BERSIH (TANPA GARIS SELEKSI) & UPLOAD ASSET PER ITEM CETAK
    // =========================================================================
    async exportCleanFinalCanvasBlob() {
      const m = this.mingleRef || window.mingle;
      const canvas = document.getElementById('mingleFinalCanvas');
      if (!canvas || !canvas.width) return null;
      const prevSel = this.stickerState ? this.stickerState.selectedKey : null;
      const prevDrag = this.draggingStickerKey;
      if (this.stickerState) this.stickerState.selectedKey = null;
      this.draggingStickerKey = null;
      if (m) await m.renderResultCanvas();
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (this.stickerState) this.stickerState.selectedKey = prevSel;
      this.draggingStickerKey = prevDrag;
      if (m && prevSel) await m.renderResultCanvas();
      return blob;
    },

    async uploadCurrentCanvasItemAsset() {
      const m = this.mingleRef || window.mingle;
      if (!m) throw new Error('Mingle belum siap.');
      const blob = await this.exportCleanFinalCanvasBlob();
      if (!blob) throw new Error('Canvas foto kosong.');

      const fd = new FormData();
      fd.append('finalImage', blob, `run_print_${Date.now()}.jpg`);
      fd.append('tenantId', m.tenantId || 'tenant_studiokeren_01');
      fd.append('eventId', m.eventId || '');
      if (m.sessionId && !String(m.sessionId).startsWith('sess_mgl_off_')) {
        fd.append('sessionId', m.sessionId);
      }
      if (m.guestPass && m.guestPass.id) fd.append('guestPassId', m.guestPass.id);
      if (m.selectedTemplate && m.selectedTemplate.id && !m.selectedTemplate.isBorderlessRunning) {
        fd.append('templateId', m.selectedTemplate.id);
      }
      fd.append('mode', m.capturedPhotos && m.capturedPhotos.length > 1 ? 'multi' : 'single');

      const res = await fetch('/api/running/mingle/upload-item-image', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data.mediaAssetId) {
        throw new Error(data.error || 'Gagal mengunggah foto cetak.');
      }
      if (data.sessionId && (!m.sessionId || String(m.sessionId).startsWith('sess_mgl_off_'))) {
        m.sessionId = data.sessionId;
      }
      return data;
    },

    // =========================================================================
    // PANEL ORDER & KERANJANG CETAK DI LAYAR HASIL MINGLE
    // =========================================================================
    renderResultPanels() {
      this.renderStickerToolbar();
      const panel = document.getElementById('mingleRunningOrderPanel');
      if (!panel) return;
      if (!this.enabled) {
        panel.style.display = 'none';
        return;
      }
      panel.style.display = 'flex';
      const stLabel = this.getStationLabel(this.printerStation);

      if (this.activeOrder) {
        const o = this.activeOrder;
        const q = o.quota || {};
        const rem4 = q.remaining4R ?? o.qty4R;
        const rem5 = q.remaining5R ?? o.qty5R;
        const remMag = q.remainingMagnet ?? o.qtyMagnet;
        const sentList = (o.items || []).map((it, idx) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:11px;padding:4px 7px;background:#FFF;border:1px solid var(--border-soft);border-radius:8px;">
            <span><strong>#${idx + 1}</strong> ${esc(it.poseLabel || 'Foto')} · <strong>${esc(it.paperSize)} × ${it.copies}</strong>${it.magnetQty > 0 ? ` · 🧲+${it.magnetQty}` : ''}</span>
            <span style="color:#15803D;font-weight:800;">✓ Terkirim</span>
          </div>
        `).join('');

        panel.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <strong style="font-size:12.5px;color:#381E11;">🏃 ${esc(o.orderCode)} — ${esc(o.runnerName || 'Pelari')}</strong>
            <span style="font-size:10.5px;font-weight:800;padding:2px 8px;border-radius:99px;background:#DCFCE7;color:#166534;">✅ LUNAS · ${esc(stLabel)}</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:5px;text-align:center;">
            <div style="background:#FFF;border:1.5px solid ${rem4 > 0 ? '#FC4C02' : '#EAD8C7'};border-radius:10px;padding:5px;">
              <div style="font-size:10px;color:var(--text-muted);font-weight:700;">Sisa 4R</div>
              <strong style="font-size:15px;color:${rem4 > 0 ? '#FC4C02' : '#16A34A'};">${rem4}/${o.qty4R}</strong>
            </div>
            <div style="background:#FFF;border:1.5px solid ${rem5 > 0 ? '#D4A754' : '#EAD8C7'};border-radius:10px;padding:5px;">
              <div style="font-size:10px;color:var(--text-muted);font-weight:700;">Sisa 5R</div>
              <strong style="font-size:15px;color:${rem5 > 0 ? '#B45309' : '#16A34A'};">${rem5}/${o.qty5R}</strong>
            </div>
            <div style="background:#FFF;border:1.5px solid ${remMag > 0 ? '#F59E0B' : '#EAD8C7'};border-radius:10px;padding:5px;">
              <div style="font-size:10px;color:var(--text-muted);font-weight:700;">🧲 Magnet</div>
              <strong style="font-size:15px;color:#B45309;">${remMag}/${o.qtyMagnet}</strong>
            </div>
          </div>
          ${sentList ? `<div style="display:flex;flex-direction:column;gap:4px;">${sentList}</div>` : ''}
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${(rem4 + rem5) > 0 ? `
              <button type="button" class="btn btn-coral" style="flex:1;padding:9px 10px;font-size:12.5px;font-weight:800;" onclick="window.MafazaMingleRunning.openDispatchPrintModal()">
                🖨️ Kirim Foto Ini ke ${esc(stLabel)}
              </button>
            ` : `
              <div style="flex:1;text-align:center;font-size:12px;font-weight:800;color:#15803D;background:#DCFCE7;padding:8px;border-radius:10px;">
                🎉 Semua kuota cetak sudah dikirim!
              </div>
            `}
            <button type="button" class="btn btn-secondary" style="padding:8px 10px;font-size:11.5px;font-weight:800;" onclick="window.MafazaMingleRunning.openTopupModal()">➕ Tambah</button>
          </div>
        `;
        return;
      }

      // MODE WALK-IN (TANPA SCAN QR PELARI — JALUR 2 & JALUR 3)
      const cfg = this.runCfg || {};
      let cartTotal = 0;
      const cartHtml = this.walkinCart.map((it, idx) => {
        const sub = (it.copies * (it.paperSize === '5R' ? cfg.price5R : cfg.price4R)) + (it.magnetQty * cfg.priceMagnet);
        cartTotal += sub;
        return `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:11.5px;padding:5px 8px;background:#FFF;border:1px solid var(--border-soft);border-radius:8px;">
            <span><strong>${esc(it.poseLabel)}</strong> · ${esc(it.paperSize)} × ${it.copies}${it.magnetQty > 0 ? ` · 🧲+${it.magnetQty}` : ''} (${formatRp(sub)})</span>
            <button type="button" onclick="window.MafazaMingleRunning.removeWalkinCartItem(${idx})" style="border:none;background:#FEE2E2;color:#B91C1C;border-radius:6px;padding:2px 6px;font-weight:800;cursor:pointer;">✕</button>
          </div>
        `;
      }).join('');

      if (this.walkinSoftcopyOnly && this.walkinCart.length === 0) {
        cartTotal = cfg.priceSoftcopy || 15000;
      }

      panel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong style="font-size:12.5px;color:#381E11;">🚶 Mode Langsung (Walk-In / Tanpa HP)</strong>
          <span style="font-size:10.5px;font-weight:800;padding:2px 8px;border-radius:99px;background:#FFF0DB;color:#B45309;">🖨️ ${esc(stLabel)}</span>
        </div>
        <button type="button" class="btn btn-teal" style="width:100%;padding:9px;font-size:12.5px;font-weight:800;background:#1F5B56;color:#FFF;" onclick="window.MafazaMingleRunning.openAddWalkinItemModal()">
          ➕ Masukkan Foto di Layar Ini ke Daftar Cetak
        </button>
        ${cartHtml ? `<div style="display:flex;flex-direction:column;gap:4px;">${cartHtml}</div>` : `<div style="font-size:11px;color:var(--text-muted);text-align:center;">Klik tombol di atas untuk pilih 4R/5R/Magnet (bisa beda-beda foto!).</div>`}
        ${cfg.softcopyEnabled && this.walkinCart.length === 0 ? `
          <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;color:#1F5B56;cursor:pointer;">
            <input type="checkbox" ${this.walkinSoftcopyOnly ? 'checked' : ''} onchange="window.MafazaMingleRunning.toggleWalkinSoftcopy(this.checked)">
            <span>📱 Beli Softcopy Saja (${formatRp(cfg.priceSoftcopy)})</span>
          </label>
        ` : ''}
        ${(this.walkinCart.length > 0 || this.walkinSoftcopyOnly) ? `
          <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:900;color:#FC4C02;padding:4px 2px;">
            <span>Total Tagihan:</span><span>${formatRp(cartTotal)}</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <button type="button" class="btn btn-coral" style="padding:8px 6px;font-size:11.5px;font-weight:800;" onclick="window.MafazaMingleRunning.openWalkinCheckoutModal('field')">
              💵 Bayar di Kru (Cetak)
            </button>
            <button type="button" class="btn btn-secondary" style="padding:8px 6px;font-size:11.5px;font-weight:800;border-color:#D97706;color:#92400E;background:#FFFBEB;" onclick="window.MafazaMingleRunning.openWalkinCheckoutModal('booth')">
              ⏳ Bayar di Booth (Tahan)
            </button>
          </div>
        ` : ''}
      `;
    },

    // =========================================================================
    // DISPATCH CETAK PRE-ORDER (Jalur 1)
    // =========================================================================
    openDispatchPrintModal() {
      const o = this.activeOrder;
      if (!o) return;
      const q = o.quota || {};
      const rem4 = q.remaining4R ?? o.qty4R;
      const rem5 = q.remaining5R ?? o.qty5R;
      const remMag = q.remainingMagnet ?? o.qtyMagnet;
      const defaultPaper = rem4 > 0 ? '4R' : '5R';

      const modal = document.getElementById('mingleRunDispatchModal');
      if (!modal) return;
      const m = this.mingleRef || window.mingle;
      const curPoseNum = (m && m.slotAssignments && m.slotAssignments[0] !== undefined) ? (m.slotAssignments[0] + 1) : 1;

      document.getElementById('mingleRunDispTitle').innerText = `🖨️ Kirim Cetak — ${o.orderCode} (${o.runnerName || 'Pelari'})`;
      document.getElementById('mingleRunDispPaper').innerHTML = `
        ${rem4 > 0 ? `<option value="4R" ${defaultPaper === '4R' ? 'selected' : ''}>📄 4R (Sisa kuota: ${rem4} lbr)</option>` : ''}
        ${rem5 > 0 ? `<option value="5R" ${defaultPaper === '5R' ? 'selected' : ''}>📄 5R (Sisa kuota: ${rem5} lbr)</option>` : ''}
      `;
      document.getElementById('mingleRunDispCopies').value = '1';
      document.getElementById('mingleRunDispMagnet').value = '0';
      document.getElementById('mingleRunDispMagnetHint').innerText = `Sisa kuota magnet order ini: ${remMag} pcs`;
      document.getElementById('mingleRunDispPoseLabel').value = `Pose #${curPoseNum}`;
      document.getElementById('mingleRunDispErr').style.display = 'none';
      modal.style.display = 'flex';
    },

    async submitDispatchPrint() {
      const o = this.activeOrder;
      if (!o) return;
      const btn = document.getElementById('btnMingleRunDispSubmit');
      const errEl = document.getElementById('mingleRunDispErr');
      const paperSize = document.getElementById('mingleRunDispPaper').value;
      const copies = parseInt(document.getElementById('mingleRunDispCopies').value, 10) || 1;
      const magnetQty = parseInt(document.getElementById('mingleRunDispMagnet').value, 10) || 0;
      const poseLabel = document.getElementById('mingleRunDispPoseLabel').value.trim() || 'Foto';

      errEl.style.display = 'none';
      btn.disabled = true;
      btn.innerText = '⏳ Mengunggah & mengirim...';

      try {
        const up = await this.uploadCurrentCanvasItemAsset();
        const res = await fetch(`/api/running/orders/${encodeURIComponent(o.id)}/dispatch-print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            photoSessionId: up.sessionId,
            mediaAssetId: up.mediaAssetId,
            paperSize,
            copies,
            magnetQty,
            printerStation: this.printerStation,
            poseLabel
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal mengirim cetak.');

        this.activeOrder = data.order;
        if (this.mingleRef) this.mingleRef._sessionPrintDispatched = true;
        document.getElementById('mingleRunDispatchModal').style.display = 'none';
        this.renderActiveOrderBanner();
        this.renderResultPanels();
        if (this.mingleRef) {
          this.mingleRef.showToast(`🖨️ ${poseLabel} (${paperSize} × ${copies}${magnetQty > 0 ? ` + 🧲${magnetQty}` : ''}) terkirim ke ${this.getStationLabel(this.printerStation)}!`, '✅', 3400);
        }
      } catch (e) {
        errEl.innerText = e.message;
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.innerText = '🚀 Kirim ke Laptop Operator';
      }
    },

    // =========================================================================
    // TOP-UP / TAMBAH CETAK DI TEMPAT
    // =========================================================================
    openTopupModal() {
      if (!this.activeOrder) return;
      document.getElementById('mingleRunTopup4R').value = '0';
      document.getElementById('mingleRunTopup5R').value = '0';
      document.getElementById('mingleRunTopupMag').value = '0';
      document.getElementById('mingleRunTopupCode').value = sessionStorage.getItem(CREW_CODE_SESSION_KEY) || '';
      document.getElementById('mingleRunTopupErr').style.display = 'none';
      document.getElementById('mingleRunTopupModal').style.display = 'flex';
    },

    async submitTopup() {
      if (!this.activeOrder) return;
      const errEl = document.getElementById('mingleRunTopupErr');
      const code = document.getElementById('mingleRunTopupCode').value.trim();
      errEl.style.display = 'none';
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(this.activeOrder.id)}/topup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            add4R: parseInt(document.getElementById('mingleRunTopup4R').value, 10) || 0,
            add5R: parseInt(document.getElementById('mingleRunTopup5R').value, 10) || 0,
            addMagnet: parseInt(document.getElementById('mingleRunTopupMag').value, 10) || 0,
            paymentMethod: document.getElementById('mingleRunTopupMethod').value,
            crewCode: code,
            actorName: 'Kru Mingle'
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal tambah order.');
        try { sessionStorage.setItem(CREW_CODE_SESSION_KEY, code); } catch (e) {}
        this.activeOrder = data.order;
        document.getElementById('mingleRunTopupModal').style.display = 'none';
        this.renderActiveOrderBanner();
        this.renderResultPanels();
        if (this.mingleRef) this.mingleRef.showToast(`✅ Kuota bertambah (+${formatRp(data.addedAmount)}) & tercatat di Penjualan!`, '💰', 3200);
      } catch (e) {
        errEl.innerText = e.message;
        errEl.style.display = 'block';
      }
    },

    // =========================================================================
    // WALK-IN KERANJANG CETAK (Jalur 2: Bayar di Kru & Jalur 3: Bayar di Booth)
    // =========================================================================
    toggleWalkinSoftcopy(checked) {
      this.walkinSoftcopyOnly = Boolean(checked);
      this.renderResultPanels();
    },

    removeWalkinCartItem(idx) {
      this.walkinCart.splice(idx, 1);
      this.renderResultPanels();
    },

    openAddWalkinItemModal() {
      const m = this.mingleRef || window.mingle;
      const curPoseNum = (m && m.slotAssignments && m.slotAssignments[0] !== undefined) ? (m.slotAssignments[0] + 1) : 1;
      const is5r = m && m.isDefaultTemplate5R && m.isDefaultTemplate5R();
      document.getElementById('mingleWalkinPaper').value = is5r ? '5R' : '4R';
      document.getElementById('mingleWalkinCopies').value = '1';
      document.getElementById('mingleWalkinMagnet').value = '0';
      document.getElementById('mingleWalkinPoseLabel').value = `Pose #${curPoseNum}`;
      document.getElementById('mingleWalkinItemErr').style.display = 'none';
      document.getElementById('mingleRunWalkinItemModal').style.display = 'flex';
    },

    async confirmAddWalkinItem() {
      const btn = document.getElementById('btnMingleWalkinAddSubmit');
      const errEl = document.getElementById('mingleWalkinItemErr');
      const paperSize = document.getElementById('mingleWalkinPaper').value;
      const copies = Math.max(1, parseInt(document.getElementById('mingleWalkinCopies').value, 10) || 1);
      const magnetQty = Math.min(copies, Math.max(0, parseInt(document.getElementById('mingleWalkinMagnet').value, 10) || 0));
      const poseLabel = document.getElementById('mingleWalkinPoseLabel').value.trim() || `Foto #${this.walkinCart.length + 1}`;

      errEl.style.display = 'none';
      btn.disabled = true;
      btn.innerText = '⏳ Menyimpan foto...';
      try {
        const up = await this.uploadCurrentCanvasItemAsset();
        this.walkinSoftcopyOnly = false;
        this.walkinCart.push({
          photoSessionId: up.sessionId,
          mediaAssetId: up.mediaAssetId,
          paperSize,
          copies,
          magnetQty,
          poseLabel
        });
        document.getElementById('mingleRunWalkinItemModal').style.display = 'none';
        this.renderResultPanels();
        if (this.mingleRef) {
          this.mingleRef.showToast(`✅ ${poseLabel} (${paperSize} × ${copies}) masuk keranjang! Pilih pose lain atau langsung checkout.`, '🛒', 2800);
        }
      } catch (e) {
        errEl.innerText = e.message;
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.innerText = '➕ Tambahkan ke Keranjang';
      }
    },

    openWalkinCheckoutModal(paymentLocation) {
      this._pendingWalkinLocation = paymentLocation === 'booth' ? 'booth' : 'field';
      const isBooth = this._pendingWalkinLocation === 'booth';
      document.getElementById('mingleWalkinCoTitle').innerText = isBooth
        ? '⏳ Bayar di Booth Operator (Tahan Cetak)'
        : '💵 Bayar Langsung di Kru Mingle (Langsung Cetak)';
      document.getElementById('mingleWalkinCoDesc').innerText = isBooth
        ? 'Foto & pesanan akan dikirim ke Laptop Operator dengan status BELUM BAYAR (tidak dicetak dulu sampai pelari bayar di booth).'
        : 'Konfirmasi uang Cash/QRIS sudah diterima di kru Mingle. Foto langsung otomatis dicetak di Laptop Operator!';
      document.getElementById('mingleWalkinCoCrewWrap').style.display = isBooth ? 'none' : 'block';
      document.getElementById('mingleWalkinCoCode').value = sessionStorage.getItem(CREW_CODE_SESSION_KEY) || '';
      document.getElementById('mingleWalkinCoName').value = (this.stickerState && this.stickerState.data && this.stickerState.data.runnerName) || '';
      document.getElementById('mingleWalkinCoBib').value = (this.stickerState && this.stickerState.data && this.stickerState.data.bibNumber) || '';
      document.getElementById('mingleWalkinCoErr').style.display = 'none';
      document.getElementById('mingleRunWalkinCheckoutModal').style.display = 'flex';
    },

    async submitWalkinCheckout() {
      const m = this.mingleRef || window.mingle;
      const errEl = document.getElementById('mingleWalkinCoErr');
      const btn = document.getElementById('btnMingleWalkinCoSubmit');
      const isBooth = this._pendingWalkinLocation === 'booth';
      const runnerName = document.getElementById('mingleWalkinCoName').value.trim();
      const bibNumber = document.getElementById('mingleWalkinCoBib').value.trim();
      const paymentMethod = document.getElementById('mingleWalkinCoMethod').value;
      const crewCode = document.getElementById('mingleWalkinCoCode').value.trim();

      if (!runnerName) {
        errEl.innerText = 'Isi Nama Pelari agar operator booth mudah memanggil / mencari fotonya.';
        errEl.style.display = 'block';
        return;
      }
      if (!isBooth && !crewCode) {
        errEl.innerText = 'Masukkan Kode Khusus Kru untuk konfirmasi pembayaran lunas.';
        errEl.style.display = 'block';
        return;
      }

      errEl.style.display = 'none';
      btn.disabled = true;
      btn.innerText = '⏳ Memproses...';
      try {
        const stData = (this.stickerState && this.stickerState.data) || {};
        const res = await fetch('/api/running/walkin-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId: m ? m.eventId : null,
            runnerName,
            bibNumber,
            routeCategory: stData.routeCategory || '',
            routeMapUrl: stData.routeMapUrl || '',
            stravaDistanceKm: stData.distanceKm || '',
            stravaDuration: stData.duration || '',
            stravaPace: stData.pace || '',
            stravaEnabled: Boolean(this.stickerState && this.stickerState.enabled),
            paymentLocation: this._pendingWalkinLocation,
            paymentMethod,
            crewCode,
            printerStation: this.printerStation,
            guestPassId: m && m.guestPass ? m.guestPass.id : null,
            photoSessionId: m && m.sessionId && !String(m.sessionId).startsWith('sess_mgl_off_') ? m.sessionId : null,
            items: this.walkinCart,
            includeSoftcopy: this.walkinSoftcopyOnly,
            actorName: 'Kru Mingle'
          })
        });
        const data = await res.json();
        if (!res.ok || !data.order) throw new Error(data.error || 'Gagal membuat order walk-in.');
        if (!isBooth && crewCode) {
          try { sessionStorage.setItem(CREW_CODE_SESSION_KEY, crewCode); } catch (e) {}
        }
        this.activeOrder = data.order;
        this.walkinCart = [];
        this.walkinSoftcopyOnly = false;
        this.applyActiveOrderGuestPassToMingle();
        if (m) m._sessionPrintDispatched = true;

        document.getElementById('mingleRunWalkinCheckoutModal').style.display = 'none';
        this.renderActiveOrderBanner();
        this.renderResultPanels();

        // Tampilkan nomor order besar agar kru mudah info ke pelari yang tidak bawa HP
        const stLbl = this.getStationLabel(this.printerStation);
        const infoModal = document.getElementById('mingleRunOrderDoneModal');
        if (infoModal) {
          document.getElementById('mingleRunDoneCode').innerText = data.order.orderCode;
          document.getElementById('mingleRunDoneName').innerText = `${data.order.runnerName} • ${formatRp(data.order.totalAmount)}`;
          document.getElementById('mingleRunDoneNote').innerText = isBooth
            ? `🔒 Status: BELUM BAYAR (Tahan Cetak). Arahkan pelari bayar ke Meja ${stLbl} dan sebutkan nomor ${data.order.orderCode}!`
            : `✅ Status: LUNAS! Foto langsung dicetak di Meja ${stLbl}. Pelari cukup ambil dengan nomor ${data.order.orderCode}!`;
          infoModal.style.display = 'flex';
        }
      } catch (e) {
        errEl.innerText = e.message;
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.innerText = '✅ Konfirmasi Order';
      }
    }
  };

  global.MafazaMingleRunning = MingleRunning;
})(typeof window !== 'undefined' ? window : globalThis);
