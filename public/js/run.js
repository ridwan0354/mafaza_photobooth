(function () {
  'use strict';

  function formatRp(n) {
    return 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  }

  function extractEventIdFromPath() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts[0] === 'run' && parts[1]) return decodeURIComponent(parts[1]);
    const q = new URLSearchParams(window.location.search).get('eventId');
    return q ? q.trim() : '';
  }

  const STORAGE_KEY_PREFIX = 'mafaza_run_pending_order_';

  const MAX_STRAVA_ENTRIES = 2;

  const app = {
    eventInfo: null,
    runCfg: null,
    selectedRouteIdx: 0,
    selectedRouteIdx2: 0,
    secondStravaEnabled: false,
    qty4R: 1,
    qty5R: 0,
    qtyMagnet: 0,
    includeSoftcopy: false,
    paymentMethod: 'QRIS',
    paceManuallyEdited: false,
    paceManuallyEdited2: false,
    currentOrder: null,
    pollTimerId: null,
    isSubmitting: false,

    async init() {
      const evId = extractEventIdFromPath();
      const apiUrl = evId ? `/api/running/event/${encodeURIComponent(evId)}` : '/api/running/event';
      try {
        const res = await fetch(apiUrl, { cache: 'no-store' });
        if (!res.ok) {
          this.showFatal('Belum ada Event Lari yang aktif saat ini. Hubungi tim Mafaza di lokasi.');
          return;
        }
        const info = await res.json();
        this.eventInfo = info;
        this.runCfg = info.runningMode || {};

        document.getElementById('runEventTitle').innerText = info.eventName || 'Event Lari Mafaza';
        document.title = `Daftar Foto Lari — ${info.eventName || 'Mafaza'}`;

        if (!this.runCfg.enabled) {
          this.showFatal('Pendaftaran QR Event Lari belum diaktifkan untuk event ini. Silakan hubungi tim Mafaza.');
          return;
        }

        this.applyEventConfigToUi();
        this.bindEvents();

        // Pulihkan order menunggu bayar dari localStorage jika browser sempat tertutup/refresh
        const restored = await this.tryRestorePendingOrder();
        if (!restored) {
          document.getElementById('viewLoading').style.display = 'none';
          document.getElementById('viewForm').style.display = 'block';
          this.updateSummary();
          this.updateStickerPreview();
        }
      } catch (e) {
        this.showFatal('Gagal terhubung ke server. Periksa koneksi internet Anda lalu muat ulang halaman.');
      }
    },

    showFatal(msg) {
      const el = document.getElementById('viewLoadingText');
      if (el) el.innerText = msg;
    },

    showError(msg) {
      const el = document.getElementById('runErrorBanner');
      if (!el) return;
      if (!msg) {
        el.style.display = 'none';
        el.innerText = '';
        return;
      }
      el.innerText = msg;
      el.style.display = 'block';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },

    getStorageKey() {
      return STORAGE_KEY_PREFIX + (this.eventInfo?.eventId || 'default');
    },

    savePendingOrderLocal(order) {
      try {
        if (!order || !order.id) {
          localStorage.removeItem(this.getStorageKey());
          return;
        }
        const entries = Array.isArray(order.stravaEntries) ? order.stravaEntries : [];
        localStorage.setItem(this.getStorageKey(), JSON.stringify({
          id: order.id,
          orderCode: order.orderCode,
          runnerName: order.runnerName,
          paymentMethod: order.paymentMethod,
          totalAmount: order.totalAmount,
          qty4R: order.qty4R,
          qty5R: order.qty5R,
          qtyMagnet: order.qtyMagnet,
          includeSoftcopy: order.includeSoftcopy,
          stravaCount: entries.length || (order.strava && order.strava.enabled ? 1 : 0),
          secondRunnerName: (entries[1] && entries[1].runnerName) || '',
          galleryUrl: order.galleryUrl,
          savedAt: Date.now()
        }));
      } catch (e) {}
    },

    async tryRestorePendingOrder() {
      try {
        const raw = localStorage.getItem(this.getStorageKey());
        if (!raw) return false;
        const saved = JSON.parse(raw);
        if (!saved || !saved.id || (Date.now() - (saved.savedAt || 0) > 12 * 3600 * 1000)) {
          localStorage.removeItem(this.getStorageKey());
          return false;
        }
        const res = await fetch(`/api/running/orders/${encodeURIComponent(saved.id)}/status`, { cache: 'no-store' });
        if (!res.ok) {
          localStorage.removeItem(this.getStorageKey());
          return false;
        }
        const st = await res.json();
        if (st.paymentStatus === 'cancelled') {
          localStorage.removeItem(this.getStorageKey());
          return false;
        }
        if (st.paymentStatus === 'paid' && st.galleryUrl) {
          localStorage.removeItem(this.getStorageKey());
          window.location.replace(st.galleryUrl);
          return true;
        }
        this.currentOrder = { ...saved, ...st };
        this.showPaymentView(this.currentOrder);
        return true;
      } catch (e) {
        return false;
      }
    },

    applyEventConfigToUi() {
      const cfg = this.runCfg;
      document.getElementById('lblPrice4R').innerText = `${formatRp(cfg.price4R)} / lembar • Termasuk Softcopy HD`;
      document.getElementById('lblPrice5R').innerText = `${formatRp(cfg.price5R)} / lembar • Termasuk Softcopy HD`;
      document.getElementById('lblPriceMagnet').innerText = `+${formatRp(cfg.priceMagnet)} / pcs • Bisa pilih sesuai jumlah cetak`;

      const softRow = document.getElementById('rowPkgSoftcopy');
      if (cfg.softcopyEnabled) {
        softRow.style.display = 'flex';
        document.getElementById('lblPriceSoftcopy').innerText = `${formatRp(cfg.priceSoftcopy)} / sesi • Dapat foto HD + Stiker Strava PNG`;
      } else {
        softRow.style.display = 'none';
      }

      // Render pilihan kategori maps rute jika ada (untuk Strava 1 dan Strava 2)
      const maps = Array.isArray(cfg.routeMaps) ? cfg.routeMaps : [];
      const wrap = document.getElementById('routeMapPickerWrap');
      const chips = document.getElementById('routeChips');
      if (maps.length > 0 && wrap && chips) {
        wrap.style.display = 'block';
        this.selectedRouteIdx = 0;
        chips.innerHTML = maps.map((m, idx) => `
          <button type="button" class="route-chip ${idx === 0 ? 'active' : ''}" data-idx="${idx}" onclick="window.runApp.selectRoute(${idx})">
            🗺️ ${this.escapeHtml(m.label)}
          </button>
        `).join('');
      }

      const wrap2 = document.getElementById('routeMapPickerWrap2');
      const chips2 = document.getElementById('routeChips2');
      if (maps.length > 0 && wrap2 && chips2) {
        wrap2.style.display = 'block';
        this.selectedRouteIdx2 = 0;
        chips2.innerHTML = maps.map((m, idx) => `
          <button type="button" class="route-chip ${idx === 0 ? 'active' : ''}" data-idx="${idx}" onclick="window.runApp.selectRoute2(${idx})">
            🗺️ ${this.escapeHtml(m.label)}
          </button>
        `).join('');
      }

      if (!cfg.qrisImageUrl) {
        // Tetap tampilkan pilihan QRIS tapi beri info di layar bayar jika belum diupload
      }
    },

    bindEvents() {
      const chkStrava = document.getElementById('chkUseStrava');
      if (chkStrava) {
        chkStrava.addEventListener('change', () => {
          document.getElementById('stravaFieldsWrap').style.display = chkStrava.checked ? 'block' : 'none';
        });
      }

      const inpBib1 = document.getElementById('inpBibNumber');
      const inpBib2 = document.getElementById('inpBibNumber2');
      if (inpBib1) inpBib1.addEventListener('input', () => this.updateStickerPreview());
      if (inpBib2) inpBib2.addEventListener('input', () => this.updateStickerPreview());

      const inpDist = document.getElementById('inpDistance');
      const inpDur = document.getElementById('inpDuration');
      const inpPace = document.getElementById('inpPace');

      const autoPace = () => {
        if (!this.paceManuallyEdited && window.MafazaStravaStickers) {
          const p = window.MafazaStravaStickers.computePace(inpDist.value, inpDur.value);
          if (p) inpPace.value = p.replace(/\s*\/km$/i, '');
        }
        this.updateStickerPreview();
      };
      inpDist.addEventListener('input', autoPace);
      inpDur.addEventListener('input', autoPace);
      inpPace.addEventListener('input', () => {
        this.paceManuallyEdited = inpPace.value.trim().length > 0;
        this.updateStickerPreview();
      });

      const inpDist2 = document.getElementById('inpDistance2');
      const inpDur2 = document.getElementById('inpDuration2');
      const inpPace2 = document.getElementById('inpPace2');
      if (inpDist2 && inpDur2 && inpPace2) {
        const autoPace2 = () => {
          if (!this.paceManuallyEdited2 && window.MafazaStravaStickers) {
            const p = window.MafazaStravaStickers.computePace(inpDist2.value, inpDur2.value);
            if (p) inpPace2.value = p.replace(/\s*\/km$/i, '');
          }
          this.updateStickerPreview();
        };
        inpDist2.addEventListener('input', autoPace2);
        inpDur2.addEventListener('input', autoPace2);
        inpPace2.addEventListener('input', () => {
          this.paceManuallyEdited2 = inpPace2.value.trim().length > 0;
          this.updateStickerPreview();
        });
      }

      const chkSoft = document.getElementById('chkSoftcopyOnly');
      if (chkSoft) {
        chkSoft.addEventListener('change', () => {
          this.includeSoftcopy = chkSoft.checked;
          if (this.includeSoftcopy) {
            this.qty4R = 0;
            this.qty5R = 0;
            this.qtyMagnet = 0;
          } else if (this.qty4R + this.qty5R === 0) {
            this.qty4R = 1;
          }
          this.updateSummary();
        });
      }

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && this.currentOrder && this.currentOrder.paymentStatus !== 'paid') {
          this.pollOrderStatusOnce();
        }
      });
    },

    addSecondStrava() {
      if (this.secondStravaEnabled) return;
      this.secondStravaEnabled = true;
      this.selectedRouteIdx2 = this.selectedRouteIdx;
      this.syncDualStravaUi();
      const name2 = document.getElementById('inpRunnerName2');
      if (name2) name2.focus();
    },

    removeSecondStrava() {
      this.secondStravaEnabled = false;
      this.paceManuallyEdited2 = false;
      ['inpRunnerName2', 'inpBibNumber2', 'inpDistance2', 'inpDuration2', 'inpPace2'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      this.syncDualStravaUi();
    },

    syncDualStravaUi() {
      const isDuo = Boolean(this.secondStravaEnabled);
      const card1 = document.getElementById('stravaEntry1Card');
      const head1 = document.getElementById('stravaEntry1Head');
      const card2 = document.getElementById('stravaEntry2Card');
      const btnAdd = document.getElementById('btnAddSecondStrava');
      const pill = document.getElementById('stravaCountPill');

      if (card1) card1.classList.toggle('is-duo', isDuo);
      if (head1) head1.style.display = isDuo ? 'flex' : 'none';
      if (card2) card2.style.display = isDuo ? 'block' : 'none';
      if (btnAdd) btnAdd.style.display = isDuo ? 'none' : 'flex';
      if (pill) pill.innerText = isDuo ? `2 Stiker Strava (Maks. ${MAX_STRAVA_ENTRIES})` : 'Stiker PNG di Foto';

      document.querySelectorAll('#routeChips2 .route-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.idx) === this.selectedRouteIdx2);
      });
      this.updateStickerPreview();
    },

    selectRoute(idx) {
      this.selectedRouteIdx = idx;
      document.querySelectorAll('#routeChips .route-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.idx) === idx);
      });
      this.updateStickerPreview();
    },

    selectRoute2(idx) {
      this.selectedRouteIdx2 = idx;
      document.querySelectorAll('#routeChips2 .route-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.idx) === idx);
      });
      this.updateStickerPreview();
    },

    setPreviewLang(lang) {
      this.previewLang = lang === 'id' ? 'id' : 'en';
      const isId = this.previewLang === 'id';
      const bEn = document.getElementById('btnRunPrevLangEn');
      const bId = document.getElementById('btnRunPrevLangId');
      if (bEn) {
        bEn.style.background = !isId ? '#FC4C02' : 'transparent';
        bEn.style.borderColor = !isId ? '#FC4C02' : 'rgba(255,255,255,0.3)';
        bEn.style.color = !isId ? '#FFF' : 'rgba(255,255,255,0.85)';
      }
      if (bId) {
        bId.style.background = isId ? '#FC4C02' : 'transparent';
        bId.style.borderColor = isId ? '#FC4C02' : 'rgba(255,255,255,0.3)';
        bId.style.color = isId ? '#FFF' : 'rgba(255,255,255,0.85)';
      }
      const d = document.getElementById('prevLblDist');
      const p = document.getElementById('prevLblPace');
      const t = document.getElementById('prevLblDur');
      if (d) d.innerText = isId ? 'Jarak' : 'Distance';
      if (p) p.innerText = isId ? 'Kecepatan' : 'Pace';
      if (t) t.innerText = isId ? 'Waktu' : 'Time';

      const d2 = document.getElementById('prevLblDist2');
      const p2 = document.getElementById('prevLblPace2');
      const t2 = document.getElementById('prevLblDur2');
      if (d2) d2.innerText = isId ? 'Jarak' : 'Distance';
      if (p2) p2.innerText = isId ? 'Kecepatan' : 'Pace';
      if (t2) t2.innerText = isId ? 'Waktu' : 'Time';
    },

    formatPreviewBib(raw) {
      if (window.MafazaStravaStickers && typeof window.MafazaStravaStickers.formatBib === 'function') {
        return window.MafazaStravaStickers.formatBib(raw);
      }
      const clean = String(raw || '').trim().replace(/^bib\s*/i, '').replace(/^#+\s*/, '').trim();
      return clean ? `BIB ${clean.toUpperCase()}` : '';
    },

    updateStickerPreview() {
      const dist = document.getElementById('inpDistance').value.trim();
      const dur = document.getElementById('inpDuration').value.trim();
      const paceRaw = document.getElementById('inpPace').value.trim();
      const fmtDur = (window.MafazaStravaStickers && window.MafazaStravaStickers.formatDuration)
        ? window.MafazaStravaStickers.formatDuration(dur)
        : dur;
      document.getElementById('prevDist').innerText = dist ? `${dist} km` : '5.04 km';
      document.getElementById('prevPace').innerText = paceRaw ? (paceRaw.includes('/km') ? paceRaw : `${paceRaw} /km`) : '6:18 /km';
      document.getElementById('prevDur').innerText = fmtDur || '31m 44s';

      const bib1 = this.formatPreviewBib(document.getElementById('inpBibNumber')?.value || '');
      const prevBibEl = document.getElementById('prevBib');
      if (prevBibEl) {
        prevBibEl.style.display = bib1 ? 'block' : 'none';
        if (bib1) prevBibEl.innerText = bib1;
      }

      const maps = (this.runCfg && Array.isArray(this.runCfg.routeMaps)) ? this.runCfg.routeMaps : [];
      const curMap = maps[this.selectedRouteIdx] || null;
      const img = document.getElementById('prevMapImg');
      if (img) {
        if (curMap && curMap.imageUrl) {
          img.src = curMap.imageUrl;
          img.style.display = 'block';
        } else {
          img.style.display = 'none';
        }
      }

      const isDuo = Boolean(this.secondStravaEnabled);
      const grid = document.getElementById('liveStickerPreviewGrid');
      const col2 = document.getElementById('prevStickerCol2');
      const tag1 = document.getElementById('prevName1');
      const tag2 = document.getElementById('prevName2');
      if (grid) grid.classList.toggle('dual-mode', isDuo);
      if (col2) col2.style.display = isDuo ? 'flex' : 'none';

      if (tag1) {
        tag1.style.display = isDuo ? 'inline-block' : 'none';
        tag1.innerText = 'Strava 1';
      }

      if (isDuo) {
        const dist2 = (document.getElementById('inpDistance2')?.value || '').trim();
        const dur2 = (document.getElementById('inpDuration2')?.value || '').trim();
        const paceRaw2 = (document.getElementById('inpPace2')?.value || '').trim();
        const fmtDur2 = (window.MafazaStravaStickers && window.MafazaStravaStickers.formatDuration)
          ? window.MafazaStravaStickers.formatDuration(dur2)
          : dur2;
        if (tag2) {
          tag2.style.display = 'inline-block';
          tag2.innerText = 'Strava 2';
        }
        const pd2 = document.getElementById('prevDist2');
        const pp2 = document.getElementById('prevPace2');
        const pt2 = document.getElementById('prevDur2');
        if (pd2) pd2.innerText = dist2 ? `${dist2} km` : '5.00 km';
        if (pp2) pp2.innerText = paceRaw2 ? (paceRaw2.includes('/km') ? paceRaw2 : `${paceRaw2} /km`) : '6:00 /km';
        if (pt2) pt2.innerText = fmtDur2 || '30m 00s';

        const bib2 = this.formatPreviewBib(document.getElementById('inpBibNumber2')?.value || '');
        const prevBibEl2 = document.getElementById('prevBib2');
        if (prevBibEl2) {
          prevBibEl2.style.display = bib2 ? 'block' : 'none';
          if (bib2) prevBibEl2.innerText = bib2;
        }

        const curMap2 = maps[this.selectedRouteIdx2] || null;
        const img2 = document.getElementById('prevMapImg2');
        if (img2) {
          if (curMap2 && curMap2.imageUrl) {
            img2.src = curMap2.imageUrl;
            img2.style.display = 'block';
          } else {
            img2.style.display = 'none';
          }
        }
      }
    },

    adjustQty(kind, delta) {
      if (kind === '4r') {
        this.qty4R = Math.max(0, Math.min(20, this.qty4R + delta));
        if (this.qty4R > 0) this.includeSoftcopy = false;
      } else if (kind === '5r') {
        this.qty5R = Math.max(0, Math.min(20, this.qty5R + delta));
        if (this.qty5R > 0) this.includeSoftcopy = false;
      } else if (kind === 'magnet') {
        const maxMag = this.qty4R + this.qty5R;
        this.qtyMagnet = Math.max(0, Math.min(maxMag, this.qtyMagnet + delta));
      }
      const totalPrints = this.qty4R + this.qty5R;
      if (this.qtyMagnet > totalPrints) this.qtyMagnet = totalPrints;
      const chkSoft = document.getElementById('chkSoftcopyOnly');
      if (chkSoft) chkSoft.checked = this.includeSoftcopy;
      this.updateSummary();
    },

    selectPayment(method) {
      this.paymentMethod = method === 'Tunai' ? 'Tunai' : 'QRIS';
      document.getElementById('payOptQRIS').classList.toggle('active', this.paymentMethod === 'QRIS');
      document.getElementById('payOptCash').classList.toggle('active', this.paymentMethod === 'Tunai');
    },

    buildSummaryHtml(qty4R, qty5R, qtyMagnet, includeSoftcopy) {
      const cfg = this.runCfg;
      const lines = [];
      let total = 0;
      if (qty4R > 0) {
        const sub = qty4R * cfg.price4R;
        total += sub;
        lines.push(`<div class="summary-line"><span>Cetak 4R × ${qty4R}</span><strong>${formatRp(sub)}</strong></div>`);
      }
      if (qty5R > 0) {
        const sub = qty5R * cfg.price5R;
        total += sub;
        lines.push(`<div class="summary-line"><span>Cetak 5R × ${qty5R}</span><strong>${formatRp(sub)}</strong></div>`);
      }
      if (qtyMagnet > 0) {
        const sub = qtyMagnet * cfg.priceMagnet;
        total += sub;
        lines.push(`<div class="summary-line"><span>🧲 Add-on Magnet × ${qtyMagnet}</span><strong>${formatRp(sub)}</strong></div>`);
      }
      if (includeSoftcopy && qty4R + qty5R === 0) {
        total += cfg.priceSoftcopy;
        lines.push(`<div class="summary-line"><span>📱 Paket Softcopy Digital</span><strong>${formatRp(cfg.priceSoftcopy)}</strong></div>`);
      }
      if (lines.length === 0) {
        lines.push(`<div class="summary-line" style="color:#B91C1C;"><span>Pilih minimal 1 paket di atas</span><strong>Rp 0</strong></div>`);
      }
      return { html: lines.join(''), total };
    },

    updateSummary() {
      document.getElementById('qty4R').innerText = String(this.qty4R);
      document.getElementById('qty5R').innerText = String(this.qty5R);
      document.getElementById('qtyMagnet').innerText = String(this.qtyMagnet);
      document.getElementById('rowPkg4R').classList.toggle('active', this.qty4R > 0);
      document.getElementById('rowPkg5R').classList.toggle('active', this.qty5R > 0);
      document.getElementById('rowPkgMagnet').classList.toggle('active', this.qtyMagnet > 0);

      const { html, total } = this.buildSummaryHtml(this.qty4R, this.qty5R, this.qtyMagnet, this.includeSoftcopy);
      document.getElementById('orderSummaryLines').innerHTML = html;
      document.getElementById('orderTotalText').innerText = formatRp(total);
    },

    async submitOrder() {
      if (this.isSubmitting) return;
      this.showError('');

      const runnerName = document.getElementById('inpRunnerName').value.trim();
      const bibNumber = document.getElementById('inpBibNumber').value.trim();
      if (!runnerName) {
        this.showError('Mohon isi Nama Pelari terlebih dahulu agar mudah dipanggil saat ambil foto.');
        document.getElementById('inpRunnerName').focus();
        return;
      }
      if (this.qty4R + this.qty5R === 0 && !this.includeSoftcopy) {
        this.showError('Pilih minimal 1 lembar cetak (4R / 5R) atau paket Softcopy Digital.');
        return;
      }

      const stravaEnabled = document.getElementById('chkUseStrava').checked;
      const maps = (this.runCfg && Array.isArray(this.runCfg.routeMaps)) ? this.runCfg.routeMaps : [];
      const curMap = maps[this.selectedRouteIdx] || null;
      const dist1 = document.getElementById('inpDistance').value.trim();
      const dur1 = document.getElementById('inpDuration').value.trim();
      const pace1 = document.getElementById('inpPace').value.trim();

      const stravaEntries = [];
      if (stravaEnabled) {
        stravaEntries.push({
          runnerName,
          bibNumber,
          routeCategory: curMap ? curMap.label : '',
          routeMapUrl: curMap ? curMap.imageUrl : '',
          distanceKm: dist1,
          duration: dur1,
          pace: pace1
        });

        if (this.secondStravaEnabled) {
          const name2 = (document.getElementById('inpRunnerName2')?.value || '').trim();
          const bib2 = (document.getElementById('inpBibNumber2')?.value || '').trim();
          const dist2 = (document.getElementById('inpDistance2')?.value || '').trim();
          const dur2 = (document.getElementById('inpDuration2')?.value || '').trim();
          const pace2 = (document.getElementById('inpPace2')?.value || '').trim();
          if (!dist2 && !dur2 && !pace2) {
            this.showError('Isi Jarak atau Waktu untuk Strava 2 (Teman), atau klik "✕ Hapus" jika hanya ingin 1 data Strava.');
            const el = document.getElementById('inpDistance2');
            if (el) el.focus();
            return;
          }
          const curMap2 = maps[this.selectedRouteIdx2] || null;
          stravaEntries.push({
            runnerName: name2,
            bibNumber: bib2,
            routeCategory: curMap2 ? curMap2.label : '',
            routeMapUrl: curMap2 ? curMap2.imageUrl : '',
            distanceKm: dist2,
            duration: dur2,
            pace: pace2
          });
        }
      }

      const btn = document.getElementById('btnSubmitOrder');
      this.isSubmitting = true;
      btn.disabled = true;
      btn.innerText = '⏳ Menyimpan pesanan...';

      try {
        const res = await fetch('/api/running/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId: this.eventInfo.eventId,
            runnerName,
            bibNumber,
            stravaEnabled,
            routeCategory: curMap ? curMap.label : '',
            routeMapUrl: curMap ? curMap.imageUrl : '',
            stravaDistanceKm: stravaEnabled ? dist1 : '',
            stravaDuration: stravaEnabled ? dur1 : '',
            stravaPace: stravaEnabled ? pace1 : '',
            stravaEntries: stravaEntries.slice(0, MAX_STRAVA_ENTRIES),
            qty4R: this.qty4R,
            qty5R: this.qty5R,
            qtyMagnet: this.qtyMagnet,
            includeSoftcopy: this.includeSoftcopy,
            paymentMethod: this.paymentMethod
          })
        });
        const data = await res.json();
        if (!res.ok || !data.order) {
          throw new Error(data.error || 'Gagal membuat pesanan.');
        }

        this.currentOrder = data.order;
        this.savePendingOrderLocal(data.order);
        this.showPaymentView(data.order);
      } catch (err) {
        this.showError(err.message || 'Terjadi kesalahan jaringan. Silakan coba lagi.');
      } finally {
        this.isSubmitting = false;
        btn.disabled = false;
        btn.innerText = '🚀 Lanjut ke Pembayaran ➔';
      }
    },

    showPaymentView(order) {
      document.getElementById('viewLoading').style.display = 'none';
      document.getElementById('viewForm').style.display = 'none';
      document.getElementById('viewPayment').style.display = 'block';

      document.getElementById('payOrderCode').innerText = order.orderCode || 'RUN-001';
      const entries = Array.isArray(order.stravaEntries) ? order.stravaEntries : [];
      const stravaCount = entries.length || Number(order.stravaCount) || 0;
      const secondName = (entries[1] && entries[1].runnerName) || order.secondRunnerName || '';
      const runnerDesc = order.runnerName
        ? (stravaCount >= 2
          ? `Atas Nama: ${order.runnerName}${secondName ? ` & ${secondName}` : ''} • 2 Data Strava`
          : `Atas Nama: ${order.runnerName}`)
        : '';
      document.getElementById('payRunnerLabel').innerText = runnerDesc;
      document.getElementById('payMethodBadge').innerText = order.paymentMethod || 'QRIS';
      document.getElementById('payTotalAmount').innerText = formatRp(order.totalAmount);

      const { html } = this.buildSummaryHtml(order.qty4R || 0, order.qty5R || 0, order.qtyMagnet || 0, Boolean(order.includeSoftcopy));
      document.getElementById('paySummaryLines').innerHTML = html;

      const isQris = (order.paymentMethod || 'QRIS') === 'QRIS';
      const qrisBox = document.getElementById('payQrisBox');
      const cashHint = document.getElementById('payCashHint');
      const dynBadge = document.getElementById('payQrisDynamicBadge');
      const titleEl = document.getElementById('payQrisTitle');
      const amountSubEl = document.getElementById('payQrisAmountSub');
      const imgEl = document.getElementById('payQrisImg');
      const accEl = document.getElementById('payQrisAccount');

      this.activeQrisCard = null;
      const canShowQris = isQris && this.runCfg && (this.runCfg.hasDynamicQris || this.runCfg.qrisImageUrl);

      if (canShowQris) {
        qrisBox.style.display = 'block';
        cashHint.style.display = 'none';
        if (dynBadge) dynBadge.style.display = 'none';
        if (amountSubEl) amountSubEl.innerText = '';
        if (titleEl) titleEl.innerText = '📲 Scan QRIS di Bawah Ini Sesuai Nominal';
        if (accEl) accEl.innerText = this.runCfg.qrisAccountName || 'Mafaza Photobooth QRIS';

        if (this.runCfg.hasDynamicQris) {
          if (titleEl) titleEl.innerText = '⏳ Menyiapkan QRIS Nominal Otomatis...';
          if (this.runCfg.qrisImageUrl) imgEl.src = this.runCfg.qrisImageUrl;
          this.loadDynamicQrisForOrder(order);
        } else {
          imgEl.src = this.runCfg.qrisImageUrl;
          this.activeQrisCard = {
            hasDynamicQris: false,
            fallbackImageUrl: this.runCfg.qrisImageUrl,
            orderCode: order.orderCode || 'RUN-001',
            amount: order.totalAmount || 0,
            merchantName: this.runCfg.qrisAccountName || 'Mafaza Photobooth'
          };
        }
      } else {
        qrisBox.style.display = 'none';
        cashHint.style.display = 'block';
        cashHint.innerHTML = isQris
          ? '📱 Silakan scan QRIS yang ditunjukkan oleh Tim Mafaza di lokasi, lalu tim akan mengonfirmasi agar QR Foto Anda langsung aktif.'
          : '💵 Silakan serahkan uang tunai sesuai nominal di atas kepada Tim Mafaza, lalu tim akan mengonfirmasi agar QR Foto Anda langsung aktif.';
      }

      const methodSel = document.getElementById('inpCrewConfirmMethod');
      if (methodSel) methodSel.value = order.paymentMethod === 'Tunai' ? 'Tunai' : 'QRIS';

      window.scrollTo({ top: 0, behavior: 'smooth' });
      this.startStatusPolling();
    },

    async loadDynamicQrisForOrder(order) {
      if (!order || !order.id) return;
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(order.id)}/qris-qr?size=520`, { cache: 'no-store' });
        if (!res.ok) throw new Error('Gagal memuat QRIS Dinamis');
        const data = await res.json();
        if (!this.currentOrder || this.currentOrder.id !== order.id) return;

        const imgEl = document.getElementById('payQrisImg');
        const dynBadge = document.getElementById('payQrisDynamicBadge');
        const titleEl = document.getElementById('payQrisTitle');
        const accEl = document.getElementById('payQrisAccount');
        const amountSubEl = document.getElementById('payQrisAmountSub');

        if (data.hasDynamicQris && data.qrDataUrl) {
          imgEl.src = data.qrDataUrl;
          if (titleEl) titleEl.innerText = '📲 Tinggal Scan — Nominal Otomatis Terisi!';
          if (dynBadge) {
            dynBadge.style.display = 'inline-block';
            dynBadge.innerText = `⚡ QRIS Dinamis — Otomatis ${formatRp(data.amount)}`;
          }
          if (accEl) accEl.innerText = data.merchantName || data.qrisMerchantName || 'Mafaza Photobooth';
          if (amountSubEl) amountSubEl.innerText = `Tagihan Otomatis: ${formatRp(data.amount)} • ${data.orderCode}`;
          this.activeQrisCard = data;
        } else if (data.fallbackImageUrl) {
          imgEl.src = data.fallbackImageUrl;
          if (titleEl) titleEl.innerText = '📲 Scan QRIS di Bawah Ini Sesuai Nominal';
          this.activeQrisCard = data;
        }
      } catch (e) {
        const titleEl = document.getElementById('payQrisTitle');
        if (titleEl) titleEl.innerText = '📲 Scan QRIS di Bawah Ini Sesuai Nominal';
        if (this.runCfg && this.runCfg.qrisImageUrl) {
          document.getElementById('payQrisImg').src = this.runCfg.qrisImageUrl;
        }
      }
    },

    async downloadQrisImage() {
      const info = this.activeQrisCard;
      if (!info) return;
      // Jika QRIS statis (bukan dinamis), langsung download gambar aslinya
      if (!info.hasDynamicQris || !info.qrDataUrl) {
        if (!info.fallbackImageUrl) return;
        const a = document.createElement('a');
        a.href = info.fallbackImageUrl;
        a.download = `QRIS-${info.orderCode || 'Mafaza'}.jpg`;
        a.click();
        return;
      }

      // Render kartu QRIS Dinamis rapi (dengan nominal & nama merchant) di canvas HP agar gampang di-scan dari Galeri
      try {
        const qrImg = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = info.qrDataUrl;
        });

        const canvas = document.createElement('canvas');
        canvas.width = 760;
        canvas.height = 980;
        const ctx = canvas.getContext('2d');

        // Background putih bersih
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Header bar QRIS
        ctx.fillStyle = '#1F5B56';
        ctx.fillRect(0, 0, canvas.width, 118);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.font = '800 34px system-ui, -apple-system, sans-serif';
        ctx.fillText('QRIS PEMBAYARAN OTOMATIS', canvas.width / 2, 56);
        ctx.fillStyle = '#FFE19C';
        ctx.font = '700 22px system-ui, -apple-system, sans-serif';
        ctx.fillText(`Order ${info.orderCode || ''} • Nominal Terisi Otomatis`, canvas.width / 2, 94);

        // Nama Merchant
        ctx.fillStyle = '#2B180F';
        ctx.font = '800 28px system-ui, -apple-system, sans-serif';
        const merch = String(info.merchantName || info.qrisMerchantName || 'MAFAZA PHOTOBOOTH').slice(0, 38);
        ctx.fillText(merch, canvas.width / 2, 174);

        // QR Code tajam dengan quiet zone lega
        const qrSize = 540;
        const qrX = (canvas.width - qrSize) / 2;
        const qrY = 200;
        ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);

        // Kotak Nominal Besar
        ctx.fillStyle = '#FFF5EE';
        ctx.strokeStyle = '#FC4C02';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.roundRect(90, 768, canvas.width - 180, 110, 22);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#7C5D4A';
        ctx.font = '700 22px system-ui, -apple-system, sans-serif';
        ctx.fillText('TOTAL BAYAR OTOMATIS', canvas.width / 2, 806);

        ctx.fillStyle = '#FC4C02';
        ctx.font = '900 44px system-ui, -apple-system, sans-serif';
        ctx.fillText(formatRp(info.amount), canvas.width / 2, 858);

        ctx.fillStyle = '#6B7280';
        ctx.font = '600 19px system-ui, -apple-system, sans-serif';
        ctx.fillText('Bisa di-scan via GoPay, DANA, OVO, ShopeePay, BCA, Mandiri, BRI, BNI, dll.', canvas.width / 2, 932);

        const pngUrl = canvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = `QRIS-${info.orderCode || 'Mafaza'}-${Math.round(info.amount || 0)}.png`;
        a.click();
      } catch (e) {
        const a = document.createElement('a');
        a.href = info.qrDataUrl;
        a.download = `QRIS-${info.orderCode || 'Mafaza'}.png`;
        a.click();
      }
    },

    startStatusPolling() {
      this.stopStatusPolling();
      // Hemat RAM & baterai: poll JSON mini (<250 byte) setiap 4.5 detik & berhenti saat tab hidden
      this.pollTimerId = setInterval(() => {
        if (document.hidden) return;
        this.pollOrderStatusOnce();
      }, 4500);
    },

    stopStatusPolling() {
      if (this.pollTimerId) {
        clearInterval(this.pollTimerId);
        this.pollTimerId = null;
      }
    },

    async pollOrderStatusOnce() {
      if (!this.currentOrder || !this.currentOrder.id) return;
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(this.currentOrder.id)}/status`, { cache: 'no-store' });
        if (!res.ok) return;
        const st = await res.json();
        if (st.paymentStatus === 'paid' && st.galleryUrl) {
          this.stopStatusPolling();
          this.savePendingOrderLocal(null);
          window.location.replace(st.galleryUrl);
        }
      } catch (e) {}
    },

    openCrewConfirmModal() {
      const err = document.getElementById('crewModalErr');
      if (err) { err.style.display = 'none'; err.innerText = ''; }
      const inp = document.getElementById('inpCrewConfirmCode');
      if (inp) inp.value = '';
      document.getElementById('crewModal').style.display = 'flex';
      setTimeout(() => inp && inp.focus(), 100);
    },

    closeCrewConfirmModal() {
      document.getElementById('crewModal').style.display = 'none';
    },

    async submitCrewConfirm() {
      if (!this.currentOrder || !this.currentOrder.id) return;
      const code = document.getElementById('inpCrewConfirmCode').value.trim();
      const method = document.getElementById('inpCrewConfirmMethod').value;
      const errEl = document.getElementById('crewModalErr');
      const btn = document.getElementById('btnCrewConfirmSubmit');
      if (!code) {
        errEl.innerText = 'Masukkan kode konfirmasi kru terlebih dahulu.';
        errEl.style.display = 'block';
        return;
      }
      errEl.style.display = 'none';
      btn.disabled = true;
      btn.innerText = '⏳ Memverifikasi...';

      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(this.currentOrder.id)}/confirm-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ crewCode: code, paymentMethod: method, actorName: 'Kru Lapangan' })
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Kode konfirmasi salah.');
        }
        this.stopStatusPolling();
        this.savePendingOrderLocal(null);
        const targetUrl = (data.order && data.order.galleryUrl) || this.currentOrder.galleryUrl;
        if (targetUrl) {
          window.location.replace(targetUrl);
        }
      } catch (err) {
        errEl.innerText = err.message || 'Gagal mengonfirmasi pembayaran.';
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.innerText = '✅ Lunas & Terbitkan QR';
      }
    },

    startNewOrder() {
      this.stopStatusPolling();
      this.savePendingOrderLocal(null);
      this.currentOrder = null;
      document.getElementById('viewPayment').style.display = 'none';
      document.getElementById('viewForm').style.display = 'block';
      this.updateSummary();
    },

    escapeHtml(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
  };

  window.runApp = app;
  window.addEventListener('DOMContentLoaded', () => app.init());
})();
