(function () {
  'use strict';

  function formatRp(n) {
    return 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  }

  function extractEventId() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (parts[0] === 'crew-run' && parts[1]) return decodeURIComponent(parts[1]);
    return (new URLSearchParams(window.location.search).get('eventId') || '').trim();
  }

  const STORAGE_CODE_KEY = 'mafaza_crew_run_code';

  const crewRun = {
    eventId: '',
    eventInfo: null,
    crewCode: '',
    statusFilter: '',
    pollTimer: null,
    searchDebounce: null,

    syncEventLinks() {
      const mLink = document.getElementById('crewMingleLink');
      if (mLink && this.eventId) {
        mLink.href = `/mingle?eventId=${encodeURIComponent(this.eventId)}`;
      }
    },

    async init() {
      this.eventId = extractEventId();
      this.syncEventLinks();
      try {
        const url = this.eventId ? `/api/running/event/${encodeURIComponent(this.eventId)}` : '/api/running/event';
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) {
          this.eventInfo = await res.json();
          this.eventId = this.eventInfo.eventId;
          this.syncEventLinks();
          document.getElementById('crewEventSubtitle').innerText = this.eventInfo.eventName || 'Event Lari Aktif';
          this.populateStations();
        }
      } catch (e) {}

      try {
        const savedCode = sessionStorage.getItem(STORAGE_CODE_KEY) || '';
        if (savedCode) {
          const ok = await this.verifyCode(savedCode);
          if (ok) {
            this.crewCode = savedCode;
            this.enterPanel();
            return;
          }
        }
      } catch (e) {}
    },

    populateStations() {
      const sel = document.getElementById('crewStationFilter');
      if (!sel || !this.eventInfo) return;
      const stations = (this.eventInfo.runningMode && this.eventInfo.runningMode.stations) || [];
      sel.innerHTML = '<option value="">🖨️ Semua Operator</option>' + stations.map(s =>
        `<option value="${this.esc(s.id)}">🖨️ ${this.esc(s.label)}</option>`
      ).join('');
    },

    async verifyCode(code) {
      const res = await fetch('/api/running/crew/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: this.eventId || null, crewCode: code })
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (data.valid && data.event) {
        this.eventInfo = data.event;
        this.eventId = data.event.eventId;
        document.getElementById('crewEventSubtitle').innerText = data.event.eventName;
        this.populateStations();
        return true;
      }
      return false;
    },

    async login() {
      const inp = document.getElementById('inpCrewCodeLogin');
      const err = document.getElementById('crewLoginErr');
      const btn = document.getElementById('btnCrewLogin');
      const code = (inp.value || '').trim();
      if (!code) {
        err.innerText = 'Masukkan kode konfirmasi kru.';
        err.style.display = 'block';
        return;
      }
      err.style.display = 'none';
      btn.disabled = true;
      btn.innerText = '⏳ Memeriksa...';
      try {
        const ok = await this.verifyCode(code);
        if (!ok) {
          err.innerText = 'Kode kru salah! Cek kembali di Dashboard Admin -> Pengaturan Event.';
          err.style.display = 'block';
          return;
        }
        this.crewCode = code;
        try { sessionStorage.setItem(STORAGE_CODE_KEY, code); } catch (e) {}
        this.enterPanel();
      } catch (e) {
        err.innerText = 'Gagal terhubung ke server.';
        err.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.innerText = '🔓 Buka Panel Order';
      }
    },

    logout() {
      this.crewCode = '';
      try { sessionStorage.removeItem(STORAGE_CODE_KEY); } catch (e) {}
      if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
      document.getElementById('crewPanel').style.display = 'none';
      document.getElementById('crewLoginCard').style.display = 'block';
      document.getElementById('inpCrewCodeLogin').value = '';
    },

    enterPanel() {
      document.getElementById('crewLoginCard').style.display = 'none';
      document.getElementById('crewPanel').style.display = 'block';
      this.loadOrders();
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => {
        if (!document.hidden) this.loadOrders(true);
      }, 6000);
    },

    setStatusFilter(st) {
      this.statusFilter = st;
      document.querySelectorAll('#crewTabs .tab-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.st === st);
      });
      this.loadOrders();
    },

    scheduleReload() {
      clearTimeout(this.searchDebounce);
      this.searchDebounce = setTimeout(() => this.loadOrders(), 280);
    },

    async loadOrders(silent = false) {
      const listEl = document.getElementById('crewOrdersList');
      if (!silent && listEl && !listEl.innerHTML) {
        listEl.innerHTML = '<div class="card" style="text-align:center;color:var(--muted);">⏳ Memuat daftar order...</div>';
      }
      try {
        const params = new URLSearchParams();
        if (this.eventId) params.set('eventId', this.eventId);
        if (this.statusFilter) params.set('status', this.statusFilter);
        const st = document.getElementById('crewStationFilter')?.value || '';
        if (st) params.set('station', st);
        const q = document.getElementById('crewSearchInput')?.value.trim() || '';
        if (q) params.set('q', q);

        const res = await fetch(`/api/running/orders?${params.toString()}`, {
          headers: { 'x-crew-code': this.crewCode },
          cache: 'no-store'
        });
        if (res.status === 401) {
          this.logout();
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        this.lastOrders = Array.isArray(data.orders) ? data.orders : [];
        this.renderSummary(data.summary || {});
        this.renderOrders(this.lastOrders);
      } catch (e) {}
    },

    renderSummary(s) {
      document.getElementById('stPending').innerText = String(s.pendingPayment || 0);
      document.getElementById('stWaitPhoto').innerText = String(s.waitingPhoto || 0);
      document.getElementById('stPrinting').innerText = String(s.printing || 0);
      document.getElementById('stReady').innerText = String(s.readyForPickup || 0);
    },

    renderOrders(orders) {
      const listEl = document.getElementById('crewOrdersList');
      if (!listEl) return;
      if (!orders.length) {
        listEl.innerHTML = '<div class="card" style="text-align:center;color:var(--muted);padding:28px;">Belum ada order pada filter ini.</div>';
        return;
      }

      listEl.innerHTML = orders.map(o => {
        const isPaid = o.paymentStatus === 'paid';
        const cardCls = !isPaid ? 'unpaid' : (o.pickupStatus === 'ready_for_pickup' ? 'ready' : '');
        const pkgParts = [];
        if (o.qty4R > 0) pkgParts.push(`4R × ${o.qty4R}`);
        if (o.qty5R > 0) pkgParts.push(`5R × ${o.qty5R}`);
        if (o.includeSoftcopy) pkgParts.push('Softcopy Saja');

        const stravaList = (Array.isArray(o.stravaEntries) && o.stravaEntries.length > 0)
          ? o.stravaEntries.slice(0, 2).filter(e => e && (e.distanceKm || e.duration))
          : ((o.strava && o.strava.enabled && (o.strava.distanceKm || o.strava.duration)) ? [o.strava] : []);
        const stravaInfo = stravaList.map((e, idx) => {
          const prefix = stravaList.length >= 2
            ? `🏃 Strava ${idx + 1}${e.runnerName ? ` (${this.esc(e.runnerName)})` : ''}: `
            : '🏃 ';
          return `<div style="font-size:12px;color:var(--teal);font-weight:700;margin-top:3px;">${prefix}${this.esc(e.distanceKm || '-')} km · ⏱️ ${this.esc(e.duration || '-')} · ⚡ ${this.esc(e.pace || '-')}</div>`;
        }).join('');

        const itemsHtml = (o.items || []).map((it, idx) => `
          <div class="item-strip">
            ${it.thumbUrl ? `<img src="${this.esc(it.thumbUrl)}" loading="lazy" alt="Foto">` : ''}
            <div style="flex:1;min-width:0;">
              <div style="font-size:12.5px;font-weight:800;">${this.esc(it.poseLabel || `Foto #${idx + 1}`)} · <strong>${this.esc(it.paperSize)} × ${it.copies}</strong></div>
              <div style="font-size:11.5px;color:var(--muted);">
                ${it.printerStationLabel ? `🖨️ ${this.esc(it.printerStationLabel)} · ` : ''}Status: ${this.esc(it.printJobState || it.status)}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${it.magnetQty > 0 ? `<span class="badge b-mag">🧲 +${it.magnetQty} MAGNET</span>` : ''}
              ${isPaid ? `<button type="button" class="btn btn-sec" style="padding:5px 9px;font-size:11.5px;" onclick="window.crewRun.openReprintModal('${o.id}', '${it.id}')">🔄 Cetak Ulang</button>` : ''}
            </div>
          </div>
        `).join('');

        let actionBtns = '';
        if (!isPaid) {
          actionBtns += `
            <button type="button" class="btn btn-green" onclick="window.crewRun.confirmPayment('${o.id}', 'QRIS')">✅ Lunas QRIS</button>
            <button type="button" class="btn btn-teal" onclick="window.crewRun.confirmPayment('${o.id}', 'Tunai')">💵 Lunas Cash</button>
          `;
        } else {
          if (o.pickupStatus !== 'ready_for_pickup' && o.pickupStatus !== 'picked_up') {
            actionBtns += `<button type="button" class="btn btn-green" onclick="window.crewRun.setPickup('${o.id}', 'ready_for_pickup')">✅ Foto Siap Diambil</button>`;
          }
          if (o.pickupStatus === 'ready_for_pickup') {
            actionBtns += `<button type="button" class="btn btn-teal" onclick="window.crewRun.setPickup('${o.id}', 'picked_up')">🤝 Sudah Diambil</button>`;
          }
          if (o.galleryUrl) {
            actionBtns += `<a href="${this.esc(o.galleryUrl)}" target="_blank" class="btn btn-sec">🔗 Galeri / QR</a>`;
          }
        }

        const payBadge = !isPaid
          ? `<span class="badge b-warn">🔒 BELUM BAYAR (${this.esc(o.paymentMethod)} · ${formatRp(o.totalAmount)})</span>`
          : `<span class="badge b-paid">✅ LUNAS (${this.esc(o.paymentMethod)} · ${formatRp(o.totalAmount)})</span>`;

        const pickupLabelMap = {
          waiting_payment: 'Menunggu Bayar',
          waiting_photo: 'Siap Foto',
          photo_taken: 'Sudah Foto',
          printing: 'Proses Cetak',
          ready_for_pickup: 'Siap Diambil!',
          picked_up: 'Sudah Diambil'
        };

        return `
          <div class="order-card ${cardCls}">
            <div class="order-head">
              <div>
                <div style="font-size:16px;font-weight:900;color:var(--ink);">
                  ${this.esc(o.orderCode)} — ${this.esc(o.runnerName || 'Pelari')}
                  ${o.bibNumber ? `<span style="font-size:12px;color:var(--muted);font-weight:700;">(BIB ${this.esc(o.bibNumber)})</span>` : ''}
                </div>
                <div style="font-size:12.5px;color:var(--brown);font-weight:700;margin-top:2px;">
                  ${this.esc(pkgParts.join(' · ') || 'Cetak')}
                  ${o.qtyMagnet > 0 ? ` · <span class="badge b-mag">🧲 ${o.qtyMagnet} Magnet</span>` : ''}
                  ${o.printerStationLabel ? ` · <span class="badge b-info">🖨️ ${this.esc(o.printerStationLabel)}</span>` : ''}
                </div>
                ${stravaInfo}
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;">
                ${payBadge}
                <span class="badge b-info">${this.esc(pickupLabelMap[o.pickupStatus] || o.pickupStatus)}</span>
              </div>
            </div>
            ${itemsHtml}
            <div class="actions">${actionBtns}</div>
          </div>
        `;
      }).join('');
    },

    async confirmPayment(orderId, method) {
      const ord = (this.lastOrders || []).find(o => o.id === orderId);
      const label = ord ? `${ord.orderCode} (${ord.runnerName || 'Pelari'}) sebesar ${formatRp(ord.totalAmount)}` : 'order ini';
      const msg = `Konfirmasi pembayaran LUNAS via ${method} untuk ${label}? QR Tiket Foto & Galeri pelari akan langsung aktif otomatis.`;
      const ok = window.showAppConfirm
        ? await window.showAppConfirm(msg, {
            title: `Konfirmasi Bayar ${method}`,
            icon: method === 'Tunai' ? '💵' : '📱',
            confirmText: `✅ Ya, Lunas ${method}`,
            cancelText: 'Batal'
          })
        : true;
      if (!ok) return;
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(orderId)}/confirm-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-crew-code': this.crewCode },
          body: JSON.stringify({ crewCode: this.crewCode, paymentMethod: method, actorName: 'Panel Kru' })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal konfirmasi');
        if (window.pbToast) window.pbToast(`✅ ${data.order?.orderCode || 'Order'} LUNAS (${method})!`, 'ok', 2800);
        this.loadOrders();
      } catch (e) {
        if (window.showAppNotify) window.showAppNotify(e.message || 'Gagal mengonfirmasi pembayaran.');
        else alert(e.message || 'Gagal mengonfirmasi pembayaran.');
      }
    },

    openReprintModal(orderId, itemId) {
      const order = (this.lastOrders || []).find(o => o.id === orderId);
      const item = order && Array.isArray(order.items) ? order.items.find(i => i.id === itemId) : null;
      if (!order || !item) return;

      this.reprintCtx = {
        orderId: order.id,
        orderCode: order.orderCode,
        runnerName: order.runnerName || 'Pelari',
        itemId: item.id,
        poseLabel: item.poseLabel || 'Foto',
        mediaUrl: item.mediaUrl || item.thumbUrl || '',
        thumbUrl: item.thumbUrl || item.mediaUrl || '',
        origPaper: String(item.paperSize || '4R').toUpperCase() === '5R' ? '5R' : '4R',
        origCopies: Number(item.copies) || 1,
        copies: 1,
        paperSize: String(item.paperSize || '4R').toUpperCase() === '5R' ? '5R' : '4R',
        station: item.printerStation || order.printerStation || 'operator_1'
      };

      const thumb = document.getElementById('crewReprintThumb');
      if (thumb) {
        thumb.src = this.reprintCtx.thumbUrl || '/assets/logo-mafaza.jpg';
      }
      document.getElementById('crewReprintOrderLbl').innerText = `${this.reprintCtx.orderCode} — ${this.reprintCtx.runnerName}`;
      document.getElementById('crewReprintPoseLbl').innerText = `${this.reprintCtx.poseLabel}`;
      document.getElementById('crewReprintOrigMeta').innerText = `Asal cetak: ${this.reprintCtx.origPaper} × ${this.reprintCtx.origCopies} lbr`;

      const stSel = document.getElementById('crewReprintStationSel');
      if (stSel) {
        const stations = (this.eventInfo && this.eventInfo.runningMode && Array.isArray(this.eventInfo.runningMode.stations))
          ? this.eventInfo.runningMode.stations
          : [{ id: 'operator_1', label: 'Operator 1' }, { id: 'operator_2', label: 'Operator 2' }];
        stSel.innerHTML = stations.map(s => `<option value="${this.esc(s.id)}">🖨️ ${this.esc(s.label)}</option>`).join('');
        stSel.value = this.reprintCtx.station;
      }

      const chk5r = document.getElementById('crewReprint5rReadyChk');
      if (chk5r) chk5r.checked = false;
      const errEl = document.getElementById('crewReprintErr');
      if (errEl) { errEl.style.display = 'none'; errEl.innerText = ''; }

      this.setReprintCopies(1);
      this.setReprintPaper(this.reprintCtx.paperSize);

      const hideServer = Boolean(this.eventInfo && this.eventInfo.showServerPrint === false);
      const btnSrv = document.getElementById('btnCrewReprintServer');
      const stWrap = document.getElementById('crewReprintStationWrap');
      const btnLoc = document.getElementById('btnCrewReprintLocal');
      if (btnSrv) btnSrv.style.display = hideServer ? 'none' : '';
      if (stWrap) stWrap.style.display = hideServer ? 'none' : '';
      if (btnLoc) {
        btnLoc.className = hideServer ? 'btn btn-primary' : 'btn btn-teal';
        btnLoc.style.cssText = hideServer
          ? 'flex: 1; padding: 12px; font-size: 14px;'
          : 'flex: 1; padding: 10px; font-size: 12.5px;';
      }
      if (hideServer) {
        const notice5r = document.getElementById('crewReprint5rNotice');
        if (notice5r) notice5r.style.display = 'none';
      }

      document.getElementById('crewReprintModal').style.display = 'flex';
    },

    closeReprintModal() {
      const m = document.getElementById('crewReprintModal');
      if (m) m.style.display = 'none';
    },

    setReprintCopies(n) {
      if (!this.reprintCtx) return;
      const clean = Math.max(1, Math.min(20, parseInt(n, 10) || 1));
      this.reprintCtx.copies = clean;
      document.getElementById('crewReprintQtyDisplay').innerText = String(clean);
      document.getElementById('crewReprintBtnQty').innerText = String(clean);
      document.querySelectorAll('.crew-rp-qty').forEach(btn => {
        const isSel = Number(btn.dataset.q) === clean;
        btn.style.background = isSel ? '#FC4C02' : '#FFF';
        btn.style.color = isSel ? '#FFF' : 'var(--brown)';
        btn.style.borderColor = isSel ? '#FC4C02' : 'var(--border)';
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
      const b4 = document.getElementById('crewReprintOpt4R');
      const b5 = document.getElementById('crewReprintOpt5R');
      const notice = document.getElementById('crewReprint5rNotice');
      if (b4) {
        b4.style.borderColor = p === '4R' ? 'var(--strava)' : 'var(--border)';
        b4.style.background = p === '4R' ? '#FFF4EE' : '#FFF';
      }
      if (b5) {
        b5.style.borderColor = p === '5R' ? 'var(--strava)' : 'var(--border)';
        b5.style.background = p === '5R' ? '#FFF4EE' : '#FFF';
      }
      if (notice) notice.style.display = p === '5R' ? 'block' : 'none';
    },

    async submitReprintServer() {
      if (!this.reprintCtx) return;
      const btn = document.getElementById('btnCrewReprintServer');
      const errEl = document.getElementById('crewReprintErr');
      const station = document.getElementById('crewReprintStationSel')?.value || this.reprintCtx.station;
      const paperConfirmed = this.reprintCtx.paperSize === '5R'
        ? Boolean(document.getElementById('crewReprint5rReadyChk')?.checked)
        : true;
      errEl.style.display = 'none';
      btn.disabled = true;
      try {
        const res = await fetch(`/api/running/items/${encodeURIComponent(this.reprintCtx.itemId)}/reprint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-crew-code': this.crewCode },
          body: JSON.stringify({
            copies: this.reprintCtx.copies,
            paperSize: this.reprintCtx.paperSize,
            printerStation: station,
            paperConfirmed,
            crewCode: this.crewCode
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Gagal mengirim cetak ulang.');
        this.closeReprintModal();
        if (window.pbToast) {
          window.pbToast(`🖨️ Cetak ulang (${this.reprintCtx.paperSize} × ${this.reprintCtx.copies} lbr) masuk antrean printer!`, 'ok', 3000);
        }
        this.loadOrders();
      } catch (e) {
        errEl.innerText = e.message;
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
      }
    },

    async submitReprintLocal() {
      if (!this.reprintCtx || !this.reprintCtx.mediaUrl) return;
      const btn = document.getElementById('btnCrewReprintLocal');
      const errEl = document.getElementById('crewReprintErr');
      errEl.style.display = 'none';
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
        // Catat ke server sebagai selesai cetak lokal (tidak menambah antrean server)
        fetch(`/api/running/items/${encodeURIComponent(this.reprintCtx.itemId)}/reprint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-crew-code': this.crewCode },
          body: JSON.stringify({
            copies,
            paperSize: this.reprintCtx.paperSize,
            printerStation: document.getElementById('crewReprintStationSel')?.value || this.reprintCtx.station,
            paperConfirmed: true,
            completedLocally: true,
            crewCode: this.crewCode
          })
        }).then(() => this.loadOrders()).catch(() => {});

        this.closeReprintModal();
      } catch (e) {
        errEl.innerText = e.message || 'Gagal mencetak lokal.';
        errEl.style.display = 'block';
      } finally {
        btn.disabled = false;
      }
    },

    async setPickup(orderId, status) {
      try {
        const res = await fetch(`/api/running/orders/${encodeURIComponent(orderId)}/pickup`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-crew-code': this.crewCode },
          body: JSON.stringify({ pickupStatus: status })
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || 'Gagal update status');
        }
        if (window.pbToast) {
          window.pbToast(
            status === 'ready_for_pickup' ? '✅ Status diubah: Foto Siap Diambil (notif tampil di HP pelari!)' : '🤝 Status diubah: Sudah Diambil.',
            'ok',
            2600
          );
        }
        this.loadOrders();
      } catch (e) {
        if (window.showAppNotify) window.showAppNotify(e.message);
        else alert(e.message);
      }
    },

    async openBannerQrModal() {
      const modal = document.getElementById('bannerQrModal');
      modal.style.display = 'flex';
      try {
        const res = await fetch('/api/running/banner-qr?permanent=1');
        if (res.ok) {
          const d = await res.json();
          document.getElementById('bannerQrImg').src = d.qrDataUrl;
          document.getElementById('bannerQrLinkText').innerText = d.url;
        }
      } catch (e) {}
    },

    esc(s) {
      return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
  };

  window.crewRun = crewRun;
  window.addEventListener('DOMContentLoaded', () => crewRun.init());
})();
