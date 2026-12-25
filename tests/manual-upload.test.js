import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jpeg from 'jpeg-js';
import { initDatabase, db } from '../src/db/database.js';
import { apiRouter } from '../src/routes/api.js';
import { createToken } from '../src/services/auth.js';
import * as eventService from '../src/services/event.js';

initDatabase();

function makeTinyJpegBlob(w = 64, h = 48, rgb = [230, 120, 107]) {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  }
  const encoded = jpeg.encode({ width: w, height: h, data }, 82);
  return new Blob([encoded.data], { type: 'image/jpeg' });
}

test('Admin Manual Upload (1 Session): Frontend wiring, multi-pose upload, Foto menu integration, Special Gallery reframe (save + print) & scoped admin isolation', async () => {
  const root = process.cwd();

  // 1. Cek wiring UI & Service Worker
  const adminHtml = fs.readFileSync(path.join(root, 'public/admin.html'), 'utf8');
  assert.match(adminHtml, /id="navBtnManualUpload"/);
  assert.match(adminHtml, /id="tab-manualupload"/);
  assert.match(adminHtml, /id="muCompressPreset"/);
  assert.match(adminHtml, /id="btnSpecialSaveOnly"/);
  assert.match(adminHtml, /admin-manual-upload\.js/);

  // Pastikan Beranda tetap index 0 dan Foto tetap index 1 di sidebar nav-btn
  const navMatches = [...adminHtml.matchAll(/<div class="nav-btn[^>]*onclick="switchTab\('([^']+)'/g)].map(m => m[1]);
  assert.equal(navMatches[0], 'overview');
  assert.equal(navMatches[1], 'photos');
  assert.equal(navMatches[2], 'manualupload');

  const swJs = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  assert.match(swJs, /\/js\/admin-manual-upload\.js/);
  assert.ok(fs.existsSync(path.join(root, 'public/js/admin-manual-upload.js')));

  // 2. Setup Express app & auth tokens
  const app = express();
  app.use((req, res, next) => { req.cookies = {}; next(); });
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  const srv = app.listen(0);
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  const tenantId = 'tenant_studiokeren_01';
  const adminToken = createToken({ userId: 'user_business_owner_01', tenantId, role: 'business_admin', email: 'owner@studiokeren.id' });

  let evA = null;
  let evB = null;
  const createdSessionIds = [];
  const createdFiles = [];

  const trackUploadFile = (relUrl) => {
    if (relUrl && relUrl.startsWith('/uploads/')) {
      const abs = path.join(root, 'public', relUrl.replace(/^\/+/, ''));
      createdFiles.push(abs);
      const thumb = path.join(root, 'public', 'uploads', '_thumbs', `${path.basename(relUrl)}.thumb.jpg`);
      createdFiles.push(thumb);
    }
  };

  try {
    evA = eventService.createEvent(tenantId, { name: 'Manual Upload Test Event A', eventDate: '2026-12-26' });
    evB = eventService.createEvent(tenantId, { name: 'Manual Upload Test Event B', eventDate: '2026-12-26' });

    const anyTpl = db.prepare('SELECT id FROM templates WHERE tenant_id = ? LIMIT 1').get(tenantId);

    // 3. Upload 3 foto (tanpa frame) sebagai 1 sesi manual
    const form1 = new FormData();
    form1.append('eventId', evA.id);
    form1.append('createGuestQr', 'true');
    form1.append('captures', makeTinyJpegBlob(80, 60, [240, 100, 90]), 'pose_a.jpg');
    form1.append('captures', makeTinyJpegBlob(80, 60, [90, 180, 140]), 'pose_b.jpg');
    form1.append('captures', makeTinyJpegBlob(80, 60, [80, 120, 210]), 'pose_c.jpg');

    const res1 = await fetch(`${baseUrl}/api/photos/manual-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form1
    });
    assert.equal(res1.status, 200, 'Upload manual 3 pose harus sukses 200');
    const data1 = await res1.json();
    assert.equal(data1.success, true);
    assert.match(data1.sessionId, /^sess_manual_/);
    assert.equal(data1.poseCount, 3);
    assert.equal(data1.poses.length, 3);
    assert.ok(data1.finalImageUrl.startsWith('/uploads/'));
    assert.ok(data1.guestToken, 'Harus otomatis membuat QR guest token');
    assert.notEqual(data1.finalImageUrl, data1.poses[0].filePath, 'final_photo harus file terpisah dari raw_capture pose_1');

    createdSessionIds.push(data1.sessionId);
    trackUploadFile(data1.finalImageUrl);
    data1.poses.forEach(p => trackUploadFile(p.filePath));

    // 4. Verifikasi langsung muncul di Menu Foto (/api/photos/recent)
    const recentRes = await fetch(`${baseUrl}/api/photos/recent?eventId=${encodeURIComponent(evA.id)}&page=1&limit=20`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(recentRes.status, 200);
    const recentData = await recentRes.json();
    const foundRecent = recentData.photos.find(p => p.session_id === data1.sessionId);
    assert.ok(foundRecent, 'Sesi upload manual harus langsung muncul di Menu Foto');
    assert.equal(foundRecent.guest_token, data1.guestToken);

    // 5. Verifikasi muncul di Galeri Khusus (/api/photos/sessions/special-gallery) dengan 3 pose mentah
    const sgRes = await fetch(`${baseUrl}/api/photos/sessions/special-gallery?eventId=${encodeURIComponent(evA.id)}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(sgRes.status, 200);
    const sgList = await sgRes.json();
    const foundSg = sgList.find(s => s.sessionId === data1.sessionId);
    assert.ok(foundSg, 'Sesi upload manual harus muncul di Galeri Khusus (pilih frame & pose)');
    assert.equal(foundSg.hasRawCaptures, true);
    assert.equal(foundSg.poseCount, 3);

    // 6. Verifikasi muncul di Riwayat Upload Manual (/api/photos/manual-sessions)
    const histRes = await fetch(`${baseUrl}/api/photos/manual-sessions?eventId=${encodeURIComponent(evA.id)}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(histRes.status, 200);
    const histList = await histRes.json();
    assert.ok(histList.some(h => h.session_id === data1.sessionId && h.pose_count === 3));

    // 7. Ganti frame & simpan ke Menu Foto tanpa print (printMode = 'save')
    const saveFrameForm = new FormData();
    saveFrameForm.append('finalImage', makeTinyJpegBlob(120, 180, [212, 167, 84]), 'reframed.jpg');
    if (anyTpl) saveFrameForm.append('templateId', anyTpl.id);
    saveFrameForm.append('printMode', 'save');

    const saveRes = await fetch(`${baseUrl}/api/photos/sessions/${encodeURIComponent(data1.sessionId)}/custom-print`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: saveFrameForm
    });
    assert.equal(saveRes.status, 200);
    const saveData = await saveRes.json();
    assert.equal(saveData.success, true);
    assert.equal(saveData.mode, 'save');
    assert.ok(saveData.finalImageUrl.startsWith('/uploads/'));
    trackUploadFile(saveData.finalImageUrl);

    // Pastikan tidak ada print job yang dibuat untuk printMode = 'save'
    const pjAfterSave = db.prepare('SELECT COUNT(*) as c FROM print_jobs WHERE photo_session_id = ?').get(data1.sessionId);
    assert.equal(pjAfterSave.c, 0);

    // Pastikan pose_1 raw_capture tetap aman di disk
    const pose1Abs = path.join(root, 'public', data1.poses[0].filePath.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(pose1Abs), 'raw_capture pose_1 wajib tetap aman di disk');

    // 8. Upload sesi kedua langsung dengan finalImage berframe + 2 captures, lalu cetak server
    const form2 = new FormData();
    form2.append('eventId', evA.id);
    if (anyTpl) form2.append('templateId', anyTpl.id);
    form2.append('finalImage', makeTinyJpegBlob(100, 150, [95, 143, 138]), 'framed_ready.jpg');
    form2.append('captures', makeTinyJpegBlob(80, 60, [200, 150, 100]), 'p1.jpg');
    form2.append('captures', makeTinyJpegBlob(80, 60, [150, 200, 100]), 'p2.jpg');

    const res2 = await fetch(`${baseUrl}/api/photos/manual-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form2
    });
    assert.equal(res2.status, 200);
    const data2 = await res2.json();
    assert.equal(data2.poseCount, 2);
    createdSessionIds.push(data2.sessionId);
    trackUploadFile(data2.finalImageUrl);
    data2.poses.forEach(p => trackUploadFile(p.filePath));

    // Cetak dari sesi manual kedua via custom-print server mode
    const printForm = new FormData();
    printForm.append('finalImage', makeTinyJpegBlob(100, 150, [95, 143, 138]), 'print_4r.jpg');
    if (anyTpl) printForm.append('templateId', anyTpl.id);
    printForm.append('paperSize', '4R');
    printForm.append('copies', '2');
    printForm.append('printMode', 'server');

    const printRes = await fetch(`${baseUrl}/api/photos/sessions/${encodeURIComponent(data2.sessionId)}/custom-print`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: printForm
    });
    assert.equal(printRes.status, 200);
    const printData = await printRes.json();
    assert.equal(printData.mode, 'server');
    assert.equal(printData.printJob.copies, 2);
    trackUploadFile(printData.finalImageUrl);

    // 9. Isolasi keamanan Admin Event Scoped (tidak boleh upload ke event lain)
    const scopedToken = createToken({
      userId: 'event_scoped_user',
      tenantId,
      role: 'event_admin',
      scopedEventId: evA.id
    });
    const badForm = new FormData();
    badForm.append('eventId', evB.id);
    badForm.append('captures', makeTinyJpegBlob(40, 40, [10, 10, 10]), 'forbidden.jpg');

    const badRes = await fetch(`${baseUrl}/api/photos/manual-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${scopedToken}` },
      body: badForm
    });
    assert.equal(badRes.status, 403, 'Event-scoped admin harus ditolak saat upload ke event lain');
  } finally {
    srv.close();
    for (const sid of createdSessionIds) {
      db.prepare('DELETE FROM print_jobs WHERE photo_session_id = ?').run(sid);
      db.prepare('DELETE FROM media_assets WHERE photo_session_id = ?').run(sid);
      const sRow = db.prepare('SELECT guest_pass_id FROM photo_sessions WHERE id = ?').get(sid);
      db.prepare('DELETE FROM photo_sessions WHERE id = ?').run(sid);
      if (sRow && sRow.guest_pass_id) {
        db.prepare('DELETE FROM guest_passes WHERE id = ?').run(sRow.guest_pass_id);
      }
    }
    if (evA && evA.id) db.prepare('DELETE FROM events WHERE id = ?').run(evA.id);
    if (evB && evB.id) db.prepare('DELETE FROM events WHERE id = ?').run(evB.id);
    for (const absPath of createdFiles) {
      try { if (fs.existsSync(absPath)) fs.unlinkSync(absPath); } catch (_) {}
    }
  }
});
