/**
 * Shared Framed Photo & Scannable QR Gallery Viewer for Kiosk and Mingle (/kiosk & /mingle).
 * Lets operators inspect framed photos (server-synced + local offline pending), filter by print status,
 * preview in fullscreen, and display the scannable guest QR code modal without Admin login.
 */
(function () {
  if (typeof window === 'undefined' || window.MafazaEventGalleryViewer) return;

  const MODAL_ID = 'pbEventPhotosModal';
  const ZOOM_ID = 'pbEventPhotoZoomOverlay';
  const QR_ID = 'pbEventPhotoQrModal';

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // Reusable Pinch-to-Zoom (iPad/Android/Touchscreen), Pan, Double-Tap & Wheel Zoom Controller
  function attachImageZoomController(stageEl, imgEl, opts = {}) {
    if (!stageEl || !imgEl) return null;
    if (stageEl.__pbZoomController) return stageEl.__pbZoomController;

    const minScale = Math.max(1, Number(opts.minScale) || 1);
    const maxScale = Math.max(2, Number(opts.maxScale) || 6);
    const quickScale = Math.min(maxScale, Math.max(1.8, Number(opts.quickScale) || 2.5));
    const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;

    let scale = 1;
    let tx = 0;
    let ty = 0;

    // Touch pinch/pan state
    let pinchActive = false;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let pinchLastMidX = 0;
    let pinchLastMidY = 0;
    let touchPanActive = false;
    let touchPanStartX = 0;
    let touchPanStartY = 0;
    let touchPanOriginX = 0;
    let touchPanOriginY = 0;
    let touchMoved = false;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;

    // Mouse pan state
    let mouseDragActive = false;
    let mouseDragStartX = 0;
    let mouseDragStartY = 0;
    let mouseDragOriginX = 0;
    let mouseDragOriginY = 0;

    stageEl.style.touchAction = 'none';
    stageEl.style.userSelect = 'none';
    stageEl.style.webkitUserSelect = 'none';
    imgEl.style.transformOrigin = 'center center';
    imgEl.style.willChange = 'transform';
    imgEl.style.userSelect = 'none';
    imgEl.style.webkitUserDrag = 'none';
    imgEl.style.pointerEvents = 'none';
    imgEl.draggable = false;

    const getStageRect = () => {
      if (typeof stageEl.getBoundingClientRect === 'function') {
        return stageEl.getBoundingClientRect();
      }
      return { left: 0, top: 0, width: stageEl.clientWidth || 800, height: stageEl.clientHeight || 600 };
    };

    const clampTransform = () => {
      scale = Math.max(minScale, Math.min(maxScale, scale));
      if (scale <= 1.005) {
        scale = 1;
        tx = 0;
        ty = 0;
        return;
      }
      const rect = getStageRect();
      const stageW = stageEl.clientWidth || rect.width || 0;
      const stageH = stageEl.clientHeight || rect.height || 0;
      const baseW = imgEl.offsetWidth || stageW;
      const baseH = imgEl.offsetHeight || stageH;
      const maxTx = Math.max(0, (baseW * scale - stageW) / 2);
      const maxTy = Math.max(0, (baseH * scale - stageH) / 2);
      tx = Math.max(-maxTx, Math.min(maxTx, tx));
      ty = Math.max(-maxTy, Math.min(maxTy, ty));
    };

    const applyTransform = (animate = false) => {
      clampTransform();
      imgEl.style.transition = animate ? 'transform 0.18s ease-out' : 'none';
      imgEl.style.transform = scale > 1
        ? `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
        : 'translate3d(0px, 0px, 0) scale(1)';
      stageEl.style.cursor = scale > 1 ? (mouseDragActive ? 'grabbing' : 'grab') : 'zoom-in';
      if (onChange) {
        try { onChange({ scale, tx, ty, isZoomed: scale > 1.01 }); } catch (e) {}
      }
    };

    const zoomAtClientPoint = (targetScale, clientX, clientY, deltaMidX = 0, deltaMidY = 0, animate = false) => {
      const nextScale = Math.max(minScale, Math.min(maxScale, targetScale));
      if (nextScale <= 1.005) {
        scale = 1;
        tx = 0;
        ty = 0;
        applyTransform(animate);
        return;
      }
      const rect = getStageRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const ox = (typeof clientX === 'number' ? clientX : cx) - cx;
      const oy = (typeof clientY === 'number' ? clientY : cy) - cy;
      const prevScale = scale || 1;
      const imgX = (ox - tx) / prevScale;
      const imgY = (oy - ty) / prevScale;
      scale = nextScale;
      tx = ox + deltaMidX - imgX * scale;
      ty = oy + deltaMidY - imgY * scale;
      applyTransform(animate);
    };

    const getTouchDistance = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    const getTouchMidpoint = (t0, t1) => ({
      x: (t0.clientX + t1.clientX) / 2,
      y: (t0.clientY + t1.clientY) / 2
    });

    const isControlElement = (target) => Boolean(target && typeof target.closest === 'function' && target.closest('button, a, input, select, [data-zoom-ui="1"]'));

    const onTouchStart = (e) => {
      if (isControlElement(e.target)) return;
      const touches = e.touches;
      if (!touches || touches.length === 0) return;
      if (touches.length >= 2) {
        e.preventDefault();
        pinchActive = true;
        touchPanActive = false;
        touchMoved = true;
        pinchStartDist = Math.max(1, getTouchDistance(touches[0], touches[1]));
        pinchStartScale = scale;
        const mid = getTouchMidpoint(touches[0], touches[1]);
        pinchLastMidX = mid.x;
        pinchLastMidY = mid.y;
      } else if (touches.length === 1) {
        if (scale > 1) e.preventDefault();
        pinchActive = false;
        touchPanActive = true;
        touchMoved = false;
        touchPanStartX = touches[0].clientX;
        touchPanStartY = touches[0].clientY;
        touchPanOriginX = tx;
        touchPanOriginY = ty;
      }
    };

    const onTouchMove = (e) => {
      if (isControlElement(e.target)) return;
      const touches = e.touches;
      if (!touches || touches.length === 0) return;
      if (touches.length >= 2) {
        e.preventDefault();
        const dist = Math.max(1, getTouchDistance(touches[0], touches[1]));
        const mid = getTouchMidpoint(touches[0], touches[1]);
        if (!pinchActive) {
          pinchActive = true;
          touchPanActive = false;
          pinchStartDist = dist;
          pinchStartScale = scale;
          pinchLastMidX = mid.x;
          pinchLastMidY = mid.y;
          return;
        }
        const dmx = mid.x - pinchLastMidX;
        const dmy = mid.y - pinchLastMidY;
        const nextScale = pinchStartScale * (dist / Math.max(1, pinchStartDist));
        zoomAtClientPoint(nextScale, pinchLastMidX, pinchLastMidY, dmx, dmy, false);
        pinchLastMidX = mid.x;
        pinchLastMidY = mid.y;
        touchMoved = true;
      } else if (touches.length === 1 && touchPanActive) {
        const dx = touches[0].clientX - touchPanStartX;
        const dy = touches[0].clientY - touchPanStartY;
        if (Math.hypot(dx, dy) > 6) touchMoved = true;
        if (scale > 1) {
          e.preventDefault();
          tx = touchPanOriginX + dx;
          ty = touchPanOriginY + dy;
          applyTransform(false);
        }
      }
    };

    const onTouchEnd = (e) => {
      if (isControlElement(e.target)) return;
      const touches = e.touches || [];
      if (touches.length >= 2) {
        pinchActive = true;
        pinchStartDist = Math.max(1, getTouchDistance(touches[0], touches[1]));
        pinchStartScale = scale;
        const mid = getTouchMidpoint(touches[0], touches[1]);
        pinchLastMidX = mid.x;
        pinchLastMidY = mid.y;
        return;
      }
      if (touches.length === 1) {
        // Transisi mulus dari 2 jari ke 1 jari tanpa loncat
        pinchActive = false;
        touchPanActive = true;
        touchPanStartX = touches[0].clientX;
        touchPanStartY = touches[0].clientY;
        touchPanOriginX = tx;
        touchPanOriginY = ty;
        return;
      }

      // Semua jari terangkat — deteksi ketuk 2x (double-tap) untuk cepat cek fokus
      const wasSingleTap = !pinchActive && !touchMoved && e.changedTouches && e.changedTouches.length === 1;
      pinchActive = false;
      touchPanActive = false;
      if (wasSingleTap) {
        const t = e.changedTouches[0];
        const now = Date.now();
        if (now - lastTapTime <= 320 && Math.hypot(t.clientX - lastTapX, t.clientY - lastTapY) <= 32) {
          e.preventDefault();
          lastTapTime = 0;
          if (scale > 1.05) {
            zoomAtClientPoint(1, t.clientX, t.clientY, 0, 0, true);
          } else {
            zoomAtClientPoint(quickScale, t.clientX, t.clientY, 0, 0, true);
          }
        } else {
          lastTapTime = now;
          lastTapX = t.clientX;
          lastTapY = t.clientY;
        }
      }
      if (scale <= 1.02) applyTransform(true);
    };

    const onWheel = (e) => {
      if (isControlElement(e.target)) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : (1 / 1.18);
      zoomAtClientPoint(scale * factor, e.clientX, e.clientY, 0, 0, false);
    };

    const onMouseDown = (e) => {
      if (e.button !== 0 || isControlElement(e.target) || scale <= 1) return;
      e.preventDefault();
      mouseDragActive = true;
      mouseDragStartX = e.clientX;
      mouseDragStartY = e.clientY;
      mouseDragOriginX = tx;
      mouseDragOriginY = ty;
      applyTransform(false);
    };

    const onMouseMove = (e) => {
      if (!mouseDragActive) return;
      tx = mouseDragOriginX + (e.clientX - mouseDragStartX);
      ty = mouseDragOriginY + (e.clientY - mouseDragStartY);
      applyTransform(false);
    };

    const onMouseUp = () => {
      if (!mouseDragActive) return;
      mouseDragActive = false;
      applyTransform(false);
    };

    const onDblClick = (e) => {
      if (isControlElement(e.target)) return;
      e.preventDefault();
      if (scale > 1.05) {
        zoomAtClientPoint(1, e.clientX, e.clientY, 0, 0, true);
      } else {
        zoomAtClientPoint(quickScale, e.clientX, e.clientY, 0, 0, true);
      }
    };

    const preventSafariGesture = (e) => {
      if (!isControlElement(e.target)) e.preventDefault();
    };

    if (typeof stageEl.addEventListener === 'function') {
      stageEl.addEventListener('touchstart', onTouchStart, { passive: false });
      stageEl.addEventListener('touchmove', onTouchMove, { passive: false });
      stageEl.addEventListener('touchend', onTouchEnd, { passive: false });
      stageEl.addEventListener('touchcancel', onTouchEnd, { passive: false });
      stageEl.addEventListener('wheel', onWheel, { passive: false });
      stageEl.addEventListener('mousedown', onMouseDown);
      stageEl.addEventListener('dblclick', onDblClick);
      stageEl.addEventListener('gesturestart', preventSafariGesture, { passive: false });
      stageEl.addEventListener('gesturechange', preventSafariGesture, { passive: false });
      stageEl.addEventListener('gestureend', preventSafariGesture, { passive: false });
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    }

    const controller = {
      reset(animate = false) {
        scale = 1;
        tx = 0;
        ty = 0;
        pinchActive = false;
        touchPanActive = false;
        mouseDragActive = false;
        applyTransform(animate);
      },
      setZoom(nextScale, animate = true) {
        const rect = getStageRect();
        zoomAtClientPoint(nextScale, rect.left + rect.width / 2, rect.top + rect.height / 2, 0, 0, animate);
      },
      stepZoom(factor = 1.35, animate = true) {
        this.setZoom(scale * factor, animate);
      },
      toggleQuickFocus(animate = true) {
        if (scale < quickScale - 0.15) {
          this.setZoom(quickScale, animate);
        } else if (scale < 3.8) {
          this.setZoom(Math.min(maxScale, 4.0), animate);
        } else {
          this.reset(animate);
        }
      },
      zoomAtClientPoint,
      getState() {
        return { scale, tx, ty, isZoomed: scale > 1.01 };
      }
    };

    stageEl.__pbZoomController = controller;
    applyTransform(false);
    return controller;
  }

  window.MafazaImageZoomController = { attach: attachImageZoomController };

  function formatPaperLabel(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw) return '4R';
    if (raw === '5R' || raw === '5X7' || raw === '1500X2100' || raw === '2100X1500') return '5R';
    if (raw === '2X6' || raw === 'STRIP') return 'Strip';
    return '4R';
  }

  async function fetchJsonWithTimeout(url, timeoutMs = 6000) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : {});
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const viewer = {
    eventId: null,
    eventName: null,
    filterKey: 'all',
    allItems: [],
    filteredItems: [],
    zoomIdx: 0,
    onToast: null,

    ensureDom() {
      if (document.getElementById(MODAL_ID)) return;
      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <div id="${MODAL_ID}" style="display:none;position:fixed;inset:0;z-index:10040;background:rgba(20,12,8,0.84);backdrop-filter:blur(6px);align-items:center;justify-content:center;padding:16px;">
          <div style="background:#FFFDF9;border:2px solid #EAD8C7;border-radius:24px;width:min(96vw,960px);max-height:92dvh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,0.45);color:#381E11;font-family:inherit;" data-modal-card="1">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:16px 20px;border-bottom:1.5px solid #EAD8C7;background:#FFF7EB;flex-wrap:wrap;">
              <div>
                <h3 id="pbEventPhotosTitle" style="margin:0;font-size:18px;font-weight:800;color:#7B482E;">🖼️ Galeri Foto Berframe</h3>
                <div id="pbEventPhotosSubtitle" style="font-size:12px;color:#6E584B;font-weight:600;margin-top:2px;">Memuat hasil foto berframe...</div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-secondary pb-evphoto-filter" data-filter="all" style="padding:6px 12px;font-size:12px;font-weight:800;">Semua</button>
                <button type="button" class="btn btn-secondary pb-evphoto-filter" data-filter="unprinted" style="padding:6px 12px;font-size:12px;font-weight:800;">Belum Cetak</button>
                <button type="button" class="btn btn-secondary pb-evphoto-filter" data-filter="ordered" style="padding:6px 12px;font-size:12px;font-weight:800;">📝 Ada Pesanan</button>
                <button type="button" id="pbEventPhotosRefreshBtn" class="btn btn-teal" style="padding:7px 12px;font-size:12px;font-weight:800;">🔄 Segarkan</button>
                <button type="button" id="pbEventPhotosCloseBtn" style="width:36px;height:36px;border-radius:50%;border:none;background:rgba(123,72,46,0.14);color:#7B482E;font-size:16px;font-weight:800;cursor:pointer;">✕</button>
              </div>
            </div>
            <div id="pbEventPhotosBody" style="padding:16px 20px;overflow-y:auto;flex:1;"></div>
          </div>

          <div id="${ZOOM_ID}" style="display:none;position:fixed;inset:0;z-index:10055;background:rgba(12,7,4,0.92);align-items:center;justify-content:center;padding:16px;">
            <div style="background:#FFFDF9;border:2px solid #EAD8C7;border-radius:22px;width:min(94vw,860px);max-height:92dvh;padding:14px 16px;display:flex;flex-direction:column;gap:10px;box-shadow:0 24px 64px rgba(0,0,0,0.55);color:#381E11;" data-modal-card="1">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <div>
                  <strong id="pbEventPhotoZoomTitle" style="font-size:15.5px;color:#7B482E;">🖼️ Hasil Foto</strong>
                  <div id="pbEventPhotoZoomMeta" style="font-size:11.5px;color:#6E584B;font-weight:600;"></div>
                </div>
                <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                  <button type="button" id="pbEventPhotoZoomPrevBtn" class="btn btn-secondary" style="padding:6px 11px;font-size:13px;font-weight:800;">◀</button>
                  <button type="button" id="pbEventPhotoZoomNextBtn" class="btn btn-secondary" style="padding:6px 11px;font-size:13px;font-weight:800;">▶</button>
                  <button type="button" id="pbEventPhotoZoomQrBtn" class="btn btn-coral" style="padding:6px 12px;font-size:12px;font-weight:800;display:none;">📲 Tampilkan QR</button>
                  <button type="button" id="pbEventPhotoZoomCloseBtn" class="btn btn-secondary" style="padding:6px 14px;font-size:12.5px;font-weight:800;">✕ Tutup</button>
                </div>
              </div>
              <div id="pbEventPhotoZoomStage" style="background:#1B1614;border-radius:14px;padding:10px;display:flex;align-items:center;justify-content:center;flex:1;min-height:240px;max-height:74dvh;overflow:hidden;position:relative;touch-action:none;user-select:none;">
                <img id="pbEventPhotoZoomImg" src="" alt="Preview Foto Berframe" style="max-width:100%;max-height:70dvh;object-fit:contain;border-radius:8px;user-select:none;pointer-events:none;">
                <div data-zoom-ui="1" style="position:absolute;bottom:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:6px;background:rgba(24,14,9,0.78);backdrop-filter:blur(6px);padding:5px 10px;border-radius:999px;border:1px solid rgba(255,255,255,0.2);z-index:5;">
                  <button type="button" id="pbEventPhotoZoomOutBtn" style="width:28px;height:28px;border-radius:50%;border:none;background:rgba(255,255,255,0.16);color:#fff;font-size:15px;font-weight:900;cursor:pointer;">−</button>
                  <button type="button" id="pbEventPhotoZoomResetBtn" style="padding:4px 9px;border-radius:999px;border:none;background:rgba(255,255,255,0.14);color:#FFF7EB;font-size:11.5px;font-weight:800;cursor:pointer;min-width:52px;">100%</button>
                  <button type="button" id="pbEventPhotoZoomInBtn" style="width:28px;height:28px;border-radius:50%;border:none;background:rgba(255,255,255,0.16);color:#fff;font-size:15px;font-weight:900;cursor:pointer;">+</button>
                </div>
              </div>
            </div>
          </div>

          <div id="${QR_ID}" style="display:none;position:fixed;inset:0;z-index:10065;background:rgba(24,14,9,0.88);backdrop-filter:blur(6px);align-items:center;justify-content:center;padding:20px;">
            <div style="background:#FFFDF9;border:3px solid #E6786B;border-radius:28px;padding:24px 26px;max-width:440px;width:92vw;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,0.45);display:flex;flex-direction:column;align-items:center;gap:12px;color:#381E11;" data-modal-card="1">
              <div style="display:flex;width:100%;justify-content:space-between;align-items:center;">
                <strong style="font-size:17px;color:#7B482E;">📲 Scan QR Galeri Foto</strong>
                <button type="button" id="pbEventQrCloseTopBtn" style="width:34px;height:34px;border-radius:50%;border:none;background:rgba(123,72,46,0.12);color:#7B482E;font-size:16px;font-weight:800;cursor:pointer;">✕</button>
              </div>
              <div style="background:#FFFFFF;padding:12px;border-radius:20px;border:2px solid #F0E4D7;min-width:220px;min-height:220px;display:flex;align-items:center;justify-content:center;">
                <div id="pbEventQrStatus" style="display:none;font-size:13px;font-weight:700;color:#6E584B;padding:24px;">⏳ Memuat QR Code...</div>
                <img id="pbEventQrImg" src="" alt="QR Code Galeri Tamu" style="width:min(72vw,340px);height:min(72vw,340px);display:block;object-fit:contain;image-rendering:pixelated;">
              </div>
              <p style="margin:0;font-size:12.5px;color:#6E584B;font-weight:600;">Arahkan kamera HP tamu untuk mengunduh semua foto HD</p>
              <div style="display:flex;gap:10px;width:100%;">
                <a id="pbEventQrLink" href="#" target="_blank" class="btn btn-secondary" style="flex:1;padding:10px;font-size:13px;text-decoration:none;text-align:center;">🔗 Buka Link</a>
                <button type="button" id="pbEventQrCloseBtn" class="btn btn-coral" style="flex:1;padding:10px;font-size:13px;">Tutup</button>
              </div>
            </div>
          </div>
        </div>
      `;
      while (wrap.firstElementChild) {
        document.body.appendChild(wrap.firstElementChild);
      }

      const modal = document.getElementById(MODAL_ID);
      const zoom = document.getElementById(ZOOM_ID);
      const qr = document.getElementById(QR_ID);

      modal.addEventListener('click', (ev) => {
        if (ev.target === modal) this.close();
      });
      zoom.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.target === zoom) this.closeZoom();
      });
      qr.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.target === qr) this.closeQr();
      });

      document.getElementById('pbEventPhotosCloseBtn').onclick = () => this.close();
      document.getElementById('pbEventPhotosRefreshBtn').onclick = () => this.load();
      document.getElementById('pbEventPhotoZoomPrevBtn').onclick = () => this.stepZoom(-1);
      document.getElementById('pbEventPhotoZoomNextBtn').onclick = () => this.stepZoom(1);
      document.getElementById('pbEventPhotoZoomQrBtn').onclick = () => this.openQr(this.zoomIdx);
      document.getElementById('pbEventPhotoZoomCloseBtn').onclick = () => this.closeZoom();
      document.getElementById('pbEventQrCloseTopBtn').onclick = () => this.closeQr();
      document.getElementById('pbEventQrCloseBtn').onclick = () => this.closeQr();

      const zoomStage = document.getElementById('pbEventPhotoZoomStage');
      const zoomImg = document.getElementById('pbEventPhotoZoomImg');
      const zoomResetBtn = document.getElementById('pbEventPhotoZoomResetBtn');
      this._zoomCtrl = attachImageZoomController(zoomStage, zoomImg, {
        minScale: 1,
        maxScale: 6,
        quickScale: 2.5,
        onChange: ({ scale }) => {
          if (zoomResetBtn) zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
        }
      });
      const zOut = document.getElementById('pbEventPhotoZoomOutBtn');
      const zIn = document.getElementById('pbEventPhotoZoomInBtn');
      if (zOut) zOut.onclick = (e) => { e.stopPropagation(); this._zoomCtrl && this._zoomCtrl.stepZoom(1 / 1.35, true); };
      if (zIn) zIn.onclick = (e) => { e.stopPropagation(); this._zoomCtrl && this._zoomCtrl.stepZoom(1.35, true); };
      if (zoomResetBtn) zoomResetBtn.onclick = (e) => { e.stopPropagation(); this._zoomCtrl && this._zoomCtrl.reset(true); };

      document.querySelectorAll(`#${MODAL_ID} .pb-evphoto-filter`).forEach((btn) => {
        btn.onclick = () => this.setFilter(btn.dataset.filter);
      });

      document.getElementById('pbEventPhotosBody').addEventListener('click', (ev) => {
        const qrBtn = ev.target.closest('[data-evphoto-qr]');
        if (qrBtn) {
          ev.stopPropagation();
          this.openQr(parseInt(qrBtn.dataset.evphotoQr, 10));
          return;
        }
        const zoomBtn = ev.target.closest('[data-evphoto-zoom]');
        if (zoomBtn) {
          this.openZoom(parseInt(zoomBtn.dataset.evphotoZoom, 10));
        }
      });
    },

    toast(msg, icon = 'ℹ️', durationMs = 2600) {
      if (typeof this.onToast === 'function') {
        this.onToast(msg, icon, durationMs);
      } else if (window.pbToast) {
        window.pbToast(msg, icon === '⚠️' ? 'warn' : 'info', durationMs);
      }
    },

    open(opts = {}) {
      this.eventId = opts.eventId || this.eventId || null;
      this.eventName = opts.eventName || null;
      this.onToast = typeof opts.onToast === 'function' ? opts.onToast : this.onToast;
      this.ensureDom();
      const titleEl = document.getElementById('pbEventPhotosTitle');
      if (titleEl) {
        titleEl.textContent = this.eventName
          ? `🖼️ Galeri Foto — ${this.eventName}`
          : '🖼️ Galeri Foto Berframe';
      }
      this.filterKey = this.filterKey || 'all';
      this.updateFilterButtons();
      document.getElementById(MODAL_ID).style.display = 'flex';
      return this.load();
    },

    close() {
      const modal = document.getElementById(MODAL_ID);
      if (modal) modal.style.display = 'none';
      this.closeZoom();
      this.closeQr();
    },

    closeZoom() {
      if (this._zoomCtrl) this._zoomCtrl.reset(false);
      const zoom = document.getElementById(ZOOM_ID);
      if (zoom) zoom.style.display = 'none';
    },

    closeQr() {
      const qr = document.getElementById(QR_ID);
      if (qr) qr.style.display = 'none';
    },

    setFilter(key) {
      this.filterKey = ['unprinted', 'ordered'].includes(key) ? key : 'all';
      this.updateFilterButtons();
      this.renderGrid();
    },

    updateFilterButtons() {
      const activeKey = this.filterKey || 'all';
      document.querySelectorAll(`#${MODAL_ID} .pb-evphoto-filter`).forEach((btn) => {
        const isActive = btn.dataset.filter === activeKey;
        btn.style.background = isActive ? '#E6786B' : '';
        btn.style.color = isActive ? '#fff' : '';
        btn.style.borderColor = isActive ? '#E6786B' : '';
      });
    },

    async load() {
      this.ensureDom();
      const body = document.getElementById('pbEventPhotosBody');
      const sub = document.getElementById('pbEventPhotosSubtitle');
      if (body) {
        body.innerHTML = `<div style="text-align:center;padding:34px;color:#6E584B;font-weight:700;">⏳ Memuat foto berframe...</div>`;
      }

      const items = [];
      const seenSessionIds = new Set();

      try {
        if (window.pbOfflineStore && typeof window.pbOfflineStore.getPendingSessions === 'function') {
          const pending = await window.pbOfflineStore.getPendingSessions();
          pending.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          for (const s of pending) {
            if (!s || !s.finalImage) continue;
            if (this.eventId && s.eventId && s.eventId !== this.eventId) continue;
            if (s.id) seenSessionIds.add(s.id);
            const reqCopies = parseInt(s.requestedPrintCopies, 10) || 0;
            const printedLocal = Boolean(s.completedLocally && s.printRequested);
            items.push({
              id: s.id,
              assetId: null,
              sessionId: s.id,
              src: s.finalImage,
              createdAt: s.createdAt || Date.now(),
              templateName: s.templateName || 'Foto Booth',
              galleryUrl: s.guestPassGalleryUrl || null,
              qrDataUrl: s.guestPassQrDataUrl || null,
              isPrinted: printedLocal,
              printCopies: printedLocal ? (parseInt(s.printCopies, 10) || 1) : 0,
              requestedCopies: reqCopies,
              requestedPaperLabel: reqCopies > 0 ? formatPaperLabel(s.requestedPrintPaper || '4R') : null,
              isLocalPending: true
            });
          }
        }
      } catch (e) {}

      let serverCount = 0;
      const isAutoLocal = navigator.onLine === false
        || Boolean(window.pbOfflineStore && typeof window.pbOfflineStore.isAutoLocalMode === 'function' && window.pbOfflineStore.isAutoLocalMode());
      if (!isAutoLocal) {
        try {
          const q = this.eventId ? `?eventId=${encodeURIComponent(this.eventId)}` : '';
          const rows = await fetchJsonWithTimeout(`/api/kiosk/gallery/recent${q}`);
          for (const r of (Array.isArray(rows) ? rows : [])) {
            if (!r || !r.file_path) continue;
            if (r.session_id && seenSessionIds.has(r.session_id)) continue;
            const reqCopies = parseInt(r.requested_print_copies, 10) || 0;
            items.push({
              id: r.asset_id || r.session_id,
              assetId: r.asset_id || null,
              sessionId: r.session_id,
              src: r.file_path,
              thumbSrc: r.thumb_url || r.file_path,
              createdAt: r.created_at || Date.now(),
              templateName: r.template_name || r.event_name || 'Foto Berframe',
              galleryUrl: r.galleryUrl || null,
              qrDataUrl: null,
              isPrinted: Boolean(r.print_job_id),
              printCopies: parseInt(r.print_copies, 10) || 1,
              requestedCopies: reqCopies,
              requestedPaperLabel: reqCopies > 0 ? formatPaperLabel(r.requested_print_paper || r.template_paper_size || '4R') : null,
              isLocalPending: false
            });
            serverCount++;
          }
        } catch (e) {}
      }

      this.allItems = items;
      if (sub) {
        const localCount = items.filter((x) => x.isLocalPending).length;
        sub.textContent = localCount > 0
          ? `${serverCount} foto di server + ${localCount} menunggu kirim di perangkat ini`
          : `${items.length} foto berframe terbaru`;
      }
      this.renderGrid();
      return items;
    },

    renderGrid() {
      const body = document.getElementById('pbEventPhotosBody');
      if (!body) return;
      const filtered = (this.allItems || []).filter((p) => {
        if (this.filterKey === 'unprinted') return !p.isPrinted;
        if (this.filterKey === 'ordered') return !p.isPrinted && p.requestedCopies > 0;
        return true;
      });
      this.filteredItems = filtered;

      if (filtered.length === 0) {
        body.innerHTML = `
          <div style="text-align:center;padding:36px 16px;background:#FFF7EB;border:2px dashed #EAD8C7;border-radius:16px;">
            <div style="font-size:36px;margin-bottom:8px;">🖼️</div>
            <strong style="font-size:15px;color:#7B482E;">Belum Ada Foto Berframe</strong>
            <p style="font-size:12.5px;color:#6E584B;margin:6px 0 0;">Foto tamu yang sudah memakai bingkai frame akan otomatis muncul di sini untuk dicek &amp; scan QR ulang.</p>
          </div>
        `;
        return;
      }

      body.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(195px,1fr));gap:12px;">` + filtered.map((p, idx) => {
        const timeStr = new Date(p.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
        const statusBadge = p.isPrinted
          ? `<span style="font-size:10.5px;font-weight:800;padding:2px 7px;border-radius:999px;background:rgba(39,174,96,0.14);color:#1E8449;border:1px solid rgba(39,174,96,0.28);">🟢 Dicetak (${p.printCopies}×)</span>`
          : `<span style="font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:999px;background:#F3EFEA;color:#6E584B;border:1px solid #EAD8C7;">⚪ Belum Cetak</span>`;
        const orderNote = (!p.isPrinted && p.requestedCopies > 0)
          ? `<div style="font-size:11px;font-weight:800;color:#7A4B0E;background:#FFF4D6;border:1px solid #E5B95C;border-radius:8px;padding:4px 7px;display:flex;justify-content:space-between;"><span>📝 Pesanan</span><span>${escHtml(p.requestedPaperLabel)} · ${p.requestedCopies}×</span></div>`
          : '';
        const cardStyle = (!p.isPrinted && p.requestedCopies > 0)
          ? 'border:2px solid #D4A754;background:#FFFDF7;'
          : 'border:1.5px solid #EAD8C7;background:#fff;';
        const hasQr = Boolean(p.qrDataUrl || p.galleryUrl || (!p.isLocalPending && navigator.onLine !== false));

        return `
          <div style="${cardStyle}border-radius:16px;padding:10px;display:flex;flex-direction:column;gap:7px;box-shadow:0 4px 12px rgba(123,72,46,0.06);">
            <div data-evphoto-zoom="${idx}" style="height:190px;background:#1B1614;border-radius:11px;overflow:hidden;position:relative;cursor:pointer;display:flex;align-items:center;justify-content:center;">
              <img src="${escHtml(p.thumbSrc || p.src)}" data-fullsrc="${escHtml(p.src)}" loading="lazy" decoding="async" onerror="if(this.dataset.fallbackTried!=='1'&&this.dataset.fullsrc&&this.src!==this.dataset.fullsrc){this.dataset.fallbackTried='1';this.src=this.dataset.fullsrc;}else{this.onerror=null;}" style="max-width:100%;max-height:100%;object-fit:contain;" alt="Foto Berframe">
              ${p.isLocalPending ? `<span style="position:absolute;top:6px;left:6px;background:rgba(212,167,84,0.95);color:#381E11;font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;">⚡ Lokal</span>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-size:11.5px;font-weight:800;color:#7B482E;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(p.templateName)}</span>
              ${statusBadge}
            </div>
            <div style="font-size:10.5px;color:#6E584B;">${escHtml(timeStr)}</div>
            ${orderNote}
            <div style="display:flex;gap:6px;margin-top:auto;">
              <button type="button" class="btn btn-secondary" data-evphoto-zoom="${idx}" style="flex:1;padding:6px 8px;font-size:11.5px;font-weight:800;">👁️ Perbesar</button>
              ${hasQr ? `<button type="button" class="btn btn-coral" data-evphoto-qr="${idx}" style="padding:6px 10px;font-size:11.5px;font-weight:800;">📲 QR</button>` : ''}
            </div>
          </div>
        `;
      }).join('') + `</div>`;
    },

    openZoom(index) {
      const list = this.filteredItems || [];
      const item = list[index];
      if (!item) return;
      this.zoomIdx = index;
      this.ensureDom();
      const overlay = document.getElementById(ZOOM_ID);
      const img = document.getElementById('pbEventPhotoZoomImg');
      const title = document.getElementById('pbEventPhotoZoomTitle');
      const meta = document.getElementById('pbEventPhotoZoomMeta');
      const qrBtn = document.getElementById('pbEventPhotoZoomQrBtn');
      if (img) img.src = item.src;
      if (this._zoomCtrl) this._zoomCtrl.reset(false);
      if (title) title.textContent = `🖼️ ${item.templateName || 'Foto Berframe'} (${index + 1}/${list.length})`;
      if (meta) {
        const timeStr = new Date(item.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
        const statusText = item.isPrinted
          ? `Dicetak ${item.printCopies}×`
          : (item.requestedCopies > 0 ? `Pesanan Cetak: ${item.requestedPaperLabel} (${item.requestedCopies}×)` : 'Belum Dicetak');
        meta.textContent = `${timeStr} · ${statusText}${item.isLocalPending ? ' · Belum dikirim ke server' : ''}`;
      }
      if (qrBtn) {
        const canShowQr = Boolean(item.qrDataUrl || item.galleryUrl || (!item.isLocalPending && navigator.onLine !== false));
        qrBtn.style.display = canShowQr ? 'inline-flex' : 'none';
      }
      if (overlay) overlay.style.display = 'flex';
    },

    stepZoom(delta) {
      const list = this.filteredItems || [];
      if (list.length === 0) return;
      this.openZoom((this.zoomIdx + delta + list.length) % list.length);
    },

    async openQr(index) {
      const item = (this.filteredItems || [])[index];
      if (!item) return;
      this.ensureDom();

      const modal = document.getElementById(QR_ID);
      const zoomImg = document.getElementById('pbEventQrImg');
      const zoomStatus = document.getElementById('pbEventQrStatus');
      const zoomLink = document.getElementById('pbEventQrLink');
      if (!modal || !zoomImg) return;

      const setLink = (url) => {
        if (!zoomLink) return;
        if (url) {
          zoomLink.href = url;
          zoomLink.style.display = '';
        } else {
          zoomLink.style.display = 'none';
        }
      };

      if (item.qrDataUrl) {
        if (zoomStatus) zoomStatus.style.display = 'none';
        zoomImg.style.display = 'block';
        zoomImg.src = item.qrDataUrl;
        setLink(item.galleryUrl);
        modal.style.display = 'flex';
        return;
      }

      if (item.isLocalPending || navigator.onLine === false) {
        this.toast('⏳ QR belum tersedia karena difoto saat offline tanpa stok QR — akan dibuat saat WiFi tersambung.', 'ℹ️', 3000);
        return;
      }

      zoomImg.style.display = 'none';
      if (zoomStatus) {
        zoomStatus.textContent = '⏳ Menyiapkan QR Code...';
        zoomStatus.style.display = 'block';
      }
      setLink(item.galleryUrl);
      modal.style.display = 'flex';

      try {
        const qs = new URLSearchParams();
        if (item.assetId) qs.set('assetId', item.assetId);
        if (item.sessionId) qs.set('sessionId', item.sessionId);
        const data = await fetchJsonWithTimeout(`/api/kiosk/gallery/qr?${qs.toString()}`);
        if (!data || !data.qrDataUrl) throw new Error('QR kosong');

        item.qrDataUrl = data.qrDataUrl;
        if (data.galleryUrl) item.galleryUrl = data.galleryUrl;
        zoomImg.src = data.qrDataUrl;
        zoomImg.style.display = 'block';
        if (zoomStatus) zoomStatus.style.display = 'none';
        setLink(data.galleryUrl);
      } catch (err) {
        modal.style.display = 'none';
        this.toast('⚠️ Gagal mengambil QR Code. Periksa koneksi server.', '⚠️', 2600);
      }
    }
  };

  window.MafazaEventGalleryViewer = viewer;

  // =========================================================================
  // Shared Device Event Lock Modal & Storage Controller (/kiosk & /mingle)
  // Memungkinkan tablet/laptop (termasuk APK Android) dikunci ke Event tertentu
  // menggunakan Kode Rahasia Event atau Kode Master tanpa memengaruhi venue lain.
  // =========================================================================
  if (!window.MafazaDeviceEventLock) {
    const LOCK_MODAL_ID = 'pbDeviceEventLockModal';
    const KEY_LOCKED_ID = 'pb_device_locked_event_id';
    const KEY_LOCKED_NAME = 'pb_device_locked_event_name';

    const deviceLock = {
      _onApplied: null,
      _masterEvents: [],

      getLockedEventId() {
        try { return String(localStorage.getItem(KEY_LOCKED_ID) || '').trim(); } catch (e) { return ''; }
      },

      getLockedEventName() {
        try { return String(localStorage.getItem(KEY_LOCKED_NAME) || '').trim(); } catch (e) { return ''; }
      },

      isLocked() {
        return Boolean(this.getLockedEventId());
      },

      setLockedEvent(eventId, eventName = '') {
        try {
          if (eventId) {
            localStorage.setItem(KEY_LOCKED_ID, String(eventId).trim());
            localStorage.setItem('pb_active_event_id', String(eventId).trim());
            if (eventName) localStorage.setItem(KEY_LOCKED_NAME, String(eventName).trim());
          }
        } catch (e) {}
      },

      clearLockedEvent() {
        try {
          localStorage.removeItem(KEY_LOCKED_ID);
          localStorage.removeItem(KEY_LOCKED_NAME);
        } catch (e) {}
      },

      cleanUrlEventParam() {
        try {
          const url = new URL(window.location.href);
          if (url.searchParams.has('eventId') || url.searchParams.has('lockEvent')) {
            url.searchParams.delete('eventId');
            url.searchParams.delete('lockEvent');
            window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
          }
        } catch (e) {}
      },

      ensureDom() {
        if (document.getElementById(LOCK_MODAL_ID)) return;
        const wrap = document.createElement('div');
        wrap.innerHTML = `
          <div id="${LOCK_MODAL_ID}" style="display:none;position:fixed;inset:0;z-index:10075;background:rgba(24,14,9,0.82);backdrop-filter:blur(6px);align-items:center;justify-content:center;padding:16px;">
            <div style="background:#FFFDF9;border:2.5px solid #EAD8C7;border-radius:24px;width:min(94vw,470px);max-height:92dvh;overflow-y:auto;padding:22px 24px;box-shadow:0 24px 60px rgba(0,0,0,0.45);color:#381E11;font-family:inherit;" data-modal-card="1">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:14px;">
                <div>
                  <h3 style="margin:0;font-size:18px;font-weight:800;color:#7B482E;">🎪 Kunci Event Perangkat Ini</h3>
                  <div style="font-size:12px;color:#6E584B;font-weight:600;margin-top:2px;">Aman untuk 2+ event bersamaan (Kiosk, Mingle &amp; APK)</div>
                </div>
                <button type="button" id="pbDevLockCloseBtn" style="width:34px;height:34px;border-radius:50%;border:none;background:rgba(123,72,46,0.12);color:#7B482E;font-size:16px;font-weight:800;cursor:pointer;">✕</button>
              </div>

              <div id="pbDevLockStatusBox" style="padding:12px 14px;border-radius:14px;background:#FFF7EB;border:1.5px solid #EAD8C7;font-size:12.5px;line-height:1.45;margin-bottom:16px;"></div>

              <form id="pbDevLockForm" style="display:flex;flex-direction:column;gap:10px;">
                <label style="font-size:12.5px;font-weight:800;color:#7B482E;">🔑 Masukkan Kode Rahasia Event (atau Kode Master)</label>
                <div style="display:flex;gap:8px;align-items:center;">
                  <input type="password" id="pbDevLockCodeInput" autocomplete="off" placeholder="Contoh: 354313" style="flex:1;padding:11px 14px;border-radius:12px;border:2px solid #EAD8C7;background:#fff;font-size:16px;font-weight:800;letter-spacing:2px;color:#381E11;outline:none;">
                  <button type="button" id="pbDevLockToggleVisBtn" title="Tampilkan / Sembunyikan Kode" style="padding:10px 12px;border-radius:12px;border:2px solid #EAD8C7;background:#FFF7EB;cursor:pointer;font-size:14px;">👁️</button>
                </div>
                <div id="pbDevLockErrMsg" style="display:none;padding:9px 12px;border-radius:10px;background:#FFF0EC;border:1px solid #F2C7C0;color:#B3402F;font-size:12px;font-weight:700;"></div>
                <button type="submit" id="pbDevLockSubmitBtn" class="btn btn-coral" style="padding:11px 16px;font-size:13.5px;font-weight:800;border-radius:999px;cursor:pointer;">🔒 Verifikasi &amp; Kunci ke Event</button>
              </form>

              <div id="pbDevLockMasterBox" style="display:none;margin-top:16px;padding-top:14px;border-top:1.5px dashed #EAD8C7;">
                <div style="font-size:12.5px;font-weight:800;color:#1F5B56;margin-bottom:8px;">👑 Kode Master Terverifikasi — Pilih Event untuk Perangkat Ini:</div>
                <select id="pbDevLockMasterSelect" style="width:100%;padding:10px 12px;border-radius:12px;border:2px solid #5F8F8A;background:#fff;font-size:13.5px;font-weight:700;color:#381E11;margin-bottom:10px;"></select>
                <button type="button" id="pbDevLockMasterApplyBtn" class="btn btn-teal" style="width:100%;padding:11px;font-size:13px;font-weight:800;border-radius:999px;cursor:pointer;">✅ Kunci Perangkat ke Event Terpilih</button>
              </div>

              <div id="pbDevLockUnlockWrap" style="display:none;margin-top:14px;padding-top:12px;border-top:1.5px solid #EAD8C7;text-align:center;">
                <button type="button" id="pbDevLockUnlockBtn" class="btn btn-secondary" style="width:100%;padding:10px 14px;font-size:12.5px;font-weight:800;border-radius:999px;cursor:pointer;color:#7B482E;">🔓 Lepas Kunci (Ikuti Event Utama Global)</button>
              </div>
            </div>
          </div>
        `;
        while (wrap.firstElementChild) {
          document.body.appendChild(wrap.firstElementChild);
        }

        const modal = document.getElementById(LOCK_MODAL_ID);
        modal.addEventListener('click', (ev) => {
          if (ev.target === modal) this.close();
        });
        document.getElementById('pbDevLockCloseBtn').onclick = () => this.close();

        const visBtn = document.getElementById('pbDevLockToggleVisBtn');
        const codeInput = document.getElementById('pbDevLockCodeInput');
        visBtn.onclick = () => {
          const isPwd = codeInput.type === 'password';
          codeInput.type = isPwd ? 'text' : 'password';
          visBtn.textContent = isPwd ? '🙈' : '👁️';
          codeInput.focus();
        };

        document.getElementById('pbDevLockForm').onsubmit = async (ev) => {
          ev.preventDefault();
          await this._submitCode();
        };

        document.getElementById('pbDevLockMasterApplyBtn').onclick = async () => {
          const sel = document.getElementById('pbDevLockMasterSelect');
          const pickedId = sel ? sel.value : '';
          const pickedEv = (this._masterEvents || []).find(e => e.id === pickedId);
          if (!pickedEv) return;
          this.setLockedEvent(pickedEv.id, pickedEv.name);
          this.cleanUrlEventParam();
          this.close();
          if (typeof this._onApplied === 'function') {
            await this._onApplied({ locked: true, event: pickedEv });
          }
        };

        document.getElementById('pbDevLockUnlockBtn').onclick = async () => {
          this.clearLockedEvent();
          this.cleanUrlEventParam();
          this.close();
          if (typeof this._onApplied === 'function') {
            await this._onApplied({ locked: false, event: null });
          }
        };
      },

      async _submitCode() {
        const input = document.getElementById('pbDevLockCodeInput');
        const errBox = document.getElementById('pbDevLockErrMsg');
        const submitBtn = document.getElementById('pbDevLockSubmitBtn');
        const masterBox = document.getElementById('pbDevLockMasterBox');
        const code = String(input?.value || '').trim();
        if (!code) {
          if (errBox) {
            errBox.textContent = 'Masukkan kode rahasia event terlebih dahulu.';
            errBox.style.display = 'block';
          }
          if (input) input.focus();
          return;
        }
        if (errBox) errBox.style.display = 'none';
        if (masterBox) masterBox.style.display = 'none';
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = '⏳ Memeriksa kode...';
        }
        try {
          const res = await fetch('/api/kiosk/resolve-event-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || 'Kode rahasia tidak cocok dengan event mana pun.');
          }

          if (data.mode === 'event' && data.event && data.event.id) {
            this.setLockedEvent(data.event.id, data.event.name || '');
            this.cleanUrlEventParam();
            this.close();
            if (typeof this._onApplied === 'function') {
              await this._onApplied({ locked: true, event: data.event });
            }
            return;
          }

          if (data.mode === 'master' && Array.isArray(data.events)) {
            this._masterEvents = data.events;
            const sel = document.getElementById('pbDevLockMasterSelect');
            if (sel) {
              sel.innerHTML = data.events.map(ev =>
                `<option value="${escHtml(ev.id)}">${escHtml(ev.name)}${ev.date ? ` (${escHtml(ev.date)})` : ''}</option>`
              ).join('');
              const curLocked = this.getLockedEventId();
              if (curLocked && data.events.some(e => e.id === curLocked)) {
                sel.value = curLocked;
              }
            }
            if (masterBox) masterBox.style.display = 'block';
            return;
          }

          throw new Error('Respons server tidak dikenali.');
        } catch (err) {
          if (errBox) {
            errBox.textContent = `⚠️ ${err.message || 'Gagal memeriksa kode'}`;
            errBox.style.display = 'block';
          }
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = '🔒 Verifikasi & Kunci ke Event';
          }
        }
      },

      open({ currentEventId = '', currentEventName = '', onApplied = null } = {}) {
        this.ensureDom();
        this._onApplied = onApplied;
        this._masterEvents = [];

        const lockedId = this.getLockedEventId();
        const lockedName = this.getLockedEventName() || (lockedId && lockedId === currentEventId ? currentEventName : '');
        const statusBox = document.getElementById('pbDevLockStatusBox');
        const unlockWrap = document.getElementById('pbDevLockUnlockWrap');
        const errBox = document.getElementById('pbDevLockErrMsg');
        const masterBox = document.getElementById('pbDevLockMasterBox');
        const input = document.getElementById('pbDevLockCodeInput');

        if (statusBox) {
          if (lockedId) {
            statusBox.style.background = '#EDF7F5';
            statusBox.style.borderColor = '#5F8F8A';
            statusBox.innerHTML = `
              <div style="font-weight:800;color:#1F5B56;margin-bottom:4px;">🔒 Perangkat Terkunci ke Event: ${escHtml(lockedName || lockedId)}</div>
              <div style="color:#456863;">Foto, template, galeri, dan cetak dari perangkat ini 100% masuk ke event tersebut — tetap terkunci meski reload atau pindah Kiosk ↔ Mingle di APK.</div>
            `;
          } else {
            statusBox.style.background = '#FFF7EB';
            statusBox.style.borderColor = '#EAD8C7';
            statusBox.innerHTML = `
              <div style="font-weight:800;color:#7B482E;margin-bottom:4px;">🌐 Mengikuti Event Utama Global${currentEventName ? `: ${escHtml(currentEventName)}` : ''}</div>
              <div style="color:#6E584B;">Mode default normal. Masukkan <strong>Kode Rahasia Event</strong> di bawah untuk mengunci perangkat ini ke event khusus (contoh: Event 2 di hari yang sama).</div>
            `;
          }
        }

        if (unlockWrap) unlockWrap.style.display = lockedId ? 'block' : 'none';
        if (errBox) errBox.style.display = 'none';
        if (masterBox) masterBox.style.display = 'none';
        if (input) {
          input.value = '';
          input.type = 'password';
        }
        const visBtn = document.getElementById('pbDevLockToggleVisBtn');
        if (visBtn) visBtn.textContent = '👁️';

        document.getElementById(LOCK_MODAL_ID).style.display = 'flex';
        setTimeout(() => { if (input) input.focus(); }, 60);
      },

      close() {
        const modal = document.getElementById(LOCK_MODAL_ID);
        if (modal) modal.style.display = 'none';
      },

      syncButtonStyle(btn, eventName = '') {
        if (!btn) return;
        const locked = this.isLocked();
        if (locked) {
          btn.textContent = '🔒 Event';
          btn.title = `Terkunci ke Event: ${eventName || this.getLockedEventName() || this.getLockedEventId()} (Ketuk untuk ubah / lepas)`;
          btn.style.borderColor = '#1F5B56';
          btn.style.background = '#EDF7F5';
          btn.style.color = '#1F5B56';
        } else {
          btn.textContent = '🎪 Event';
          btn.title = 'Pilih / Kunci Event khusus perangkat ini';
          btn.style.borderColor = '#D4A754';
          btn.style.background = 'var(--cream-card, #FFFDF9)';
          btn.style.color = '#7B482E';
        }
      }
    };

    window.MafazaDeviceEventLock = deviceLock;
  }
})();
