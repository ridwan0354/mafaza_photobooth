import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import vm from 'node:vm';
import express from 'express';

import { initDatabase, db } from '../src/db/database.js';
import { apiRouter } from '../src/routes/api.js';
import { getGuestGalleryData, getEventGalleryData, getEventAvailableTemplates, createGuestPassRecordSync } from '../src/services/qr.js';

initDatabase();

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('Backend AR target (.mind) cache endpoint, gallery exposure, ZIP exclusion & stale invalidation work end-to-end', async () => {
  const { server, baseUrl } = await createTestServer();
  const uploadDir = path.join(process.cwd(), 'public/uploads');
  const suffix = crypto.randomBytes(4).toString('hex');
  const sessionId = `sess_ar_test_${suffix}`;
  const createdFiles = [];

  try {
    const ev = db.prepare('SELECT id, tenant_id FROM events ORDER BY created_at DESC LIMIT 1').get();
    assert.ok(ev, 'Seed event should exist');

    const pass = createGuestPassRecordSync(ev.tenant_id, ev.id, 'booth_test');
    db.prepare(`
      INSERT INTO photo_sessions (id, tenant_id, event_id, guest_pass_id, mode, status)
      VALUES (?, ?, ?, ?, 'strip', 'completed')
    `).run(sessionId, ev.tenant_id, ev.id, pass.id);

    // Create a minimal valid JPEG final_photo for the session
    const photoFile = `test_ar_photo_${suffix}.jpg`;
    const photoAbs = path.join(uploadDir, photoFile);
    const fakeJpg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9]);
    fs.writeFileSync(photoAbs, fakeJpg);
    createdFiles.push(photoAbs);

    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', ?, ?, 'ready')
    `).run(`asset_ar_fp_${suffix}`, ev.tenant_id, ev.id, sessionId, `/uploads/${photoFile}`, fakeJpg.length);

    // 1. Before upload, GET ar-target should return 404
    const getBefore = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`);
    assert.equal(getBefore.status, 404);

    // 2. Reject tiny invalid .mind payload (< 64 bytes)
    const badForm = new FormData();
    badForm.append('arTarget', new Blob([Buffer.alloc(16, 1)], { type: 'application/octet-stream' }), 'bad.mind');
    const badRes = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`, { method: 'POST', body: badForm });
    assert.equal(badRes.status, 400);

    // 3. Upload valid .mind payload
    const mindBytes = Buffer.alloc(512, 0x4D);
    const okForm = new FormData();
    okForm.append('arTarget', new Blob([mindBytes], { type: 'application/octet-stream' }), `target_${sessionId}.mind`);
    const postRes = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`, { method: 'POST', body: okForm });
    assert.equal(postRes.status, 200);
    const postJson = await postRes.json();
    assert.equal(postJson.success, true);
    assert.equal(postJson.cached, false);
    assert.match(postJson.arTargetUrl, /^\/uploads\/.+\.mind$/);
    const firstMindAbs = path.join(uploadDir, path.basename(postJson.arTargetUrl));
    createdFiles.push(firstMindAbs);
    assert.equal(fs.existsSync(firstMindAbs), true);

    // 4. Second POST without force should return cached=true with same URL
    const dupForm = new FormData();
    dupForm.append('arTarget', new Blob([Buffer.alloc(512, 0x4E)], { type: 'application/octet-stream' }), `dup_${sessionId}.mind`);
    const dupRes = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`, { method: 'POST', body: dupForm });
    assert.equal(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.cached, true);
    assert.equal(dupJson.arTargetUrl, postJson.arTargetUrl);

    // 5. GET ar-target now returns 200 with URL
    const getAfter = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`);
    assert.equal(getAfter.status, 200);
    const getJson = await getAfter.json();
    assert.equal(getJson.arTargetUrl, postJson.arTargetUrl);

    // 6. Guest gallery & Event gallery expose arTargetUrl cleanly and exclude ar_target from media array
    const guestData = getGuestGalleryData(pass.token_plain);
    assert.ok(guestData && guestData.sessions.length === 1);
    assert.equal(guestData.sessions[0].arTargetUrl, postJson.arTargetUrl);
    assert.equal(guestData.sessions[0].media.some((m) => m.type === 'ar_target'), false);

    const eventData = getEventGalleryData(ev.id, { page: 1, limit: 50 });
    const evSess = eventData.sessions.find((s) => s.id === sessionId);
    assert.ok(evSess, 'Session should appear in event gallery');
    assert.equal(evSess.arTargetUrl, postJson.arTargetUrl);
    assert.equal(evSess.media.some((m) => m.type === 'ar_target'), false);

    // 7. Session ZIP archive must NOT include .mind files
    const zipRes = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/zip`);
    assert.equal(zipRes.status, 200);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.includes('.mind'), false, 'ZIP archive must exclude .mind technical files');

    // 8. Force replace works and removes old .mind file
    const forceForm = new FormData();
    forceForm.append('arTarget', new Blob([Buffer.alloc(600, 0x50)], { type: 'application/octet-stream' }), `force_${sessionId}.mind`);
    const forceRes = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target?force=1`, { method: 'POST', body: forceForm });
    assert.equal(forceRes.status, 200);
    const forceJson = await forceRes.json();
    assert.equal(forceJson.cached, false);
    assert.notEqual(forceJson.arTargetUrl, postJson.arTargetUrl);
    const secondMindAbs = path.join(uploadDir, path.basename(forceJson.arTargetUrl));
    createdFiles.push(secondMindAbs);
    assert.equal(fs.existsSync(secondMindAbs), true);

    // 9. Legacy mind_v1 rows are treated as stale and auto-upgrade to mind_v2
    db.prepare("UPDATE media_assets SET variant = 'mind_v1' WHERE photo_session_id = ? AND type = 'ar_target'").run(sessionId);
    const getLegacy = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`);
    assert.equal(getLegacy.status, 404, 'Legacy mind_v1 target should trigger one-time upgrade to mind_v2');
    const upForm = new FormData();
    upForm.append('arTarget', new Blob([Buffer.alloc(700, 0x51)], { type: 'application/octet-stream' }), `upgrade_${sessionId}.mind`);
    const upRes = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`, { method: 'POST', body: upForm });
    assert.equal(upRes.status, 200);
    const upJson = await upRes.json();
    assert.equal(upJson.cached, false, 'POST should upgrade legacy mind_v1 into mind_v2 without requiring ?force=1');
    createdFiles.push(path.join(uploadDir, path.basename(upJson.arTargetUrl)));
    const getUpgraded = await fetch(`${baseUrl}/api/gallery/s/${sessionId}/ar-target`);
    assert.equal(getUpgraded.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    db.prepare('DELETE FROM media_assets WHERE photo_session_id = ?').run(sessionId);
    db.prepare('DELETE FROM photo_sessions WHERE id = ?').run(sessionId);
    db.prepare("DELETE FROM guest_passes WHERE issued_via = 'booth_test' AND id NOT IN (SELECT COALESCE(guest_pass_id,'') FROM photo_sessions)").run();
    for (const f of createdFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {}
    }
  }
});

test('AR Living Print frontend modules, Customer-Friendly Gallery UX, Kiosk QR & Landing Page Showcase are wired cleanly', () => {
  const root = process.cwd();
  const arJs = fs.readFileSync(path.join(root, 'public/js/ar-living-print.js'), 'utf8');
  const galleryHtml = fs.readFileSync(path.join(root, 'public/gallery.html'), 'utf8');
  const kioskHtml = fs.readFileSync(path.join(root, 'public/kiosk.html'), 'utf8');
  const kioskJs = fs.readFileSync(path.join(root, 'public/js/kiosk.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const swJs = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');

  // AR Engine capabilities: MindAR compiler, Three.js CanvasTexture, Record + Share, Motion fallback, Cross-event Auto-QR
  assert.match(arJs, /window\.MafazaArLivingPrint\s*=/);
  assert.match(arJs, /compileTargetFromImageSource/);
  assert.match(arJs, /MindARThree/);
  assert.match(arJs, /CanvasTexture/);
  assert.match(arJs, /MediaRecorder/);
  assert.match(arJs, /arBtnShareRec/);
  assert.match(arJs, /Magic Living Motion fallback/);
  assert.match(arJs, /parseMafazaGalleryTokenFromQr/);
  assert.match(arJs, /startCrossEventQrScanner/);
  assert.match(arJs, /startMindArWithHdCamera/);
  assert.match(arJs, /@undecaf\/zbar-wasm/);
  assert.match(arJs, /destination-out/);
  assert.match(arJs, /applyFrameCutoutMask/);
  assert.match(arJs, /function prewarm\(/);
  assert.match(arJs, /activateSessionVideos/);
  assert.doesNotMatch(arJs, /arBtnSwitchTarget|arSwitchSheet|Scan Foto Cetak Lain/);

  // Gallery UX: importmap, prominent labeled AR CTA, 3-step quick guide, 1-tap Live Video autoplay
  assert.match(galleryHtml, /type="importmap"/);
  assert.match(galleryHtml, /ar-living-print\.js/);
  assert.match(galleryHtml, /btn-ar-magic/);
  assert.match(galleryHtml, /Hidupkan Foto Cetak \(AR\)/);
  assert.match(galleryHtml, /galleryQuickGuideCard/);
  assert.match(galleryHtml, /launchSessionAr/);

  // Kiosk QR & background pre-compile
  assert.match(kioskHtml, /ar-living-print\.js/);
  assert.match(kioskHtml, /Print Bergerak/);
  assert.match(kioskJs, /precompileAndCacheArTarget/);

  // Landing Page showcase & FAQ
  assert.match(indexHtml, /id="ar-print-bergerak"/);
  assert.match(indexHtml, /toggleLandingArDemo/);
  assert.match(indexHtml, /Print Bisa Bergerak \(AR\)/);

  // Service Worker pre-caches AR module
  assert.match(swJs, /\/js\/ar-living-print\.js/);
  assert.match(swJs, /\/js\/gallery-frame-editor\.js/);

  // Gallery Frame & Photo Customizer Studio wiring
  const gfeJs = fs.readFileSync(path.join(root, 'public/js/gallery-frame-editor.js'), 'utf8');
  assert.match(gfeJs, /window\.MafazaGalleryFrameEditor\s*=/);
  assert.match(gfeJs, /prepareTemplateCanvas/);
  assert.match(gfeJs, /gfeBtnPickLocal/);
  assert.match(gfeJs, /gfeBtnShare/);
  assert.match(gfeJs, /gfeBtnDownload/);
  assert.match(galleryHtml, /gallery-frame-editor\.js/);
  assert.match(galleryHtml, /openSessionFrameEditor/);
  assert.match(galleryHtml, /applyCustomFrameToSessionCard/);
  assert.match(galleryHtml, /resetCustomSessionFrame/);
  assert.match(galleryHtml, /btn-frame-customizer/);
});

test('Guest Gallery eventTemplates strictly scopes frames per event without cross-event leakage', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const evA = `event_gfe_a_${suffix}`;
  const evB = `event_gfe_b_${suffix}`;
  const tplA1 = `tpl_gfe_a1_${suffix}`;
  const tplA2 = `tpl_gfe_a2_${suffix}`;
  const tplB1 = `tpl_gfe_b1_${suffix}`;
  const tvA1 = `tv_gfe_a1_${suffix}`;
  const tvA2 = `tv_gfe_a2_${suffix}`;
  const tvB1 = `tv_gfe_b1_${suffix}`;
  const tenant = db.prepare('SELECT id FROM tenants LIMIT 1').get();
  assert.ok(tenant, 'Seed tenant should exist');

  try {
    db.prepare(`
      INSERT INTO events (id, tenant_id, name, starts_at, ends_at, status)
      VALUES (?, ?, 'Event Frame A', datetime('now'), datetime('now', '+1 day'), 'active'),
             (?, ?, 'Event Frame B', datetime('now'), datetime('now', '+1 day'), 'active')
    `).run(evA, tenant.id, evB, tenant.id);

    db.prepare(`
      INSERT INTO templates (id, tenant_id, event_id, name, status, width, height, orientation, paper_size, chroma_key, current_version_id)
      VALUES (?, ?, ?, 'Wedding Gold Portrait', 'published', 1200, 1800, 'portrait', '4R', 1, ?),
             (?, ?, ?, 'Wedding Classic Strip', 'published', 600, 1800, 'strip', '2x6', 1, ?),
             (?, ?, ?, 'Private Event B Frame', 'published', 1200, 1800, 'portrait', '4R', 1, ?)
    `).run(tplA1, tenant.id, evA, tvA1, tplA2, tenant.id, evA, tvA2, tplB1, tenant.id, evB, tvB1);

    db.prepare(`
      INSERT INTO template_versions (id, template_id, image_storage_key, slots_json)
      VALUES (?, ?, '/assets/templates/single-green-template.svg', '[{"id":"s1","pose_index":1,"x":100,"y":200,"width":1000,"height":1200}]'),
             (?, ?, '/assets/templates/strip-green-template.svg', '[{"id":"s1","pose_index":1,"x":40,"y":60,"width":520,"height":480},{"id":"s2","pose_index":2,"x":40,"y":580,"width":520,"height":480}]'),
             (?, ?, '/assets/templates/single-green-template.svg', '[{"id":"s1","pose_index":1,"x":100,"y":200,"width":1000,"height":1200}]')
    `).run(tvA1, tplA1, tvA2, tplA2, tvB1, tplB1);

    const passA = createGuestPassRecordSync(tenant.id, evA, 'booth_test');
    const dataA = getGuestGalleryData(passA.token_plain);
    assert.ok(dataA, 'Guest gallery for Event A should resolve');
    const idsA = (dataA.eventTemplates || []).map((t) => t.id);
    assert.ok(idsA.includes(tplA1), 'Event A gallery should include Event A frame 1');
    assert.ok(idsA.includes(tplA2), 'Event A gallery should include Event A frame 2');
    assert.equal(idsA.includes(tplB1), false, 'Event A gallery MUST NOT leak Event B frames');

    const tplsB = getEventAvailableTemplates(evB, tenant.id);
    assert.deepEqual(tplsB.map((t) => t.id), [tplB1]);
  } finally {
    db.prepare('DELETE FROM guest_passes WHERE event_id IN (?, ?)').run(evA, evB);
    db.prepare('DELETE FROM template_versions WHERE template_id IN (?, ?, ?)').run(tplA1, tplA2, tplB1);
    db.prepare('DELETE FROM templates WHERE id IN (?, ?, ?)').run(tplA1, tplA2, tplB1);
    db.prepare('DELETE FROM events WHERE id IN (?, ?)').run(evA, evB);
  }
});

test('AR cross-event QR auto-detector parses Mafaza print QRs accurately and builds Event B AR options', () => {
  const arJs = fs.readFileSync(path.join(process.cwd(), 'public/js/ar-living-print.js'), 'utf8');
  const sandbox = {
    window: { location: { hostname: 'mafaza.galipatsistem.com' }, devicePixelRatio: 3 },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', hardwareConcurrency: 6 },
    URL,
    console
  };
  vm.runInNewContext(arJs, sandbox);
  const { parseMafazaGalleryTokenFromQr, buildArOptionsFromGalleryPayload, buildHdCameraConstraints, resolveOrientationMatchedTemplate } = sandbox.window.MafazaArLivingPrint;

  // Portrait photo with mismatched landscape session template must auto-select portrait event template
  const tplLandscape = { id: 'tpl_ls', name: 'Funderland Landscape', width: 1800, height: 1200, orientation: 'landscape', imageUrl: '/uploads/ls.png', slots: [] };
  const tplPortrait = { id: 'tpl_pt', name: 'Funderland Portrait', width: 1200, height: 1800, orientation: 'portrait', imageUrl: '/uploads/pt.png', slots: [] };
  const matchedPortrait = resolveOrientationMatchedTemplate(tplLandscape, [tplLandscape, tplPortrait], 1200, 1800);
  assert.equal(matchedPortrait && matchedPortrait.id, 'tpl_pt', 'Portrait stillImg must pick portrait frame instead of landscape frame');
  const matchedLandscape = resolveOrientationMatchedTemplate(tplPortrait, [tplLandscape, tplPortrait], 1800, 1200);
  assert.equal(matchedLandscape && matchedLandscape.id, 'tpl_ls', 'Landscape stillImg must pick landscape frame instead of portrait frame');

  // HD Camera constraint cascade targets MindAR's 720p sweet spot (minSide<=720 keeps cropSize=256 fast!)
  const hdList = buildHdCameraConstraints({ audio: false, video: { facingMode: 'environment' } });
  assert.equal(hdList.length, 2);
  assert.equal(hdList[0].video.width.ideal, 1280);
  assert.equal(hdList[0].video.height.ideal, 720);
  assert.equal(hdList[0].video.width.min, undefined, 'Must not use min to prevent OverconstrainedError on portrait phones');
  assert.equal(hdList[0].video.width.max, undefined, 'Must not use max to prevent OverconstrainedError retry delay on Android');

  assert.equal(typeof parseMafazaGalleryTokenFromQr, 'function');
  assert.equal(typeof buildArOptionsFromGalleryPayload, 'function');

  // Valid Mafaza guest/session QRs across events
  assert.deepEqual(
    { ...parseMafazaGalleryTokenFromQr('https://mafaza.galipatsistem.com/gallery/g/gst_a1b2c3d4e5f60718', 'mafaza.galipatsistem.com') },
    { token: 'gst_a1b2c3d4e5f60718', kind: 'guest' }
  );
  assert.deepEqual(
    { ...parseMafazaGalleryTokenFromQr('/gallery/s/sess_event_b_99', 'mafaza.galipatsistem.com') },
    { token: 'sess_event_b_99', kind: 'session' }
  );
  assert.deepEqual(
    { ...parseMafazaGalleryTokenFromQr('https://mafaza.galipatsistem.com/gallery.html?token=gst_ff00112233445566', 'mafaza.galipatsistem.com') },
    { token: 'gst_ff00112233445566', kind: 'guest' }
  );

  // Event-wide QR & external non-Mafaza QRs must be ignored
  assert.equal(parseMafazaGalleryTokenFromQr('https://mafaza.galipatsistem.com/gallery/e/event_glowpark_01', 'mafaza.galipatsistem.com'), null);
  assert.equal(parseMafazaGalleryTokenFromQr('https://instagram.com/mafaza.moments', 'mafaza.galipatsistem.com'), null);
  assert.equal(parseMafazaGalleryTokenFromQr('00020101021126610014ID.CO.QRIS', 'mafaza.galipatsistem.com'), null);

  // Building AR options from Event B gallery payload preserves Event B frame, video & target
  const payloadEventB = {
    guestPass: {
      token: 'gst_event_b_1234',
      eventId: 'event_funderland',
      eventName: 'Funderland Indonesia',
      template: { id: 'tpl_funderland', imageUrl: '/uploads/funderland_frame.png', width: 1800, height: 1200, slots: [] }
    },
    sessions: [{
      id: 'sess_funderland_01',
      arTargetUrl: '/uploads/target_funderland_01.mind',
      template: { id: 'tpl_funderland', imageUrl: '/uploads/funderland_frame.png', width: 1800, height: 1200, slots: [{ id: 's1', pose_index: 1, x: 100, y: 100, width: 1600, height: 1000 }] },
      media: [
        { type: 'final_photo', variant: 'print_hires', filePath: '/uploads/funderland_final.jpg' },
        { type: 'raw_capture', variant: 'pose_1', filePath: '/uploads/funderland_pose1.jpg' },
        { type: 'live_clip', variant: 'pose_1', filePath: '/uploads/funderland_live1.mp4' }
      ]
    }]
  };

  const nextOpts = buildArOptionsFromGalleryPayload(payloadEventB, 'gst_event_b_1234', { eventName: 'GlowPark Indonesia' });
  assert.ok(nextOpts);
  assert.equal(nextOpts.sessionId, 'sess_funderland_01');
  assert.equal(nextOpts.eventName, 'Funderland Indonesia');
  assert.equal(nextOpts.stillSrc, '/uploads/funderland_final.jpg');
  assert.equal(nextOpts.arTargetUrl, '/uploads/target_funderland_01.mind');
  assert.equal(nextOpts.mainLiveVideoSrc, '/uploads/funderland_live1.mp4');
  assert.equal(nextOpts.liveClips.length, 1);
  assert.equal(nextOpts.poseImages[0], '/uploads/funderland_pose1.jpg');
  assert.equal(nextOpts.activeQrToken, 'gst_event_b_1234');
  assert.equal(nextOpts.switchedFromQr, true);
});

test('Gallery returns latest reframed Portrait final_photo ahead of older Landscape print_hires while keeping numeric pose order', () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const sessionId = `sess_reframe_orient_${suffix}`;
  const ev = db.prepare('SELECT id, tenant_id FROM events ORDER BY created_at DESC LIMIT 1').get();
  assert.ok(ev, 'Seed event should exist');
  const pass = createGuestPassRecordSync(ev.tenant_id, ev.id, 'booth_test');

  try {
    db.prepare(`
      INSERT INTO photo_sessions (id, tenant_id, event_id, guest_pass_id, mode, status)
      VALUES (?, ?, ?, ?, 'portrait', 'completed')
    `).run(sessionId, ev.tenant_id, ev.id, pass.id);

    // 1. Original landscape print_hires
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', '/uploads/old_landscape.jpg', 1000, 'ready')
    `).run(`ma_ls_${suffix}`, ev.tenant_id, ev.id, sessionId);

    // 2. First custom_reframe (landscape)
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', 'custom_reframe', '/uploads/reframe_1_landscape.jpg', 1000, 'ready')
    `).run(`ma_rf1_${suffix}`, ev.tenant_id, ev.id, sessionId);

    // 3. Latest custom_reframe (portrait!)
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', 'custom_reframe', '/uploads/reframe_2_portrait.jpg', 1000, 'ready')
    `).run(`ma_rf2_${suffix}`, ev.tenant_id, ev.id, sessionId);

    // 4. Raw poses including pose_10 to verify numeric ordering remains intact
    for (const v of ['pose_10', 'pose_2', 'pose_1']) {
      db.prepare(`
        INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
        VALUES (?, ?, ?, ?, 'raw_capture', ?, ?, 1000, 'ready')
      `).run(`ma_${v}_${suffix}`, ev.tenant_id, ev.id, sessionId, v, `/uploads/${v}.jpg`);
    }

    const guestData = getGuestGalleryData(pass.token_plain);
    assert.ok(guestData && guestData.sessions.length === 1);
    const media = guestData.sessions[0].media;
    const firstFinal = media.find((m) => m.type === 'final_photo');
    assert.equal(firstFinal.filePath, '/uploads/reframe_2_portrait.jpg', 'Latest custom_reframe portrait must be primary final_photo');
    const rawVariants = media.filter((m) => m.type === 'raw_capture').map((m) => m.variant);
    assert.deepEqual(rawVariants, ['pose_1', 'pose_2', 'pose_10'], 'Raw capture numeric pose ordering must stay intact');
  } finally {
    db.prepare('DELETE FROM media_assets WHERE photo_session_id = ?').run(sessionId);
    db.prepare('DELETE FROM photo_sessions WHERE id = ?').run(sessionId);
    db.prepare('DELETE FROM guest_passes WHERE id = ?').run(pass.id);
  }
});
