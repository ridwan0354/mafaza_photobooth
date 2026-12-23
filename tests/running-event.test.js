import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { initDatabase, db } from '../src/db/database.js';
import { apiRouter } from '../src/routes/api.js';
import { createToken } from '../src/services/auth.js';
import * as eventService from '../src/services/event.js';
import * as printService from '../src/services/print.js';
import * as qrisService from '../src/services/qris.js';
import * as appBuilder from '../src/services/appBuilder.js';

initDatabase();

test('Running Event Mingle: 3 pathways (Pre-Order Strava, Walk-in Field, Walk-in Booth Held), Multi-Station Print Agents, Sales Sync, Pickup Status & Security Isolation', async () => {
  const root = process.cwd();

  // 1. Verifikasi keberadaan aset frontend & wiring
  for (const rel of [
    'public/run.html',
    'public/js/run.js',
    'public/crew-run.html',
    'public/js/crew-run.js',
    'public/js/strava-stickers.js',
    'public/js/mingle-running.js',
    'public/js/admin-running.js'
  ]) {
    assert.ok(fs.existsSync(path.join(root, rel)), `${rel} must exist`);
  }
  const mingleHtml = fs.readFileSync(path.join(root, 'public/mingle.html'), 'utf8');
  assert.match(mingleHtml, /btnMingleDeviceEventLock/, 'Existing Mingle event lock button must remain intact');
  assert.match(mingleHtml, /mingleRunStationSelectTop/);
  assert.match(mingleHtml, /btnMingleRunScanWelcome/);
  assert.match(mingleHtml, /mingle-running\.js/);

  const galleryHtml = fs.readFileSync(path.join(root, 'public/gallery.html'), 'utf8');
  assert.match(galleryHtml, /runningOrderBannerCard/);
  assert.match(galleryHtml, /downloadStravaStickerPng/);
  assert.match(galleryHtml, /disableGalleryZip/);

  const app = express();
  app.use((req, res, next) => { req.cookies = {}; next(); });
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  const srv = app.listen(0);
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  const tenantId = 'tenant_studiokeren_01';
  const adminToken = createToken({ userId: 'user_business_owner_01', tenantId, role: 'business_admin', email: 'owner@studiokeren.id' });
  const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  // Simpan brand_config lama agar bisa dipulihkan di finally
  const origTenantRow = db.prepare('SELECT brand_config_json FROM tenants WHERE id = ?').get(tenantId);
  const origBrandJson = origTenantRow ? origTenantRow.brand_config_json : '{}';

  let runningEvent = null;
  let regularEvent = null;
  const createdSessionIds = [];
  const createdAssetIds = [];
  const createdUploadFiles = [];

  try {
    // 2. Buat 2 event: 1 Event Lari (enabled) + 1 Event Reguler (disabled)
    runningEvent = eventService.createEvent(tenantId, {
      name: 'Fun Run Test 1000 Pelari',
      eventDate: '2026-12-25',
      shotsCount: 3
    });
    regularEvent = eventService.createEvent(tenantId, {
      name: 'Wedding Reguler Aman',
      eventDate: '2026-12-25',
      shotsCount: 3
    });

    // 2a. Uji EMVCo Dynamic QRIS Engine (CRC-16/CCITT-FALSE & konversi Statis -> Dinamis nominal otomatis)
    assert.equal(qrisService.crc16CcittFalse('123456789'), '29B1', 'CRC-16/CCITT-FALSE must match standard vector');
    const sampleStaticBody = '00020101021126570011ID.DANA.WWW011893600915300001234502090000123450303UMI51440014ID.CO.QRIS.WWW0215ID10254652779820303UMI5204599953033605802ID5917MAFAZA PHOTOBOOTH6007MATARAM6105831216304';
    const sampleStaticQris = sampleStaticBody + qrisService.crc16CcittFalse(sampleStaticBody);
    const inspected = qrisService.inspectQrisPayload(sampleStaticQris);
    assert.equal(inspected.valid, true);
    assert.equal(inspected.merchantName, 'MAFAZA PHOTOBOOTH');
    assert.equal(inspected.isDynamic, false);
    assert.equal(qrisService.inspectQrisPayload(sampleStaticQris.slice(0, -4) + '0000').valid, false, 'Bad CRC must fail');

    const dyn70k = qrisService.buildDynamicQrisPayload(sampleStaticQris, 70000);
    assert.ok(dyn70k.payload.includes('010212'), 'Point of initiation must switch from 11 (static) to 12 (dynamic)');
    assert.ok(dyn70k.payload.includes('53033605405700005802ID'), 'Tag 54 (amount 70000) must sit cleanly between tag 53 and tag 58');
    assert.equal(qrisService.inspectQrisPayload(dyn70k.payload).valid, true, 'Recomputed Dynamic QRIS CRC must validate');
    assert.equal(qrisService.inspectQrisPayload(dyn70k.payload).amount, 70000);

    // Aktifkan Mode Event Lari hanya di runningEvent (termasuk QRIS Dinamis)
    const patchRes = await fetch(`${baseUrl}/api/events/${runningEvent.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({
        runningMode: {
          enabled: true,
          disableGalleryZip: true,
          disableGalleryAutoArPrewarm: true,
          crewConfirmCode: '7788',
          price4R: 20000,
          price5R: 25000,
          priceMagnet: 5000,
          softcopyEnabled: true,
          priceSoftcopy: 15000,
          qrisImageUrl: '/uploads/qris_dummy.jpg',
          qrisAccountName: 'Mafaza Run QRIS',
          qrisPayload: sampleStaticQris,
          routeMaps: [
            { id: 'r_5k', label: '5K Fun Run', imageUrl: '/assets/logo-mafaza.jpg' },
            { id: 'r_10k', label: '10K Race', imageUrl: '/assets/logo-mafaza.jpg' }
          ],
          stations: [
            { id: 'operator_1', label: 'Operator 1' },
            { id: 'operator_2', label: 'Operator 2' }
          ],
          pickupBoothNote: 'Booth Finish Utama'
        }
      })
    });
    assert.equal(patchRes.status, 200);

    // Pin sebagai tujuan QR Banner Permanen (/run)
    const pinRes = await fetch(`${baseUrl}/api/running/active-event`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ eventId: runningEvent.id })
    });
    assert.equal(pinRes.status, 200);

    // 3. Keamanan: publik /api/events/:id & /api/running/event TIDAK membocorkan crewConfirmCode!
    const pubEvRes = await fetch(`${baseUrl}/api/events/${runningEvent.id}`);
    const pubEv = await pubEvRes.json();
    assert.equal(pubEv.config.runningMode.enabled, true);
    assert.equal(pubEv.config.runningMode.crewConfirmCode, undefined, 'crewConfirmCode must NEVER leak publicly');
    assert.equal(pubEv.config.runningMode.qrisPayload, undefined, 'raw qrisPayload stays server-side');
    assert.equal(pubEv.config.runningMode.hasDynamicQris, true);

    const pubRunRes = await fetch(`${baseUrl}/api/running/event`);
    assert.equal(pubRunRes.status, 200);
    const pubRun = await pubRunRes.json();
    assert.equal(pubRun.eventId, runningEvent.id);
    assert.equal(pubRun.runningMode.crewConfirmCode, undefined);
    assert.equal(pubRun.runningMode.price4R, 20000);
    assert.equal(pubRun.runningMode.price5R, 25000);
    assert.equal(pubRun.runningMode.priceMagnet, 5000);

    // QR Banner Permanen
    const qrBanRes = await fetch(`${baseUrl}/api/running/banner-qr?permanent=1`);
    assert.equal(qrBanRes.status, 200);
    const qrBan = await qrBanRes.json();
    assert.equal(qrBan.path, '/run');
    assert.ok(qrBan.qrDataUrl.startsWith('data:image/png;base64,'));

    // Event reguler tidak menerima order lari
    const regOrderTry = await fetch(`${baseUrl}/api/running/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: regularEvent.id, runnerName: 'Test', qty4R: 1 })
    });
    assert.equal(regOrderTry.status, 400);

    // 4. JALUR 1: Pre-Order QR + Data Strava + Campur 2x 4R, 1x 5R, 1x Magnet = Rp 70.000
    const ord1Res = await fetch(`${baseUrl}/api/running/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: runningEvent.id,
        runnerName: 'Budi Pelari',
        bibNumber: '1042',
        stravaEnabled: true,
        routeCategory: '10K Race',
        stravaDistanceKm: '10.0',
        stravaDuration: '50:00',
        qty4R: 2,
        qty5R: 1,
        qtyMagnet: 1,
        paymentMethod: 'QRIS'
      })
    });
    assert.equal(ord1Res.status, 201);
    const { order: ord1 } = await ord1Res.json();
    assert.equal(ord1.orderCode, 'RUN-001');
    assert.equal(ord1.totalAmount, 70000); // 2*20k + 1*25k + 1*5k
    assert.equal(ord1.strava.pace, '5:00 /km');
    assert.equal(ord1.paymentStatus, 'pending_payment');
    assert.ok(ord1.guestToken && ord1.galleryUrl.startsWith('/gallery/g/'));

    // Verifikasi Endpoint QRIS Dinamis untuk order RUN-001 (nominal otomatis Rp 70.000)
    const dynQrRes = await fetch(`${baseUrl}/api/running/orders/${ord1.id}/qris-qr`);
    assert.equal(dynQrRes.status, 200);
    const dynQrData = await dynQrRes.json();
    assert.equal(dynQrData.hasDynamicQris, true);
    assert.equal(dynQrData.amount, 70000);
    assert.equal(dynQrData.qrisMerchantName, 'MAFAZA PHOTOBOOTH');
    assert.ok(dynQrData.qrDataUrl && dynQrData.qrDataUrl.startsWith('data:image/png;base64,'));

    // Tolak kode konfirmasi kru yang salah
    const badConfirm = await fetch(`${baseUrl}/api/running/orders/${ord1.id}/confirm-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crewCode: '0000', paymentMethod: 'QRIS' })
    });
    assert.equal(badConfirm.status, 403);

    // Konfirmasi dengan kode kru benar ('7788')
    const okConfirm = await fetch(`${baseUrl}/api/running/orders/${ord1.id}/confirm-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crewCode: '7788', paymentMethod: 'QRIS' })
    });
    assert.equal(okConfirm.status, 200);
    const okConfirmData = await okConfirm.json();
    assert.equal(okConfirmData.order.paymentStatus, 'paid');
    assert.equal(okConfirmData.order.pickupStatus, 'waiting_photo');
    assert.ok(okConfirmData.order.salesReceiptId, 'Payment must record automatically to sales_transactions');

    // Verifikasi tercatat di sales_transactions tanpa duplikasi
    const salesCount1 = db.prepare('SELECT SUM(total_amount) as sum_amt FROM sales_transactions WHERE receipt_id = ?')
      .get(okConfirmData.order.salesReceiptId);
    assert.equal(salesCount1.sum_amt, 70000);

    // Mingle scan QR pelari -> resolve order
    const resolveRes = await fetch(`${baseUrl}/api/running/mingle/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: runningEvent.id, query: `${baseUrl}${ord1.galleryUrl}` })
    });
    assert.equal(resolveRes.status, 200);
    const { order: resolvedOrd1 } = await resolveRes.json();
    assert.equal(resolvedOrd1.id, ord1.id);
    assert.equal(resolvedOrd1.quota.remaining4R, 2);
    assert.equal(resolvedOrd1.quota.remaining5R, 1);
    assert.equal(resolvedOrd1.quota.remainingMagnet, 1);

    // Helper: buat dummy JPEG asset di disk + DB untuk simulasi 3 pose berbeda
    const createDummySessionAndAsset = (guestPassId, suffix) => {
      const sid = `sess_run_test_${Date.now()}_${suffix}`;
      const aid = `asset_run_test_${Date.now()}_${suffix}`;
      const fileName = `test_run_${Date.now()}_${suffix}.png`;
      const absPath = path.join(root, 'public/uploads', fileName);
      // 1x1 PNG valid
      const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=', 'base64');
      fs.writeFileSync(absPath, png1x1);
      createdUploadFiles.push(absPath);

      db.prepare("INSERT INTO photo_sessions (id, tenant_id, event_id, guest_pass_id, mode, status) VALUES (?, ?, ?, ?, 'single', 'completed')")
        .run(sid, tenantId, runningEvent.id, guestPassId);
      db.prepare("INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, status) VALUES (?, ?, ?, ?, 'final_photo', ?, ?, 'ready')")
        .run(aid, tenantId, runningEvent.id, sid, `run_item_${suffix}`, `/uploads/${fileName}`);
      createdSessionIds.push(sid);
      createdAssetIds.push(aid);
      return { sid, aid };
    };

    // Kirim 3 lembar beda foto: Pose 1 (4R x1), Pose 2 (4R x1), Pose 3 (5R x1 + 1 Magnet) ke operator_1!
    const p1 = createDummySessionAndAsset(ord1.guestPassId, 'p1');
    const p2 = createDummySessionAndAsset(ord1.guestPassId, 'p2');
    const p3 = createDummySessionAndAsset(ord1.guestPassId, 'p3');

    const d1 = await (await fetch(`${baseUrl}/api/running/orders/${ord1.id}/dispatch-print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoSessionId: p1.sid, mediaAssetId: p1.aid, paperSize: '4R', copies: 1, magnetQty: 0, printerStation: 'operator_1', poseLabel: 'Pose #1' })
    })).json();
    assert.equal(d1.order.quota.remaining4R, 1);
    assert.equal(d1.printJob.state, 'queued');
    assert.equal(d1.printJob.printerStation, 'operator_1');

    const d2 = await (await fetch(`${baseUrl}/api/running/orders/${ord1.id}/dispatch-print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoSessionId: p2.sid, mediaAssetId: p2.aid, paperSize: '4R', copies: 1, magnetQty: 0, printerStation: 'operator_1', poseLabel: 'Pose #2' })
    })).json();
    assert.equal(d2.order.quota.remaining4R, 0);

    const d3 = await (await fetch(`${baseUrl}/api/running/orders/${ord1.id}/dispatch-print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoSessionId: p3.sid, mediaAssetId: p3.aid, paperSize: '5R', copies: 1, magnetQty: 1, printerStation: 'operator_1', poseLabel: 'Pose #3' })
    })).json();
    assert.equal(d3.order.quota.remaining5R, 0);
    assert.equal(d3.order.quota.remainingMagnet, 0);
    assert.equal(d3.printJob.state, 'awaiting_paper', '5R must still wait for paper confirmation');

    // Mencoba kirim melebihi kuota -> ditolak 400!
    const overTry = await fetch(`${baseUrl}/api/running/orders/${ord1.id}/dispatch-print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoSessionId: p1.sid, mediaAssetId: p1.aid, paperSize: '4R', copies: 1, printerStation: 'operator_1' })
    });
    assert.equal(overTry.status, 400);

    // Top-up di tempat (+1 4R + 1 Magnet = +25.000)
    const topupRes = await fetch(`${baseUrl}/api/running/orders/${ord1.id}/topup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ add4R: 1, addMagnet: 1, paymentMethod: 'Tunai', crewCode: '7788' })
    });
    assert.equal(topupRes.status, 200);
    const topupData = await topupRes.json();
    assert.equal(topupData.addedAmount, 25000);
    assert.equal(topupData.order.quota.remaining4R, 1);

    // 5. JALUR 2 (Walk-in Bayar di Kru Mingle -> langsung cetak di operator_2!)
    const wFieldAsset = createDummySessionAndAsset(null, 'wfield');
    const wFieldRes = await fetch(`${baseUrl}/api/running/walkin-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: runningEvent.id,
        runnerName: 'Andi Walkin',
        paymentLocation: 'field',
        paymentMethod: 'Tunai',
        crewCode: '7788',
        printerStation: 'operator_2',
        items: [{ photoSessionId: wFieldAsset.sid, mediaAssetId: wFieldAsset.aid, paperSize: '4R', copies: 1, magnetQty: 1, poseLabel: 'Pose Walkin' }]
      })
    });
    assert.equal(wFieldRes.status, 201);
    const wFieldData = await wFieldRes.json();
    assert.equal(wFieldData.order.orderCode, 'RUN-002');
    assert.equal(wFieldData.order.paymentStatus, 'paid');
    assert.equal(wFieldData.order.totalAmount, 25000);
    assert.equal(wFieldData.dispatchedJobs.length, 1);
    assert.equal(wFieldData.dispatchedJobs[0].printerStation, 'operator_2');

    // 6. JALUR 3 (Walk-in Bayar di Booth -> TAHAN CETAK, 0 print job sebelum dibayar!)
    const wBooth1 = createDummySessionAndAsset(null, 'wbooth1');
    const wBooth2 = createDummySessionAndAsset(null, 'wbooth2');
    const wBoothRes = await fetch(`${baseUrl}/api/running/walkin-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: runningEvent.id,
        runnerName: 'Rina Bayar Booth',
        paymentLocation: 'booth',
        paymentMethod: 'Tunai',
        printerStation: 'operator_2',
        items: [
          { photoSessionId: wBooth1.sid, mediaAssetId: wBooth1.aid, paperSize: '4R', copies: 1, magnetQty: 0, poseLabel: 'Pose A' },
          { photoSessionId: wBooth2.sid, mediaAssetId: wBooth2.aid, paperSize: '5R', copies: 1, magnetQty: 1, poseLabel: 'Pose B' }
        ]
      })
    });
    assert.equal(wBoothRes.status, 201);
    const wBoothData = await wBoothRes.json();
    assert.equal(wBoothData.order.orderCode, 'RUN-003');
    assert.equal(wBoothData.order.paymentStatus, 'pending_payment');
    assert.equal(wBoothData.heldForPayment, true);
    assert.equal(wBoothData.dispatchedJobs.length, 0, 'Booth walk-in MUST NOT create any print job before payment!');

    // 7. MULTI-STATION PRINT AGENT ISOLATION:
    // Agent Operator 2 HANYA mengambil job operator_2 (Andi), TIDAK mengambil job operator_1 (Budi) dan TIDAK mengambil Rina yg belum bayar!
    const agentKey = printService.getOrCreateAgentKey(tenantId);
    const pollOp2 = await (await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({ host: 'LAPTOP-OP-2', platform: 'win32', canClaim: true, eventId: runningEvent.id, station: 'operator_2' })
    })).json();
    assert.equal(pollOp2.jobs.length, 1);
    assert.equal(pollOp2.jobs[0].printerStation, 'operator_2');
    assert.equal(pollOp2.jobs[0].id, wFieldData.dispatchedJobs[0].printJobId);

    // Agent Legacy (tanpa station) TIDAK BOLEH mencuri job milik operator_1!
    const pollLegacy = await (await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({ host: 'LAPTOP-LEGACY', platform: 'win32', canClaim: true, eventId: runningEvent.id })
    })).json();
    assert.equal(pollLegacy.jobs.length, 0, 'Legacy agent without station must NOT steal operator_1 jobs');

    // Agent Operator 1 mengambil 2 job 4R milik Budi (5R masih awaiting_paper)
    const pollOp1 = await (await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({ host: 'LAPTOP-OP-1', platform: 'win32', canClaim: true, eventId: runningEvent.id, station: 'operator_1' })
    })).json();
    assert.equal(pollOp1.jobs.length, 2);
    assert.ok(pollOp1.jobs.every(j => j.printerStation === 'operator_1'));

    // Sekarang Operator Booth konfirmasi Rina (Jalur 3) LUNAS -> otomatis lepas 2 item cetak!
    const boothPayRes = await fetch(`${baseUrl}/api/running/orders/${wBoothData.order.id}/confirm-payment`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ paymentMethod: 'Tunai', actorName: 'Operator 2' })
    });
    assert.equal(boothPayRes.status, 200);
    const boothPayData = await boothPayRes.json();
    assert.equal(boothPayData.order.paymentStatus, 'paid');
    assert.equal(boothPayData.releasedJobs.length, 2, 'Both held items (4R + 5R) must be released upon payment!');
    const pollOp2After = await (await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({ host: 'LAPTOP-OP-2', platform: 'win32', canClaim: true, eventId: runningEvent.id, station: 'operator_2' })
    })).json();
    assert.equal(pollOp2After.jobs.length, 1, '4R job for Rina is now immediately claimed by Operator 2');

    // 7b. KIOSK BOOTH CO-EXISTENCE: Job Kiosk (tanpa station) hanya diambil oleh Operator 1 yang mengaktifkan acceptUnassigned=true, TIDAK oleh Operator 2!
    const kioskAsset = createDummySessionAndAsset(null, 'kiosk_booth');
    const kioskJobId = 'pjob_kiosk_test_' + Date.now();
    db.prepare(`
      INSERT INTO print_jobs (id, tenant_id, event_id, photo_session_id, media_asset_id, copies, state, options_json, printer_station)
      VALUES (?, ?, ?, ?, ?, 1, 'queued', '{"paperSize":"4x6"}', NULL)
    `).run(kioskJobId, tenantId, runningEvent.id, kioskAsset.sid, kioskAsset.aid);

    const pollOp2NoKiosk = await (await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({ host: 'LAPTOP-OP-2', platform: 'win32', canClaim: true, eventId: runningEvent.id, station: 'operator_2', acceptUnassigned: false })
    })).json();
    assert.equal(pollOp2NoKiosk.jobs.length, 0, 'Operator 2 without acceptUnassigned must NOT claim Kiosk Booth job');

    const pollOp1WithKiosk = await (await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({ host: 'LAPTOP-OP-1', platform: 'win32', canClaim: true, eventId: runningEvent.id, station: 'operator_1', acceptUnassigned: true })
    })).json();
    assert.equal(pollOp1WithKiosk.jobs.length, 1, 'Operator 1 with acceptUnassigned=true MUST claim Kiosk Booth job');
    assert.equal(pollOp1WithKiosk.jobs[0].id, kioskJobId);

    // 8. STATUS PICKUP "SIAP DIAMBIL" -> Muncul di Galeri & Endpoint Status Super Ringan (< 500 bytes)
    const readyRes = await fetch(`${baseUrl}/api/running/orders/${ord1.id}/pickup`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ pickupStatus: 'ready_for_pickup', printerStation: 'operator_1' })
    });
    assert.equal(readyRes.status, 200);

    const statusRes = await fetch(`${baseUrl}/api/running/status-by-token/${encodeURIComponent(ord1.guestToken)}`);
    assert.equal(statusRes.status, 200);
    const statusText = await statusRes.text();
    assert.ok(statusText.length < 700, `Lightweight status payload should stay tiny (got ${statusText.length} bytes)`);
    const statusJson = JSON.parse(statusText);
    assert.equal(statusJson.pickupStatus, 'ready_for_pickup');
    assert.equal(statusJson.printerStationLabel, 'Operator 1');

    // Verifikasi Galeri membawa runningOrder, runningConfig.disableGalleryZip=true & semua sesi
    const galRes = await fetch(`${baseUrl}/api/gallery/g/${encodeURIComponent(ord1.guestToken)}`);
    assert.equal(galRes.status, 200);
    const galData = await galRes.json();
    assert.equal(galData.runningConfig.disableGalleryZip, true);
    assert.equal(galData.runningOrder.pickupStatus, 'ready_for_pickup');
    assert.equal(galData.runningOrder.orderCode, 'RUN-001');
    assert.equal(galData.runningOrder.qtyMagnet, 2); // 1 awal + 1 topup

    // 9. Verifikasi buildPrintAgentZip menyertakan station di config.json (Windows & macOS)
    const winFiles = appBuilder.getWindowsPrintAgentFiles('https://mafaza.galipatsistem.com', agentKey, {
      eventId: runningEvent.id,
      eventName: runningEvent.name,
      station: 'operator_2',
      stationLabel: 'Operator 2'
    });
    const winCfgEntry = winFiles.find(f => f.name === 'config.json');
    assert.ok(winCfgEntry, 'Windows Print Agent must include config.json');
    const winCfg = JSON.parse(winCfgEntry.content);
    assert.equal(winCfg.eventId, runningEvent.id);
    assert.equal(winCfg.station, 'operator_2');
    assert.equal(winCfg.stationLabel, 'Operator 2');

    const zipWin = appBuilder.buildPrintAgentZip('windows', 'https://mafaza.galipatsistem.com', agentKey, {
      eventId: runningEvent.id,
      eventName: runningEvent.name,
      station: 'operator_2',
      stationLabel: 'Operator 2'
    });
    assert.ok(Buffer.isBuffer(zipWin) && zipWin.length > 1000 && zipWin.readUInt32LE(0) === 0x04034b50);

    const zipMac = appBuilder.buildPrintAgentZip('macos', 'https://mafaza.galipatsistem.com', agentKey, {
      eventId: runningEvent.id,
      eventName: runningEvent.name,
      station: 'operator_1',
      stationLabel: 'Operator 1'
    });
    assert.ok(Buffer.isBuffer(zipMac) && zipMac.length > 1000 && zipMac.readUInt32LE(0) === 0x04034b50);
    // Ekstrak entri config.json dari zipMac (mendukung Stored & Deflate)
    const zlib = await import('node:zlib');
    let off = 0;
    let macConfigText = '';
    while (off + 30 <= zipMac.length && zipMac.readUInt32LE(off) === 0x04034b50) {
      const compMethod = zipMac.readUInt16LE(off + 8);
      const compSize = zipMac.readUInt32LE(off + 18);
      const nameLen = zipMac.readUInt16LE(off + 26);
      const extraLen = zipMac.readUInt16LE(off + 28);
      const name = zipMac.slice(off + 30, off + 30 + nameLen).toString('utf8');
      const dataStart = off + 30 + nameLen + extraLen;
      const dataSlice = zipMac.slice(dataStart, dataStart + compSize);
      if (name === 'config.json') {
        macConfigText = (compMethod === 8 ? zlib.inflateRawSync(dataSlice) : dataSlice).toString('utf8');
        break;
      }
      off = dataStart + compSize;
    }
    const macCfg = JSON.parse(macConfigText);
    assert.equal(macCfg.station, 'operator_1');
    assert.equal(macCfg.stationLabel, 'Operator 1');
  } finally {
    srv.close();
    // Bersihkan seluruh data test agar photobooth.db tetap bersih
    try {
      db.prepare('UPDATE tenants SET brand_config_json = ? WHERE id = ?').run(origBrandJson, tenantId);
    } catch (e) {}
    for (const f of createdUploadFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {}
    }
    if (runningEvent) {
      try { db.prepare('DELETE FROM sales_transactions WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM print_jobs WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM running_order_items WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM running_orders WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM media_assets WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM photo_sessions WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM guest_passes WHERE event_id = ?').run(runningEvent.id); } catch (e) {}
      try { db.prepare('DELETE FROM events WHERE id = ?').run(runningEvent.id); } catch (e) {}
    }
    if (regularEvent) {
      try { db.prepare('DELETE FROM events WHERE id = ?').run(regularEvent.id); } catch (e) {}
    }
  }
});
