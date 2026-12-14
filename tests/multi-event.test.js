import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import { initDatabase, db } from '../src/db/database.js';
import { apiRouter } from '../src/routes/api.js';
import * as eventService from '../src/services/event.js';
import * as printService from '../src/services/print.js';
import * as appBuilder from '../src/services/appBuilder.js';

initDatabase();

test('Multi-event 2-tier auth, strict API isolation, Print Agent isolation, and Device Event Lock work end-to-end', async () => {
  const root = process.cwd();

  // Static UI / script wiring assertions
  const adminHtml = fs.readFileSync(path.join(root, 'public/admin.html'), 'utf8');
  const adminLoginHtml = fs.readFileSync(path.join(root, 'public/admin-login.html'), 'utf8');
  const kioskHtml = fs.readFileSync(path.join(root, 'public/kiosk.html'), 'utf8');
  const mingleHtml = fs.readFileSync(path.join(root, 'public/mingle.html'), 'utf8');
  const galleryViewerJs = fs.readFileSync(path.join(root, 'public/js/event-gallery-viewer.js'), 'utf8');
  const offlineStoreJs = fs.readFileSync(path.join(root, 'public/js/offline-store.js'), 'utf8');
  const kioskJs = fs.readFileSync(path.join(root, 'public/js/kiosk.js'), 'utf8');
  const mingleJs = fs.readFileSync(path.join(root, 'public/js/mingle.js'), 'utf8');
  const agentScript = fs.readFileSync(path.join(root, 'print-agent/mafaza-print-agent.mjs'), 'utf8');

  assert.match(adminHtml, /id="adminScopeBadge"/);
  assert.match(adminHtml, /id="adminEventFocusSelect"/);
  assert.match(adminHtml, /id="newEventAccessCode"/);
  assert.match(adminHtml, /id="newEventSetAsGlobalActive"/);
  assert.match(adminHtml, /id="cfgEventAccessCode"/);
  assert.match(adminHtml, /id="printerScopeBadge"/);
  assert.match(adminLoginHtml, /\/api\/admin\/login-event\//);
  assert.match(kioskHtml, /id="btnKioskDeviceEventLock"/);
  assert.match(kioskHtml, /openLocalGallery\(kiosk\.eventId/);
  assert.match(mingleHtml, /id="btnMingleDeviceEventLock"/);
  assert.match(mingleHtml, /id="btnMingleWelcomeDeviceEventLock"/);
  assert.match(mingleHtml, /openLocalGallery\(mingle\.eventId/);
  assert.match(galleryViewerJs, /window\.MafazaDeviceEventLock/);
  assert.match(galleryViewerJs, /\/api\/kiosk\/resolve-event-code/);
  assert.match(galleryViewerJs, /if \(this\.eventId && s\.eventId && s\.eventId !== this\.eventId\) continue;/);
  assert.match(offlineStoreJs, /openLocalGallery\(eventId = null, eventName = null\)/);
  assert.match(offlineStoreJs, /getPendingCount\(eventId = null\)/);
  assert.match(kioskJs, /pb_device_locked_event_id/);
  assert.match(mingleJs, /pb_device_locked_event_id/);
  assert.match(agentScript, /CONFIG\.eventId/);

  const app = express();
  app.use((req, res, next) => { req.cookies = {}; next(); });
  app.use(express.json());
  app.use('/api', apiRouter);
  const srv = app.listen(0);
  const port = srv.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const tenantId = 'tenant_studiokeren_01';
  const suffix = String(Date.now()).slice(-5);
  const codeA = `71${suffix}`;
  const codeB = `72${suffix}`;
  const masterPass = eventService.getMasterAdminPassword();

  // Verify default master password when env vars are not overriding
  if (!process.env.MASTER_ADMIN_PASSWORD && !process.env.ADMIN_PASSWORD) {
    assert.equal(masterPass, '99313354');
  }

  // Save original tenant config to restore in finally
  const originalTenantRow = db.prepare('SELECT brand_config_json FROM tenants WHERE id = ?').get(tenantId);
  let originalGlobalActiveId = null;
  try {
    originalGlobalActiveId = JSON.parse(originalTenantRow?.brand_config_json || '{}').activeEventId || null;
  } catch (e) {}

  const createdEventIds = [];
  const createdSessionIds = [];
  const createdAssetIds = [];
  const createdJobIds = [];
  const createdSaleIds = [];
  const createdProfileIds = [];

  try {
    // 1. Login as Master
    const masterLoginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: masterPass })
    });
    assert.equal(masterLoginRes.status, 200);
    const masterLogin = await masterLoginRes.json();
    assert.equal(masterLogin.success, true);
    assert.equal(masterLogin.isMaster, true);
    assert.equal(masterLogin.scopedEventId, null);
    assert.ok(masterLogin.token);
    const masterHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${masterLogin.token}`
    };

    // 2. Creating an event via HTTP MUST require a unique non-master accessCode
    const missingCodeRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ name: `No Code Event ${suffix}`, date: '2026-12-11' })
    });
    assert.equal(missingCodeRes.status, 400);

    const masterCodeAsEventRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ name: `Bad Code Event ${suffix}`, date: '2026-12-11', accessCode: masterPass })
    });
    assert.equal(masterCodeAsEventRes.status, 400);

    // Create Event A & Event B
    const createARes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ name: `Wedding Venue A ${suffix}`, date: '2026-12-11', accessCode: codeA })
    });
    assert.equal(createARes.status, 200);
    const eventA = await createARes.json();
    createdEventIds.push(eventA.id);
    assert.equal(eventA.access_code, codeA);

    // Duplicate accessCode must be rejected
    const dupCodeRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ name: `Dup Event ${suffix}`, date: '2026-12-11', accessCode: codeA })
    });
    assert.equal(dupCodeRes.status, 400);

    const createBRes = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ name: `Wedding Venue B ${suffix}`, date: '2026-12-11', accessCode: codeB })
    });
    assert.equal(createBRes.status, 200);
    const eventB = await createBRes.json();
    createdEventIds.push(eventB.id);
    assert.equal(eventB.access_code, codeB);

    // Verify creating Event A & B did NOT change global active event
    const curGlobalRes = await fetch(`${baseUrl}/api/events/active/current`);
    assert.equal(curGlobalRes.status, 200);
    const curGlobal = await curGlobalRes.json();
    assert.equal(curGlobal.globalActiveEventId, originalGlobalActiveId || curGlobal.globalActiveEventId);
    assert.notEqual(curGlobal.globalActiveEventId, eventB.id);

    // Verify public event endpoint NEVER leaks access_code
    const pubEvBRes = await fetch(`${baseUrl}/api/events/${eventB.id}`);
    assert.equal(pubEvBRes.status, 200);
    const pubEvB = await pubEvBRes.json();
    assert.equal(pubEvB.access_code, undefined);

    // Verify public login-event metadata endpoint works without leaking secret code
    const loginMetaRes = await fetch(`${baseUrl}/api/admin/login-event/${eventB.id}`);
    assert.equal(loginMetaRes.status, 200);
    const loginMeta = await loginMetaRes.json();
    assert.equal(loginMeta.id, eventB.id);
    assert.equal(loginMeta.name, eventB.name);
    assert.equal(loginMeta.hasAccessCode, true);
    assert.equal(loginMeta.access_code, undefined);

    // 3. Login with Event B secret code (generic /admin AND event-specific link)
    const evBLoginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: codeB })
    });
    assert.equal(evBLoginRes.status, 200);
    const evBLogin = await evBLoginRes.json();
    assert.equal(evBLogin.isMaster, false);
    assert.equal(evBLogin.scopedEventId, eventB.id);
    assert.equal(evBLogin.scopedEventName, eventB.name);
    const eventBHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${evBLogin.token}`
    };

    // Wrong event code on Event B's specific admin link MUST be rejected (401)
    const mismatchLoginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: codeA, eventId: eventB.id })
    });
    assert.equal(mismatchLoginRes.status, 401);

    // Master code on Event B's specific admin link succeeds with isMaster=true & focusEventId=eventB.id
    const masterOnLinkRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: masterPass, eventId: eventB.id })
    });
    assert.equal(masterOnLinkRes.status, 200);
    const masterOnLink = await masterOnLinkRes.json();
    assert.equal(masterOnLink.isMaster, true);
    assert.equal(masterOnLink.focusEventId, eventB.id);

    // Check session scope endpoint
    const sessBRes = await fetch(`${baseUrl}/api/admin/check-session`, { headers: eventBHeaders });
    assert.equal(sessBRes.status, 200);
    const sessB = await sessBRes.json();
    assert.equal(sessB.isMaster, false);
    assert.equal(sessB.scopedEventId, eventB.id);

    // 4. Server-side Admin Isolation for Event B Crew
    const evBListRes = await fetch(`${baseUrl}/api/events`, { headers: eventBHeaders });
    assert.equal(evBListRes.status, 200);
    const evBList = await evBListRes.json();
    assert.equal(evBList.length, 1);
    assert.equal(evBList[0].id, eventB.id);

    // Master-only endpoints must return 403 for Event B Crew
    assert.equal((await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: eventBHeaders,
      body: JSON.stringify({ name: 'Unauthorized Event', accessCode: `73${suffix}` })
    })).status, 403);

    assert.equal((await fetch(`${baseUrl}/api/events/active/set`, {
      method: 'POST',
      headers: eventBHeaders,
      body: JSON.stringify({ eventId: eventB.id })
    })).status, 403);

    assert.equal((await fetch(`${baseUrl}/api/photos/clear-event`, {
      method: 'POST',
      headers: eventBHeaders,
      body: JSON.stringify({ eventId: eventB.id })
    })).status, 403);

    assert.equal((await fetch(`${baseUrl}/api/print-agent/regenerate`, {
      method: 'POST',
      headers: eventBHeaders
    })).status, 403);

    assert.equal((await fetch(`${baseUrl}/api/events/${eventA.id}`, {
      method: 'PATCH',
      headers: eventBHeaders,
      body: JSON.stringify({ name: 'Hijacked' })
    })).status, 403);

    assert.equal((await fetch(`${baseUrl}/api/events/${eventA.id}/analytics`, { headers: eventBHeaders })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/events/${eventB.id}/analytics`, { headers: eventBHeaders })).status, 200);

    // Event B Crew cannot change their own access code via PATCH, though normal config update works
    const patchOwnRes = await fetch(`${baseUrl}/api/events/${eventB.id}`, {
      method: 'PATCH',
      headers: eventBHeaders,
      body: JSON.stringify({ welcomeHeadline: 'Halo Venue B!', accessCode: '999999' })
    });
    assert.equal(patchOwnRes.status, 200);
    const patchedB = eventService.getEventById(eventB.id, tenantId);
    assert.equal(patchedB.access_code, codeB, 'Event crew must not alter access_code');
    assert.equal(patchedB.config.welcomeHeadline, 'Halo Venue B!');

    // 5. Photo & Sales Isolation
    const sessAId = `sess_me_a_${suffix}`;
    const sessBId = `sess_me_b_${suffix}`;
    const assetAId = `asset_me_a_${suffix}`;
    const assetBId = `asset_me_b_${suffix}`;
    createdSessionIds.push(sessAId, sessBId);
    createdAssetIds.push(assetAId, assetBId);

    db.prepare(`INSERT INTO photo_sessions (id, tenant_id, event_id, mode, status) VALUES (?, ?, ?, 'single', 'completed')`)
      .run(sessAId, tenantId, eventA.id);
    db.prepare(`INSERT INTO photo_sessions (id, tenant_id, event_id, mode, status) VALUES (?, ?, ?, 'single', 'completed')`)
      .run(sessBId, tenantId, eventB.id);
    db.prepare(`INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path) VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', '/uploads/test_a.jpg')`)
      .run(assetAId, tenantId, eventA.id, sessAId);
    db.prepare(`INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path) VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', '/uploads/test_b.jpg')`)
      .run(assetBId, tenantId, eventB.id, sessBId);

    // Even if Event B crew tries ?eventId=eventA, server forces Event B only
    const photosBRes = await fetch(`${baseUrl}/api/photos/recent?eventId=${eventA.id}`, { headers: eventBHeaders });
    assert.equal(photosBRes.status, 200);
    const photosBPayload = await photosBRes.json();
    const photosBList = Array.isArray(photosBPayload) ? photosBPayload : (photosBPayload.photos || []);
    assert.ok(photosBList.some(p => p.asset_id === assetBId));
    assert.ok(!photosBList.some(p => p.asset_id === assetAId), 'Event B crew must never see Event A photos');

    // Event B crew cannot print or delete Event A's photo
    assert.equal((await fetch(`${baseUrl}/api/photos/${assetAId}/print`, {
      method: 'POST',
      headers: eventBHeaders,
      body: JSON.stringify({ copies: 1 })
    })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/photos/${assetAId}`, {
      method: 'DELETE',
      headers: eventBHeaders
    })).status, 403);

    // Sales isolation
    const saleARes = await fetch(`${baseUrl}/api/sales/transactions`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ eventId: eventA.id, productName: 'Paket A', unitPrice: 50000, quantity: 1 })
    });
    assert.equal(saleARes.status, 201);
    const saleA = await saleARes.json();
    createdSaleIds.push(saleA.id);

    const saleBRes = await fetch(`${baseUrl}/api/sales/transactions`, {
      method: 'POST',
      headers: eventBHeaders,
      body: JSON.stringify({ eventId: eventA.id, productName: 'Paket B', unitPrice: 75000, quantity: 1 })
    });
    assert.equal(saleBRes.status, 201);
    const saleB = await saleBRes.json();
    createdSaleIds.push(saleB.id);
    assert.equal(saleB.event_id, eventB.id, 'Event B sales must be forced to Event B');

    const reportBRes = await fetch(`${baseUrl}/api/sales/report?date=all&eventId=${eventA.id}`, { headers: eventBHeaders });
    assert.equal(reportBRes.status, 200);
    const reportB = await reportBRes.json();
    assert.ok(reportB.transactions.some(t => t.id === saleB.id));
    assert.ok(!reportB.transactions.some(t => t.id === saleA.id), 'Event B sales report must exclude Event A');

    // 6. Per-Event Printer Profiles
    const saveProfARes = await fetch(`${baseUrl}/api/printers/profile`, {
      method: 'POST',
      headers: masterHeaders,
      body: JSON.stringify({ eventId: eventA.id, name: 'Epson L8050 Venue A', model: 'Epson L8050 Venue A', driverName: 'epson_a', settings: { paperSize: '4x6' } })
    });
    assert.equal(saveProfARes.status, 200);
    const profAResp = await saveProfARes.json();
    const profA = profAResp.profile || profAResp;
    if (profA && profA.id) createdProfileIds.push(profA.id);

    const saveProfBRes = await fetch(`${baseUrl}/api/printers/profile`, {
      method: 'POST',
      headers: eventBHeaders,
      body: JSON.stringify({ eventId: eventA.id, name: 'Canon Selphy Venue B', model: 'Canon Selphy Venue B', driverName: 'canon_b', settings: { paperSize: '5x7' } })
    });
    assert.equal(saveProfBRes.status, 200);
    const profBResp = await saveProfBRes.json();
    const profB = profBResp.profile || profBResp;
    if (profB && profB.id) createdProfileIds.push(profB.id);
    assert.equal(profB.eventId || profB.event_id, eventB.id);

    const getProfA = await (await fetch(`${baseUrl}/api/printers/profile?eventId=${eventA.id}`)).json();
    const getProfB = await (await fetch(`${baseUrl}/api/printers/profile?eventId=${eventB.id}`)).json();
    assert.equal(getProfA.model, 'Epson L8050 Venue A');
    assert.equal(getProfB.model, 'Canon Selphy Venue B');

    // 7. Print Agent Isolation (Event 1 Legacy Live Safety + Event 2 Dedicated Safety)
    const activeEvId = originalGlobalActiveId || curGlobal.globalActiveEventId;
    const sess1Id = `sess_me_1_${suffix}`;
    const asset1Id = `asset_me_1_${suffix}`;
    createdSessionIds.push(sess1Id);
    createdAssetIds.push(asset1Id);
    db.prepare(`INSERT INTO photo_sessions (id, tenant_id, event_id, mode, status) VALUES (?, ?, ?, 'single', 'completed')`)
      .run(sess1Id, tenantId, activeEvId);
    db.prepare(`INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path) VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', '/uploads/test_1.jpg')`)
      .run(asset1Id, tenantId, activeEvId, sess1Id);

    const job1Id = `job_me_1_${suffix}`;
    const jobAId = `job_me_a_${suffix}`;
    const jobA5rId = `job_me_a5r_${suffix}`;
    const jobBId = `job_me_b_${suffix}`;
    createdJobIds.push(job1Id, jobAId, jobA5rId, jobBId);

    db.prepare(`INSERT INTO print_jobs (id, tenant_id, event_id, photo_session_id, media_asset_id, copies, state, options_json) VALUES (?, ?, ?, ?, ?, 1, 'queued', '{}')`)
      .run(job1Id, tenantId, activeEvId, sess1Id, asset1Id);
    db.prepare(`INSERT INTO print_jobs (id, tenant_id, event_id, photo_session_id, media_asset_id, copies, state, options_json) VALUES (?, ?, ?, ?, ?, 1, 'queued', '{}')`)
      .run(jobAId, tenantId, eventA.id, sessAId, assetAId);
    db.prepare(`INSERT INTO print_jobs (id, tenant_id, event_id, photo_session_id, media_asset_id, copies, state, options_json) VALUES (?, ?, ?, ?, ?, 1, 'awaiting_paper', '{"paperSize":"5x7","paperLabel":"5R"}')`)
      .run(jobA5rId, tenantId, eventA.id, sessAId, assetAId);
    db.prepare(`INSERT INTO print_jobs (id, tenant_id, event_id, photo_session_id, media_asset_id, copies, state, options_json) VALUES (?, ?, ?, ?, ?, 1, 'queued', '{}')`)
      .run(jobBId, tenantId, eventB.id, sessBId, assetBId);

    // Event B Admin cannot confirm Event A's 5R paper prompt
    assert.equal((await fetch(`${baseUrl}/api/print-jobs/${jobA5rId}/confirm-paper`, {
      method: 'POST',
      headers: eventBHeaders
    })).status, 403);

    // Event B Admin sees ONLY Event B jobs in /api/print-jobs
    const jobsBRes = await fetch(`${baseUrl}/api/print-jobs?eventId=${eventA.id}`, { headers: eventBHeaders });
    assert.equal(jobsBRes.status, 200);
    const jobsB = await jobsBRes.json();
    assert.ok(jobsB.some(j => j.id === jobBId));
    assert.ok(!jobsB.some(j => j.id === jobAId || j.id === job1Id));

    // Poll as Event B dedicated Print Agent via HTTP
    const agentKey = printService.getOrCreateAgentKey(tenantId);
    const pollBRes = await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({
        eventId: eventB.id,
        host: 'LAPTOP-EVENT-2',
        platform: 'win32',
        printers: [{ id: 'EPSON L8050 Series', name: 'EPSON L8050 Series', status: 'idle', isDefault: true }]
      })
    });
    assert.equal(pollBRes.status, 200);
    const pollB = await pollBRes.json();
    assert.ok(pollB.jobs.some(j => j.id === jobBId), 'Event B agent must claim Event B job');
    assert.ok(!pollB.jobs.some(j => j.id === job1Id || j.id === jobAId), 'Event B agent must NEVER claim Event 1 or Event A jobs');

    // Poll as Legacy Event 1 Print Agent (NO eventId sent — exact behavior of existing live Event 1 agent!)
    // Notice Event A agent has NEVER polled (simulating offline/WiFi drop on Venue A) — legacy agent must STILL never steal Event A!
    const pollLegacyRes = await fetch(`${baseUrl}/api/print-agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-agent-key': agentKey },
      body: JSON.stringify({
        host: 'LAPTOP-EVENT-1-LEGACY',
        platform: 'win32',
        printers: [{ id: 'EPSON L8050 Series', name: 'EPSON L8050 Series', status: 'idle', isDefault: true }]
      })
    });
    assert.equal(pollLegacyRes.status, 200);
    const pollLegacy = await pollLegacyRes.json();
    assert.ok(pollLegacy.jobs.some(j => j.id === job1Id), 'Legacy Event 1 agent must still claim Event 1 job');
    assert.ok(!pollLegacy.jobs.some(j => j.id === jobAId || j.id === jobBId), 'Legacy Event 1 agent must NEVER steal Event A or Event B jobs');

    // Verify independent online status per event
    const stEventB = await (await fetch(`${baseUrl}/api/print-agent/status?eventId=${eventB.id}`, { headers: masterHeaders })).json();
    const stEventA = await (await fetch(`${baseUrl}/api/print-agent/status?eventId=${eventA.id}`, { headers: masterHeaders })).json();
    assert.equal(stEventB.online, true);
    assert.equal(stEventB.host, 'LAPTOP-EVENT-2');
    assert.equal(stEventA.online, false, 'Event A agent never polled so must report offline independently');

    // 8. ZIP Builders embed eventId & eventName cleanly
    const readZipEntries = (buf) => {
      const map = new Map();
      let offset = 0;
      while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
        const method = buf.readUInt16LE(offset + 8);
        const compSize = buf.readUInt32LE(offset + 18);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const nameStart = offset + 30;
        const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
        const dataStart = nameStart + nameLen + extraLen;
        const compBuf = buf.subarray(dataStart, dataStart + compSize);
        const raw = method === 8 ? zlib.inflateRawSync(compBuf) : compBuf;
        map.set(name, raw.toString('utf8'));
        offset = dataStart + compSize;
      }
      return map;
    };

    const agentZip = appBuilder.buildPrintAgentZip(
      'windows',
      'https://mafaza.galipatsistem.com',
      'test-key-123',
      { eventId: eventB.id, eventName: eventB.name }
    );
    const agentEntries = readZipEntries(agentZip);
    const agentCfg = JSON.parse(agentEntries.get('config.json') || '{}');
    assert.equal(agentCfg.eventId, eventB.id, 'Print Agent ZIP must embed eventId in config.json');
    assert.equal(agentCfg.eventName, eventB.name, 'Print Agent ZIP must embed eventName in config.json');

    const suiteZip = appBuilder.buildWindowsAllInOneZip(
      'https://mafaza.galipatsistem.com',
      'https://mafaza.galipatsistem.com',
      'test-key-123',
      { eventId: eventB.id, eventName: eventB.name }
    );
    const suiteEntries = readZipEntries(suiteZip);
    const suiteCfg = JSON.parse(suiteEntries.get('print-agent/config.json') || '{}');
    assert.equal(suiteCfg.eventId, eventB.id, 'Windows All-in-One ZIP must embed eventId in print-agent/config.json');
    const kioskFilesText = [...suiteEntries.entries()].filter(([k]) => k.startsWith('kiosk/')).map(([, v]) => v).join('\n');
    assert.ok(kioskFilesText.includes(`eventId=${encodeURIComponent(eventB.id)}`), 'Windows All-in-One ZIP Kiosk shortcuts must target eventId');

    // 9. Kiosk/Mingle Device Event Lock resolver endpoint
    const resolveEvBRes = await fetch(`${baseUrl}/api/kiosk/resolve-event-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: codeB })
    });
    assert.equal(resolveEvBRes.status, 200);
    const resolveEvB = await resolveEvBRes.json();
    assert.equal(resolveEvB.mode, 'event');
    assert.equal(resolveEvB.event.id, eventB.id);
    assert.equal(resolveEvB.event.access_code, undefined);

    const resolveMasterRes = await fetch(`${baseUrl}/api/kiosk/resolve-event-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: masterPass })
    });
    assert.equal(resolveMasterRes.status, 200);
    const resolveMaster = await resolveMasterRes.json();
    assert.equal(resolveMaster.mode, 'master');
    assert.ok(Array.isArray(resolveMaster.events) && resolveMaster.events.length >= 2);
    assert.ok(resolveMaster.events.every(e => e.access_code === undefined), 'Master event picker must not expose secret codes');

    const resolveWrongRes = await fetch(`${baseUrl}/api/kiosk/resolve-event-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '00000000' })
    });
    assert.equal(resolveWrongRes.status, 401);

    // Kiosk verify-operator-pin accepts Event B code & issues event-scoped token
    const opPinBRes = await fetch(`${baseUrl}/api/kiosk/verify-operator-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: eventB.id, pin: codeB })
    });
    assert.equal(opPinBRes.status, 200);
    const opPinB = await opPinBRes.json();
    assert.equal(opPinB.valid, true);
    assert.equal(opPinB.scopedEventId, eventB.id);
    assert.ok(opPinB.token);
  } finally {
    srv.close();
    for (const id of createdJobIds) if (id) db.prepare('DELETE FROM print_jobs WHERE id = ?').run(id);
    for (const id of createdAssetIds) if (id) db.prepare('DELETE FROM media_assets WHERE id = ?').run(id);
    for (const id of createdSessionIds) if (id) db.prepare('DELETE FROM photo_sessions WHERE id = ?').run(id);
    for (const id of createdSaleIds) if (id) db.prepare('DELETE FROM sales_transactions WHERE id = ?').run(id);
    for (const id of createdProfileIds) if (id) db.prepare('DELETE FROM printer_profiles WHERE id = ?').run(id);
    for (const id of createdEventIds) {
      if (id) {
        db.prepare('DELETE FROM printer_profiles WHERE event_id = ?').run(id);
        db.prepare('DELETE FROM events WHERE id = ?').run(id);
      }
    }
    if (originalTenantRow) {
      db.prepare('UPDATE tenants SET brand_config_json = ? WHERE id = ?').run(originalTenantRow.brand_config_json, tenantId);
    }
  }
});
