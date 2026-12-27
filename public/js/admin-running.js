/**
 * MAFAZA ADMIN RUNNING EVENT MODULE
 * ---------------------------------------------------------------------------
 * Mengelola konfigurasi Event Lari per-event (harga, QRIS, multi-maps PNG,
 * QR Banner permanen /run, download Print Agent Operator 1/2) serta Papan
 * Order & Pickup Operator Booth di tab Antrean Cetak.
 */
(function (global) {
  'use strict';

  const ADMIN_STATION_KEY = 'pb_admin_printer_station';
  const ADMIN_ACCEPT_KIOSK_KEY = 'pb_admin_station_accept_kiosk';
  const LOCAL_AGENT_URL = 'http://127.0.0.1:19899';

  function formatStationLabel(stationId) {
    if (stationId === 'operator_1') return 'Operator 1';
    if (stationId === 'operator_2') return 'Operator 2';
    return stationId ? stationId.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '';
  }

  function formatRp(n) {
    return 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  const AdminRunning = {
    currentEventId: null,
    draftRouteMaps: [],
    boardStatusFilter: '',
    boardSearchDebounce: null,
    boardPollTimer: null,

    getSelectedAdminStation() {
      try { return String(localStorage.getItem(ADMIN_STATION_KEY) || '').trim(); } catch (e) { return ''; }
    },

    getAcceptKiosk() {
      try { return localStorage.getItem(ADMIN_ACCEPT_KIOSK_KEY) === '1'; } catch (e) { return false; }
    },

    updateStationControlsUi() {
      const station = this.getSelectedAdminStation();
      const acceptKiosk = this.getAcceptKiosk();
      const sel = document.getElementById('pqStationFilter');
      if (sel && sel.value !== station) sel.value = station;
      const wrap = document.getElementById('pqStationAcceptKioskWrap');
      const chk = document.getElementById('pqStationAcceptKiosk');
      if (wrap) wrap.style.display = station ? 'inline-flex' : 'none';
      if (chk) chk.checked = Boolean(station && acceptKiosk);
    },

    setLocalAgentBadge(text, tone = 'muted') {
      const el = document.getElementById('pqLocalAgentStationBadge');
      if (!el) return;
      if (!text) { el.style.display = 'none'; return; }
      el.style.display = 'inline-flex';
      el.textContent = text;
      if (tone === 'ok') {
        el.style.background = '#DCFCE7';
        el.style.color = '#166534';
        el.style.borderColor = '#86EFAC';
      } else if (tone === 'warn') {
        el.style.background = '#FEF3C7';
        el.style.color = '#92400E';
        el.style.borderColor = '#FCD34D';
      } else {
        el.style.background = '#F1F5F9';
        el.style.color = '#475569';
        el.style.borderColor = '#CBD5E1';
      }
    },

    async syncLocalAgentStation(stationId, acceptKiosk, showToastResult = true) {
      const clean = String(stationId || '').trim();
      const stationLabel = formatStationLabel(clean);
      const acceptUnassigned = Boolean(clean && acceptKiosk);
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1800);
        const res = await fetch(`${LOCAL_AGENT_URL}/station`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ station: clean, stationLabel, acceptUnassigned }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          const desc = data.station
            ? `${data.stationLabel || formatStationLabel(data.station)}${data.acceptUnassigned ? ' + Kiosk Tenan' : ''}`
            : 'Mode Normal (Kiosk & Reguler)';
          this.setLocalAgentBadge(`🟢 Print Agent Laptop Ini: ${desc}`, 'ok');
          if (showToastResult && window.pbToast) {
            window.pbToast(`🟢 Print Agent laptop ini otomatis disetel ke: ${desc}`, 'ok', 3000);
          }
          return true;
        }
        if (res.status === 404) {
          this.setLocalAgentBadge('⚠️ Print Agent laptop ini versi lama — klik 2x Restart-Layanan.bat agar auto-update', 'warn');
          if (showToastResult && window.pbToast) {
            window.pbToast('⚠️ Print Agent di laptop ini masih versi lama. Jalankan Restart-Layanan.bat 1x agar otomatis ter-update!', 'warn', 4200);
          }
          return false;
        }
      } catch (e) {
        // Print Agent lokal tidak berjalan di perangkat ini (mis. buka Admin dari HP / laptop tanpa printer)
        this.setLocalAgentBadge(clean ? `👁️ Filter layar: ${stationLabel} (Print Agent lokal tidak terdeteksi di browser ini)` : '', 'muted');
        if (showToastResult && window.pbToast) {
          window.pbToast(clean ? `🖨️ Layar dikunci memantau jalur ${stationLabel}` : '🖨️ Menampilkan semua jalur printer (Mode Normal)', 'ok', 2200);
        }
      }
      return false;
    },

    async probeLocalAgentStation() {
      this.updateStationControlsUi();
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1500);
        const res = await fetch(`${LOCAL_AGENT_URL}/status`, { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) return;
        const st = await res.json();
        if (!st || !st.ok) return;
        if (st.supportsStationSwitch) {
          const agentStation = String(st.station || '').trim();
          const agentAccept = Boolean(st.acceptUnassigned);
          const desc = agentStation
            ? `${st.stationLabel || formatStationLabel(agentStation)}${agentAccept ? ' + Kiosk Tenan' : ''}`
            : 'Mode Normal (Kiosk & Reguler)';
          this.setLocalAgentBadge(`🟢 Print Agent Laptop Ini: ${desc}`, 'ok');
          // Sinkronkan pilihan dropdown jika browser belum punya preferensi tersimpan
          if (!this.getSelectedAdminStation() && agentStation) {
            try {
              localStorage.setItem(ADMIN_STATION_KEY, agentStation);
              if (agentAccept) localStorage.setItem(ADMIN_ACCEPT_KIOSK_KEY, '1');
            } catch (e) {}
            this.updateStationControlsUi();
          }
        } else {
          this.setLocalAgentBadge('ℹ️ Print Agent terdeteksi (klik 2x Restart-Layanan.bat untuk aktifkan ganti Operator 1/2 otomatis)', 'warn');
        }
      } catch (e) {}
    },

    async setAdminStation(stationId) {
      const clean = String(stationId || '').trim();
      try {
        if (clean) localStorage.setItem(ADMIN_STATION_KEY, clean);
        else {
          localStorage.removeItem(ADMIN_STATION_KEY);
          localStorage.removeItem(ADMIN_ACCEPT_KIOSK_KEY);
        }
      } catch (e) {}
      this.updateStationControlsUi();
      await this.syncLocalAgentStation(clean, this.getAcceptKiosk(), true);
      if (typeof window.loadPrintJobs === 'function') window.loadPrintJobs(false);
      this.loadRunningOrdersBoard(true);
    },

    async setAcceptKiosk(checked) {
      const isChecked = Boolean(checked);
      try {
        if (isChecked) localStorage.setItem(ADMIN_ACCEPT_KIOSK_KEY, '1');
        else localStorage.removeItem(ADMIN_ACCEPT_KIOSK_KEY);
      } catch (e) {}
      this.updateStationControlsUi();
      await this.syncLocalAgentStation(this.getSelectedAdminStation(), isChecked, true);
      if (typeof window.loadPrintJobs === 'function') window.loadPrintJobs(false);
    },

    // =========================================================================
    // 1. POPULATE & COLLECT CONFIG DI TAB EVENTS
    // =========================================================================
    populateEventRunningForm(ev) {
      this.currentEventId = ev ? ev.id : null;
      const cfg = (ev && ev.config && ev.config.runningMode) || {};

      const chkEnabled = document.getElementById('cfgRunEnabled');
      if (!chkEnabled) return;
      chkEnabled.checked = Boolean(cfg.enabled);

      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
      const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };

      setVal('cfgRunPrice4R', cfg.price4R ?? 20000);
      setVal('cfgRunPrice5R', cfg.price5R ?? 25000);
      setVal('cfgRunPriceMagnet', cfg.priceMagnet ?? 5000);
      setChk('cfgRunSoftcopyEnabled', cfg.softcopyEnabled !== false);
      setVal('cfgRunPriceSoftcopy', cfg.priceSoftcopy ?? 15000);
      setVal('cfgRunCrewCode', cfg.crewConfirmCode || '2026');
      setVal('cfgRunDefaultShots', cfg.defaultShotsCount || 3);
      setVal('cfgRunBoothNote', cfg.pickupBoothNote || 'Booth Mafaza Photobooth (Area Finish)');
      setVal('cfgRunQrisUrl', cfg.qrisImageUrl || '');
      setVal('cfgRunQrisName', cfg.qrisAccountName || '');
      setVal('cfgRunQrisPayload', cfg.qrisPayload || '');
      setChk('cfgRunDisableZip', cfg.disableGalleryZip !== false);
      setChk('cfgRunDisableAutoAr', cfg.disableGalleryAutoArPrewarm !== false);

      this.draftRouteMaps = Array.isArray(cfg.routeMaps)
        ? cfg.routeMaps.map(m => ({ ...m }))
        : [];
      this.renderQrisPreview();
      this.renderRouteMapsList();
      this.onRunningToggleChange();
      this.refreshRunningLinksUi();

      // Jika event sudah punya gambar QRIS namun belum pernah diekstrak payload dinamisnya, auto-deteksi di latar belakang
      if (cfg.qrisImageUrl && !cfg.qrisPayload) {
        this.detectQrisFromCurrentImage(false);
      }
    },

    onRunningToggleChange() {
      const enabled = Boolean(document.getElementById('cfgRunEnabled')?.checked);
      const body = document.getElementById('cfgRunSettingsBody');
      if (body) body.style.display = enabled ? 'block' : 'none';
    },

    collectRunningConfigPayload() {
      const chkEnabled = document.getElementById('cfgRunEnabled');
      if (!chkEnabled) return undefined;
      return {
        enabled: chkEnabled.checked,
        price4R: parseInt(document.getElementById('cfgRunPrice4R')?.value, 10) || 20000,
        price5R: parseInt(document.getElementById('cfgRunPrice5R')?.value, 10) || 25000,
        priceMagnet: parseInt(document.getElementById('cfgRunPriceMagnet')?.value, 10) || 5000,
        softcopyEnabled: Boolean(document.getElementById('cfgRunSoftcopyEnabled')?.checked),
        priceSoftcopy: parseInt(document.getElementById('cfgRunPriceSoftcopy')?.value, 10) || 15000,
        crewConfirmCode: (document.getElementById('cfgRunCrewCode')?.value || '2026').trim() || '2026',
        defaultShotsCount: parseInt(document.getElementById('cfgRunDefaultShots')?.value, 10) || 3,
        pickupBoothNote: (document.getElementById('cfgRunBoothNote')?.value || '').trim() || 'Booth Mafaza Photobooth',
        qrisImageUrl: (document.getElementById('cfgRunQrisUrl')?.value || '').trim(),
        qrisAccountName: (document.getElementById('cfgRunQrisName')?.value || '').trim(),
        qrisPayload: (document.getElementById('cfgRunQrisPayload')?.value || '').trim(),
        disableGalleryZip: Boolean(document.getElementById('cfgRunDisableZip')?.checked),
        disableGalleryAutoArPrewarm: Boolean(document.getElementById('cfgRunDisableAutoAr')?.checked),
        routeMaps: this.draftRouteMaps,
        stations: [
          { id: 'operator_1', label: 'Operator 1' },
          { id: 'operator_2', label: 'Operator 2' }
        ]
      };
    },

    renderQrisPreview(customMsg = null, isError = false) {
      const url = (document.getElementById('cfgRunQrisUrl')?.value || '').trim();
      const payload = (document.getElementById('cfgRunQrisPayload')?.value || '').trim();
      const box = document.getElementById('cfgRunQrisPreviewWrap');
      const img = document.getElementById('cfgRunQrisPreviewImg');
      const stEl = document.getElementById('cfgRunQrisDynamicStatus');
      if (!box || !img) return;
      if (url || payload) {
        if (url) {
          img.src = url;
          img.style.display = 'block';
        } else {
          img.style.display = 'none';
        }
        box.style.display = 'flex';
        if (stEl) {
          if (customMsg) {
            stEl.style.color = isError ? '#B91C1C' : '#15803D';
            stEl.textContent = customMsg;
          } else if (payload) {
            stEl.style.color = '#15803D';
            stEl.textContent = '⚡ QRIS Dinamis Aktif — Nominal bayar otomatis muncul saat pelari scan!';
          } else {
            stEl.style.color = '#B45309';
            stEl.textContent = '⚠️ Mode QRIS Statis — Klik "🔍 Deteksi QR" agar nominal bayar terisi otomatis saat pelari scan.';
          }
        }
      } else {
        box.style.display = 'none';
      }
    },

    async decodeQrisFromImageObject(imgEl) {
      // 1. Coba native BarcodeDetector terlebih dahulu (paling cepat & akurat di Chrome/Edge/macOS/Android)
      if (typeof window.BarcodeDetector === 'function') {
        try {
          const det = new window.BarcodeDetector({ formats: ['qr_code'] });
          const hits = await det.detect(imgEl);
          if (hits && hits.length > 0 && hits[0].rawValue) {
            return String(hits[0].rawValue).trim();
          }
        } catch (e) {}
      }

      // 2. Fallback universal: jsQR dengan multi-skala + center crop (sangat ampuh untuk poster GoPay/DANA/BCA QRIS)
      let jsQrFn = this._cachedJsQrFn || null;
      if (!jsQrFn) {
        try {
          const mod = await import('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm');
          jsQrFn = (mod && (mod.default || mod.jsQR)) || null;
          this._cachedJsQrFn = jsQrFn;
        } catch (e) {}
      }
      if (!jsQrFn) return '';

      const natW = imgEl.naturalWidth || imgEl.width || 0;
      const natH = imgEl.naturalHeight || imgEl.height || 0;
      if (!natW || !natH) return '';

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const scanRegion = (sx, sy, sw, sh, maxDim) => {
        const scale = Math.min(1, maxDim / Math.max(sw, sh));
        const dw = Math.max(120, Math.round(sw * scale));
        const dh = Math.max(120, Math.round(sh * scale));
        canvas.width = dw;
        canvas.height = dh;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, dw, dh);
        ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, dw, dh);
        const imgData = ctx.getImageData(0, 0, dw, dh);
        const dec = jsQrFn(imgData.data, dw, dh, { inversionAttempts: 'attemptBoth' });
        return dec && dec.data ? String(dec.data).trim() : '';
      };

      // Pass A: Full image (1000px)
      let found = scanRegion(0, 0, natW, natH, 1000);
      if (found) return found;

      // Pass B: Center box (poster GoPay/DANA/ShopeePay meletakkan matriks QR di tengah agak ke bawah)
      found = scanRegion(natW * 0.08, natH * 0.18, natW * 0.84, natH * 0.68, 900);
      if (found) return found;

      // Pass C: Tighter center box (resolusi lebih tinggi)
      found = scanRegion(natW * 0.14, natH * 0.28, natW * 0.72, natH * 0.52, 1000);
      if (found) return found;

      return '';
    },

    async applyAndValidateQrisPayload(rawPayload, notifySuccess = true) {
      const trimmed = String(rawPayload || '').trim();
      const inp = document.getElementById('cfgRunQrisPayload');
      if (!trimmed) {
        if (inp) inp.value = '';
        this.renderQrisPreview();
        return { valid: false };
      }
      try {
        const res = await fetch('/api/running/qris/inspect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payload: trimmed })
        });
        const info = await res.json();
        if (!res.ok || !info.valid) {
          this.renderQrisPreview(`⚠️ QR terbaca tapi bukan QRIS valid: ${info.error || 'Format tidak dikenali'}`, true);
          return { valid: false, error: info.error };
        }
        if (inp) inp.value = info.normalized || trimmed;
        const nameInp = document.getElementById('cfgRunQrisName');
        if (nameInp && !nameInp.value.trim() && info.merchantName) {
          nameInp.value = info.merchantName;
        }
        const mLabel = info.merchantName ? ` (${info.merchantName})` : '';
        this.renderQrisPreview(`⚡ QRIS Dinamis Aktif${mLabel} — Nominal otomatis muncul saat scan! Jangan lupa klik Simpan.`);
        if (notifySuccess && window.pbToast) {
          window.pbToast(`⚡ QRIS Dinamis terdeteksi${mLabel}! Nominal bayar akan otomatis terisi. Klik Simpan Konfigurasi Event!`, 'ok', 4200);
        }
        return { valid: true, info };
      } catch (e) {
        return { valid: false, error: e.message };
      }
    },

    onManualQrisPayloadInput() {
      clearTimeout(this._qrisManualDebounce);
      this._qrisManualDebounce = setTimeout(() => {
        const val = (document.getElementById('cfgRunQrisPayload')?.value || '').trim();
        if (val) this.applyAndValidateQrisPayload(val, false);
        else this.renderQrisPreview();
      }, 450);
    },

    async detectQrisFromCurrentImage(interactive = true) {
      const url = (document.getElementById('cfgRunQrisUrl')?.value || '').trim();
      if (!url) {
        if (interactive) alert('Unggah gambar QRIS terlebih dahulu.');
        return false;
      }
      this.renderQrisPreview('🔍 Membaca kode QRIS dari gambar...');
      try {
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.crossOrigin = 'anonymous';
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error('Gagal memuat gambar QRIS untuk dibaca.'));
          im.src = url + (url.includes('?') ? '&' : '?') + '_qrs=' + Date.now();
        });
        const raw = await this.decodeQrisFromImageObject(img);
        if (!raw) {
          this.renderQrisPreview('⚠️ QR belum terbaca otomatis — pastikan gambar QRIS jelas / crop bagian QR-nya lalu coba lagi.', true);
          if (interactive && window.pbToast) {
            window.pbToast('⚠️ Kode QRIS belum terbaca dari gambar. Coba upload gambar QR yang lebih tajam/dekat.', 'warn', 4000);
          }
          return false;
        }
        const checked = await this.applyAndValidateQrisPayload(raw, interactive);
        return Boolean(checked && checked.valid);
      } catch (e) {
        if (interactive) this.renderQrisPreview(`⚠️ ${e.message}`, true);
        return false;
      }
    },

    async uploadQrisFile(inputEl) {
      const file = inputEl && inputEl.files && inputEl.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('qrisFile', file);
      try {
        // Baca payload QRIS langsung dari file lokal paralel dengan upload ke server
        const localDecodePromise = new Promise((resolve) => {
          const objUrl = URL.createObjectURL(file);
          const im = new Image();
          im.onload = async () => {
            try {
              const raw = await this.decodeQrisFromImageObject(im);
              resolve(raw || '');
            } catch (err) {
              resolve('');
            } finally {
              URL.revokeObjectURL(objUrl);
            }
          };
          im.onerror = () => { URL.revokeObjectURL(objUrl); resolve(''); };
          im.src = objUrl;
        });

        const [res, decodedRaw] = await Promise.all([
          fetch('/api/running/upload-qris', { method: 'POST', body: fd }),
          localDecodePromise
        ]);
        const data = await res.json();
        if (!res.ok || !data.url) throw new Error(data.error || 'Gagal upload QRIS.');
        document.getElementById('cfgRunQrisUrl').value = data.url;
        this.renderQrisPreview();

        if (decodedRaw) {
          await this.applyAndValidateQrisPayload(decodedRaw, true);
        } else {
          if (window.pbToast) window.pbToast('✅ Gambar QRIS diunggah (mode statis). Klik "🔍 Deteksi QR" atau crop lebih dekat agar nominal otomatis.', 'ok', 4000);
        }
      } catch (e) {
        alert(e.message);
      } finally {
        inputEl.value = '';
      }
    },

    async uploadRouteMapFile(inputEl) {
      const file = inputEl && inputEl.files && inputEl.files[0];
      if (!file) return;
      const labelInp = document.getElementById('cfgRunNewMapLabel');
      const label = (labelInp && labelInp.value.trim()) || file.name.replace(/\.[^.]+$/, '').slice(0, 28) || 'Rute Lari';
      const fd = new FormData();
      fd.append('mapFile', file);
      try {
        const res = await fetch('/api/running/upload-map', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok || !data.url) throw new Error(data.error || 'Gagal upload gambar maps rute.');
        this.draftRouteMaps.push({
          id: 'route_' + Date.now().toString(36),
          label,
          imageUrl: data.url
        });
        if (labelInp) labelInp.value = '';
        this.renderRouteMapsList();
        if (window.pbToast) window.pbToast(`🗺️ Maps "${label}" ditambahkan! Klik Simpan Konfigurasi Event untuk menyimpan.`, 'ok', 3200);
      } catch (e) {
        alert(e.message);
      } finally {
        inputEl.value = '';
      }
    },

    removeRouteMap(idx) {
      this.draftRouteMaps.splice(idx, 1);
      this.renderRouteMapsList();
    },

    renderRouteMapsList() {
      const listEl = document.getElementById('cfgRunRouteMapsList');
      if (!listEl) return;
      if (!this.draftRouteMaps.length) {
        listEl.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:10px;text-align:center;">Belum ada gambar Maps Rute PNG. Unggah PNG transparan rute lari (mis. 5K, 10K, 21K) di atas.</div>';
        return;
      }
      listEl.innerHTML = this.draftRouteMaps.map((rm, idx) => `
        <div style="display:flex;align-items:center;gap:10px;padding:8px 10px;background:#FFF;border:1.5px solid var(--border-soft);border-radius:12px;">
          <img src="${esc(rm.imageUrl)}" alt="${esc(rm.label)}" style="width:46px;height:46px;object-fit:contain;background:#261A14;border-radius:8px;padding:4px;">
          <div style="flex:1;min-width:0;">
            <strong style="font-size:13px;color:var(--caramel-brown);display:block;">🗺️ ${esc(rm.label)}</strong>
            <span style="font-size:11px;color:var(--text-muted);word-break:break-all;">${esc(rm.imageUrl)}</span>
          </div>
          <button type="button" class="btn btn-secondary" style="padding:5px 10px;font-size:11.5px;color:#B91C1C;" onclick="window.AdminRunning.removeRouteMap(${idx})">🗑️ Hapus</button>
        </div>
      `).join('');
    },

    refreshRunningLinksUi() {
      const evId = this.currentEventId || '';
      const crewLink = document.getElementById('cfgRunCrewLink');
      if (crewLink) crewLink.href = evId ? `/crew-run/${encodeURIComponent(evId)}` : '/crew-run';
      const regLink = document.getElementById('cfgRunPreviewRegLink');
      if (regLink) regLink.href = evId ? `/run/${encodeURIComponent(evId)}` : '/run';

      // Download links Print Agent Operator 1 & Operator 2
      const origin = encodeURIComponent(window.location.origin);
      let tokenSuffix = '';
      try {
        const t = localStorage.getItem('pb_admin_token');
        if (t) tokenSuffix = `&token=${encodeURIComponent(t)}`;
      } catch (e) {}
      const evQ = evId ? `&eventId=${encodeURIComponent(evId)}` : '';
      const setHref = (id, os, st) => {
        const a = document.getElementById(id);
        if (a) a.href = `/api/print-agent/download/${os}?serverUrl=${origin}${tokenSuffix}${evQ}&station=${st}`;
      };
      setHref('btnDlAgentWinOp1', 'windows', 'operator_1');
      setHref('btnDlAgentWinOp2', 'windows', 'operator_2');
      setHref('btnDlAgentMacOp1', 'macos', 'operator_1');
      setHref('btnDlAgentMacOp2', 'macos', 'operator_2');
    },

    async pinAsBannerEvent() {
      if (!this.currentEventId) return;
      try {
        const res = await fetch('/api/running/active-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventId: this.currentEventId })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal menyetel event banner.');
        if (window.pbToast) window.pbToast(`📌 QR Banner Permanen (/run) sekarang mengarah ke "${data.eventName}"!`, 'ok', 4000);
        else alert(`✅ QR Banner Permanen (/run) sekarang mengarah ke "${data.eventName}"!`);
      } catch (e) {
        alert(e.message);
      }
    },

    async openBannerQrPreview(isPermanent = true) {
      const evId = this.currentEventId || '';
      const url = isPermanent
        ? '/api/running/banner-qr?permanent=1&size=600'
        : `/api/running/banner-qr/${encodeURIComponent(evId)}?size=600`;
      try {
        const res = await fetch(url);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal membuat QR.');
        const modal = document.getElementById('adminRunningQrBannerModal');
        if (!modal) return;
        document.getElementById('adminRunQrTitle').innerText = isPermanent
          ? '📲 QR Banner Permanen (Semua Event Lari)'
          : '📲 QR Pendaftaran Khusus Event Ini';
        document.getElementById('adminRunQrImg').src = data.qrDataUrl;
        document.getElementById('adminRunQrUrl').innerText = data.url;
        const dlBtn = document.getElementById('adminRunQrDownload');
        dlBtn.href = data.qrDataUrl;
        dlBtn.download = isPermanent ? 'QR-Banner-Permanen-Mafaza-Run.png' : `QR-Event-Lari-${evId}.png`;
        modal.style.display = 'flex';
      } catch (e) {
        alert(e.message);
      }
    },

    // =========================================================================
    // 2. PAPAN ORDER & PICKUP OPERATOR BOOTH (DI TAB PRINT QUEUE)
    // =========================================================================
    syncStationFilterInit() {
      this.updateStationControlsUi();
      this.probeLocalAgentStation();
    },

    setBoardStatusFilter(st) {
      this.boardStatusFilter = st;
      document.querySelectorAll('#adminRunBoardTabs .run-board-tab').forEach(b => {
        b.style.background = b.dataset.st === st ? '#FC4C02' : '#FFF';
        b.style.color = b.dataset.st === st ? '#FFF' : 'var(--caramel-brown)';
      });
      this.loadRunningOrdersBoard(true);
    },

    scheduleBoardReload() {
      clearTimeout(this.boardSearchDebounce);
      this.boardSearchDebounce = setTimeout(() => this.loadRunningOrdersBoard(true), 250);
    },

    resolveBoardEventId() {
      const pqEv = document.getElementById('pqTopEventFilter')?.value || '';
      if (pqEv) return pqEv;
      if (this.currentEventId) return this.currentEventId;
      if (typeof window.currentEditingEventId === 'string' && window.currentEditingEventId) {
        return window.currentEditingEventId;
      }
      return '';
    },

    async loadRunningOrdersBoard(forceShowCheck = false) {
      const board = document.getElementById('adminRunningOrdersBoard');
      if (!board) return;
      const evId = this.resolveBoardEventId();
      const station = this.getSelectedAdminStation();
      const q = (document.getElementById('adminRunBoardSearch')?.value || '').trim();

      const params = new URLSearchParams();
      if (evId) params.set('eventId', evId);
      if (station) params.set('station', station);
      if (this.boardStatusFilter) params.set('status', this.boardStatusFilter);
      if (q) params.set('q', q);

      try {
        const res = await fetch(`/api/running/orders?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) {
          board.style.display = 'none';
          return;
        }
        const data = await res.json();
        const hasOrders = (data.summary && data.summary.total > 0) || (data.orders && data.orders.length > 0);
        const isRunningEvent = Boolean(data.runningEnabled);

        if (!isRunningEvent && !hasOrders) {
          board.style.display = 'none';
          return;
        }

        board.style.display = 'block';
        this.renderRunningOrdersBoard(data);
      } catch (e) {}
    },

    renderRunningOrdersBoard(data) {
      const s = data.summary || {};
      const setT = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = String(v); };
      setT('runBoardEventName', data.eventName || 'Event Lari');
      setT('runBoardCountUnpaid', s.pendingPayment || 0);
      setT('runBoardCountPrinting', s.printing || 0);
      setT('runBoardCountReady', s.readyForPickup || 0);
      setT('runBoardCountDone', s.pickedUp || 0);
      setT('runBoardMagnetTotal', s.totalMagnet || 0);

      const listEl = document.getElementById('adminRunOrdersCards');
      if (!listEl) return;
      const orders = data.orders || [];
      this.lastBoardOrders = orders;
      if (!orders.length) {
        listEl.innerHTML = '<div style="text-align:center;padding:24px;color:var(--text-muted);font-size:13px;">Belum ada order pelari pada filter ini.</div>';
        return;
      }

      listEl.innerHTML = orders.map(o => {
        const isPaid = o.paymentStatus === 'paid';
        const isReady = o.pickupStatus === 'ready_for_pickup';
        const isPicked = o.pickupStatus === 'picked_up';
        const borderCol = !isPaid ? '#F59E0B' : (isReady ? '#16A34A' : (isPicked ? '#94A3B8' : '#FC4C02'));
        const bgCol = !isPaid ? '#FFFDF4' : (isReady ? '#F3FFF6' : '#FFF');

        const pkgParts = [];
        if (o.qty4R > 0) pkgParts.push(`4R × ${o.qty4R}`);
        if (o.qty5R > 0) pkgParts.push(`5R × ${o.qty5R}`);
        if (o.includeSoftcopy) pkgParts.push('Softcopy Saja');

        const itemsHtml = (o.items || []).map((it, idx) => {
          const isAwait5r = it.printJobState === 'awaiting_paper';
          const isDonePrint = it.printJobState === 'completed' || it.status === 'printed';
          const stateBadge = !isPaid
            ? '<span style="background:#FEF3C7;color:#92400E;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:800;">🔒 Ditahan (Belum Bayar)</span>'
            : (isAwait5r
              ? `<button type="button" class="btn btn-coral" style="padding:4px 10px;font-size:11px;" onclick="window.AdminRunning.confirm5rJob('${it.printJobId}')">📄 Konfirmasi Kertas 5R &amp; Cetak</button>`
              : (isDonePrint
                ? '<span style="background:#DCFCE7;color:#166534;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:800;">✅ Tercetak</span>'
                : `<span style="background:#E0F2FE;color:#075985;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:800;">🖨️ ${esc(it.printJobState || it.status)}</span>`));

          return `
            <div style="display:flex;align-items:center;gap:10px;padding:7px 9px;background:#FDF7F0;border:1.5px solid var(--border-soft);border-radius:10px;margin-top:6px;flex-wrap:wrap;">
              ${it.thumbUrl ? `<img src="${esc(it.thumbUrl)}" loading="lazy" style="width:48px;height:48px;border-radius:8px;object-fit:cover;background:#1C120C;cursor:pointer;" onclick="window.open('${esc(it.mediaUrl || it.thumbUrl)}','_blank')" title="Klik untuk lihat penuh">` : ''}
              <div style="flex:1;min-width:140px;">
                <div style="font-size:12.5px;font-weight:800;color:#381E11;">
                  ${idx + 1}. ${esc(it.poseLabel || 'Foto')} — <span style="color:#FC4C02;">${esc(it.paperSize)} × ${it.copies} lbr</span>
                  ${it.magnetQty > 0 ? `<span style="margin-left:6px;background:#FEF08A;color:#854D0E;border:1.5px solid #EAB308;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:900;">🧲 +${it.magnetQty} MAGNET</span>` : ''}
                </div>
                <div style="font-size:11px;color:var(--text-muted);">${it.printerStationLabel ? `🖨️ ${esc(it.printerStationLabel)}` : ''}</div>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                ${stateBadge}
                ${isPaid ? `<button type="button" class="btn btn-secondary" style="padding:4px 9px;font-size:11px;font-weight:800;" onclick="window.AdminRunning.openReprintModal('${o.id}', '${it.id}')">🔄 Cetak Ulang</button>` : ''}
              </div>
            </div>
          `;
        }).join('');

        let footerBtns = '';
        if (!isPaid) {
          footerBtns = `
            <button type="button" class="btn" style="background:#16A34A;color:#FFF;padding:8px 14px;font-size:12.5px;font-weight:800;" onclick="window.AdminRunning.confirmOrderPaid('${o.id}', 'Tunai')">💵 Lunas Cash &amp; Mulai Cetak</button>
            <button type="button" class="btn" style="background:#1F5B56;color:#FFF;padding:8px 14px;font-size:12.5px;font-weight:800;" onclick="window.AdminRunning.confirmOrderPaid('${o.id}', 'QRIS')">📱 Lunas QRIS &amp; Mulai Cetak</button>
          `;
        } else {
          if (!isReady && !isPicked) {
            footerBtns += `<button type="button" class="btn" style="background:#16A34A;color:#FFF;padding:8px 14px;font-size:12.5px;font-weight:800;" onclick="window.AdminRunning.updatePickup('${o.id}', 'ready_for_pickup')">✅ Foto Siap Diambil (Info ke HP Pelari!)</button>`;
          }
          if (isReady) {
            footerBtns += `<button type="button" class="btn" style="background:#1F5B56;color:#FFF;padding:8px 14px;font-size:12.5px;font-weight:800;" onclick="window.AdminRunning.updatePickup('${o.id}', 'picked_up')">🤝 Tandai Sudah Diambil</button>`;
          }
          if (o.galleryUrl) {
            footerBtns += `<a href="${esc(o.galleryUrl)}" target="_blank" class="btn btn-secondary" style="padding:7px 12px;font-size:12px;">🔗 Galeri Pelari</a>`;
          }
        }

        return `
          <div style="background:${bgCol};border:2px solid ${borderCol};border-radius:16px;padding:13px 15px;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <span style="background:#381E11;color:#FFE19C;padding:3px 10px;border-radius:99px;font-size:13px;font-weight:900;">${esc(o.orderCode)}</span>
                  <strong style="font-size:15px;color:#381E11;">${esc(o.runnerName || 'Pelari')}${o.bibNumber ? ` (BIB ${esc(o.bibNumber)})` : ''}</strong>
                  ${o.printerStationLabel ? `<span style="background:#E0F2FE;color:#075985;padding:2px 9px;border-radius:99px;font-size:11px;font-weight:800;">🖨️ ${esc(o.printerStationLabel)}</span>` : ''}
                  ${o.qtyMagnet > 0 ? `<span style="background:#FEF08A;color:#854D0E;border:1px solid #EAB308;padding:2px 9px;border-radius:99px;font-size:11px;font-weight:900;">🧲 TOTAL ${o.qtyMagnet} MAGNET</span>` : ''}
                </div>
                <div style="font-size:12.5px;color:var(--caramel-brown);font-weight:700;margin-top:4px;">
                  Paket: ${esc(pkgParts.join(' · ') || '-')} • Total: <strong>${formatRp(o.totalAmount)}</strong>
                  ${(() => {
                    const list = (Array.isArray(o.stravaEntries) && o.stravaEntries.length > 0)
                      ? o.stravaEntries.slice(0, 2).filter(e => e && (e.distanceKm || e.duration))
                      : ((o.strava && o.strava.enabled && o.strava.distanceKm) ? [o.strava] : []);
                    if (list.length === 0) return '';
                    return list.map((e, idx) => ` • 🏃${list.length >= 2 ? ` #${idx + 1}${e.runnerName ? ` (${esc(e.runnerName)})` : ''}` : ''} ${esc(e.distanceKm || '-')} km / ${esc(e.duration || '-')} / ${esc(e.pace || '-')}`).join('');
                  })()}
                </div>
              </div>
              <div>
                ${!isPaid
                  ? `<span style="background:#FEF3C7;color:#92400E;border:1.5px solid #F59E0B;padding:4px 10px;border-radius:99px;font-size:11.5px;font-weight:900;">🔒 BELUM BAYAR (${formatRp(o.totalAmount)})</span>`
                  : (isReady
                    ? '<span style="background:#DCFCE7;color:#15803D;border:1.5px solid #16A34A;padding:4px 10px;border-radius:99px;font-size:11.5px;font-weight:900;">✅ SIAP DIAMBIL</span>'
                    : (isPicked
                      ? '<span style="background:#E2E8F0;color:#475569;padding:4px 10px;border-radius:99px;font-size:11.5px;font-weight:800;">🤝 SUDAH DIAMBIL</span>'
                      : `<span style="background:#DCFCE7;color:#166534;padding:4px 10px;border-radius:99px;font-size:11.5px;font-weight:800;">✅ LUNAS (${esc(o.paymentMethod)})</span>`))}
              </div>
            </div>
            ${itemsHtml || `<div style="font-size:12px;color:var(--text-muted);margin-top:6px;">${isPaid ? '⏳ Menunggu tim Mingle memotret & mengirim foto...' : '⏳ Menunggu pembayaran / foto...'}</div>`}
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">${footerBtns}</div>
          </div>
        `;
      }).join('');
    },

    async confirmOrderPaid(orderId, method) {
      const ord = (this.lastBoardOrders || []).find(o => o.id === orderId);
      const label = ord ? `${ord.orderCode} (${ord.runnerName || 'Pelari'}) sebesar ${formatRp(ord.totalAmount)}` : 'order ini';
      const msg = `Konfirmasi pelari sudah BAYAR via ${method} untuk ${label}? Foto yang ditahan akan langsung masuk antrean cetak & tercatat di Laporan Penjualan.`;
      const ok = window.showAppConfirm
        ? await window.showAppConfirm(msg, {
            title: `Konfirmasi Lunas (${method})`,
            icon: method === 'Tunai' ? '💵' : '📱',
            confirmText: '✅ Lunas & Mulai Cetak',
            cancelText: 'Batal'
          })
        : confirm(msg);
      if (!ok) return;
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(orderId)}/confirm-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentMethod: method, actorName: 'Operator Booth' })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal konfirmasi.');
        if (window.pbToast) window.pbToast(`✅ ${data.order.orderCode} LUNAS! ${(data.releasedJobs || []).length} job cetak langsung dikirim ke printer!`, 'ok', 3500);
        this.loadRunningOrdersBoard(true);
        if (typeof window.loadPrintJobs === 'function') window.loadPrintJobs(false);
      } catch (e) {
        alert(e.message);
      }
    },

    openReprintModal(orderId, itemId) {
      const order = (this.lastBoardOrders || []).find(o => o.id === orderId);
      const item = order && Array.isArray(order.items) ? order.items.find(i => i.id === itemId) : null;
      if (!order || !item) return;

      const defaultPaper = String(item.paperSize || '4R').toUpperCase() === '5R' ? '5R' : '4R';
      const defaultStation = this.getSelectedAdminStation() || item.printerStation || order.printerStation || 'operator_1';
      this.reprintCtx = {
        orderId: order.id,
        orderCode: order.orderCode,
        runnerName: order.runnerName || 'Pelari',
        itemId: item.id,
        poseLabel: item.poseLabel || 'Foto',
        mediaUrl: item.mediaUrl || item.thumbUrl || '',
        thumbUrl: item.thumbUrl || item.mediaUrl || '',
        origPaper: defaultPaper,
        origCopies: Number(item.copies) || 1,
        copies: 1,
        paperSize: defaultPaper,
        station: defaultStation
      };

      const thumb = document.getElementById('adminRunReprintThumb');
      if (thumb) thumb.src = this.reprintCtx.thumbUrl || '/assets/logo-mafaza.jpg';
      document.getElementById('adminRunReprintOrderLbl').innerText = `${this.reprintCtx.orderCode} — ${this.reprintCtx.runnerName}`;
      document.getElementById('adminRunReprintPoseLbl').innerText = this.reprintCtx.poseLabel;
      document.getElementById('adminRunReprintOrigMeta').innerText = `Asal cetak: ${this.reprintCtx.origPaper} × ${this.reprintCtx.origCopies} lbr`;
      const stSel = document.getElementById('adminRunReprintStationSel');
      if (stSel) stSel.value = defaultStation;
      const chk5r = document.getElementById('adminRunReprint5rReadyChk');
      if (chk5r) chk5r.checked = false;

      this.setReprintCopies(1);
      this.setReprintPaper(defaultPaper);

      const hideServer = typeof window.isServerPrintHiddenForEvent === 'function'
        && window.isServerPrintHiddenForEvent(this.currentEventId);
      const btnSrv = document.getElementById('btnAdminRunReprintServer');
      const stWrap = document.getElementById('adminRunReprintStationWrap');
      const btnLoc = document.getElementById('btnAdminRunReprintLocal');
      if (btnSrv) btnSrv.style.display = hideServer ? 'none' : '';
      if (stWrap) stWrap.style.display = hideServer ? 'none' : '';
      if (btnLoc) {
        btnLoc.className = hideServer ? 'btn btn-coral' : 'btn btn-secondary';
        btnLoc.style.cssText = hideServer
          ? 'flex: 1; padding: 12px 14px; font-size: 14px; font-weight: 800;'
          : 'flex: 1; padding: 9px 12px; font-size: 12.5px; font-weight: 800; background: var(--cream-bg); color: var(--caramel-brown);';
      }
      if (hideServer) {
        const notice5r = document.getElementById('adminRunReprint5rNotice');
        if (notice5r) notice5r.style.display = 'none';
      }

      const modal = document.getElementById('adminRunningReprintModal');
      if (modal) modal.style.display = 'flex';
    },

    closeReprintModal() {
      const modal = document.getElementById('adminRunningReprintModal');
      if (modal) modal.style.display = 'none';
    },

    setReprintCopies(n) {
      if (!this.reprintCtx) return;
      const clean = Math.max(1, Math.min(20, parseInt(n, 10) || 1));
      this.reprintCtx.copies = clean;
      document.getElementById('adminRunReprintQtyDisplay').innerText = String(clean);
      document.getElementById('adminRunReprintBtnQty').innerText = String(clean);
      document.querySelectorAll('.admin-rp-qty').forEach(btn => {
        const isSel = Number(btn.dataset.q) === clean;
        btn.style.background = isSel ? 'var(--coral, #E6786B)' : '#FFF';
        btn.style.color = isSel ? '#FFF' : 'var(--caramel-brown)';
      });
    },

    adjustReprintCopies(delta) {
      if (!this.reprintCtx) return;
      this.setReprintCopies((this.reprintCtx.copies || 1) + delta);
    },

    setReprintPaper(paper) {
      if (!this.reprintCtx) return;
      const p = String(paper).toUpperCase() === '5R' ? '5R' : '4R';
      this.reprintCtx.paperSize = p;
      const b4 = document.getElementById('adminRunReprintOpt4R');
      const b5 = document.getElementById('adminRunReprintOpt5R');
      const notice = document.getElementById('adminRunReprint5rNotice');
      if (b4) {
        b4.style.borderColor = p === '4R' ? 'var(--coral, #E6786B)' : 'var(--border-soft, #EAD8C7)';
        b4.style.background = p === '4R' ? 'rgba(230,120,107,0.1)' : '#FFF';
      }
      if (b5) {
        b5.style.borderColor = p === '5R' ? 'var(--coral, #E6786B)' : 'var(--border-soft, #EAD8C7)';
        b5.style.background = p === '5R' ? 'rgba(230,120,107,0.1)' : '#FFF';
      }
      if (notice) notice.style.display = p === '5R' ? 'block' : 'none';
    },

    async submitReprintServer() {
      if (!this.reprintCtx) return;
      const btn = document.getElementById('btnAdminRunReprintServer');
      const station = document.getElementById('adminRunReprintStationSel')?.value || this.reprintCtx.station;
      const paperConfirmed = this.reprintCtx.paperSize === '5R'
        ? Boolean(document.getElementById('adminRunReprint5rReadyChk')?.checked)
        : true;
      btn.disabled = true;
      try {
        const res = await fetch(`/api/running/items/${encodeURIComponent(this.reprintCtx.itemId)}/reprint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            copies: this.reprintCtx.copies,
            paperSize: this.reprintCtx.paperSize,
            printerStation: station,
            paperConfirmed
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal mengirim cetak ulang.');
        this.closeReprintModal();
        if (window.pbToast) {
          window.pbToast(`🖨️ Cetak ulang (${this.reprintCtx.paperSize} × ${this.reprintCtx.copies} lbr) dikirim ke ${formatStationLabel(station)}!`, 'ok', 3200);
        }
        this.loadRunningOrdersBoard(true);
        if (typeof window.loadPrintJobs === 'function') window.loadPrintJobs(false);
      } catch (e) {
        alert(e.message);
      } finally {
        btn.disabled = false;
      }
    },

    async submitReprintLocal() {
      if (!this.reprintCtx || !this.reprintCtx.mediaUrl) return;
      const btn = document.getElementById('btnAdminRunReprintLocal');
      btn.disabled = true;
      const is5r = this.reprintCtx.paperSize === '5R';
      const paperCode = is5r ? '5x7' : '4x6';
      const copies = this.reprintCtx.copies || 1;
      try {
        if (window.pbPrintWithLocalAgentFallback) {
          await window.pbPrintWithLocalAgentFallback({
            imageUrl: this.reprintCtx.mediaUrl,
            copies,
            job: {
              paperSize: paperCode,
              paperWidthIn: is5r ? 5 : 4,
              paperHeightIn: is5r ? 7 : 6,
              borderless: true
            }
          });
        } else if (window.pbPrintViaBrowser) {
          window.pbPrintViaBrowser({
            imageUrl: this.reprintCtx.mediaUrl,
            copies,
            job: {
              paperSize: paperCode,
              paperWidthIn: is5r ? 5 : 4,
              paperHeightIn: is5r ? 7 : 6,
              borderless: true
            }
          });
        }
        fetch(`/api/running/items/${encodeURIComponent(this.reprintCtx.itemId)}/reprint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            copies,
            paperSize: this.reprintCtx.paperSize,
            printerStation: document.getElementById('adminRunReprintStationSel')?.value || this.reprintCtx.station,
            paperConfirmed: true,
            completedLocally: true
          })
        }).then(() => {
          this.loadRunningOrdersBoard(true);
          if (typeof window.loadPrintJobs === 'function') window.loadPrintJobs(false);
        }).catch(() => {});

        this.closeReprintModal();
      } catch (e) {
        alert(e.message || 'Gagal print lokal.');
      } finally {
        btn.disabled = false;
      }
    },

    async confirm5rJob(jobId) {
      if (!jobId) return;
      try {
        const res = await fetch(`/api/print-jobs/${encodeURIComponent(jobId)}/confirm-paper`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal konfirmasi kertas 5R.');
        if (window.pbToast) window.pbToast('🖨️ Kertas 5R dikonfirmasi! Print Agent langsung mencetak.', 'ok', 2800);
        this.loadRunningOrdersBoard(true);
        if (typeof window.loadPrintJobs === 'function') window.loadPrintJobs(false);
      } catch (e) {
        alert(e.message);
      }
    },

    async updatePickup(orderId, nextStatus) {
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(orderId)}/pickup`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pickupStatus: nextStatus, printerStation: this.getSelectedAdminStation() })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal update status.');
        if (window.pbToast) {
          window.pbToast(
            nextStatus === 'ready_for_pickup'
              ? `✅ ${data.order.orderCode} SIAP DIAMBIL — Notifikasi otomatis tampil di HP pelari!`
              : `🤝 ${data.order.orderCode} ditandai SUDAH DIAMBIL.`,
            'ok',
            3200
          );
        }
        this.loadRunningOrdersBoard(true);
      } catch (e) {
        alert(e.message);
      }
    },

    startBoardAutoRefresh() {
      if (this.boardPollTimer) return;
      this.syncStationFilterInit();
      this.boardPollTimer = setInterval(() => {
        if (document.hidden) return;
        const pqTab = document.getElementById('tab-printqueue');
        if (pqTab && pqTab.classList.contains('active')) {
          this.loadRunningOrdersBoard(false);
        }
      }, 6500);
    }
  };

  global.AdminRunning = AdminRunning;
  window.addEventListener('DOMContentLoaded', () => {
    AdminRunning.startBoardAutoRefresh();
  });
})(typeof window !== 'undefined' ? window : globalThis);
