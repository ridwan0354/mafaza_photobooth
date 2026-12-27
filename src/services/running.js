import crypto from 'node:crypto';
import { db, runInTransaction } from '../db/database.js';
import * as eventService from './event.js';
import * as qrService from './qr.js';
import * as printService from './print.js';
import * as salesService from './sales.js';
import * as qrisService from './qris.js';

export const DEFAULT_RUNNING_STATIONS = [
  { id: 'operator_1', label: 'Operator 1' },
  { id: 'operator_2', label: 'Operator 2' }
];

export function getDefaultRunningConfig() {
  return {
    enabled: false,
    disableGalleryZip: true,
    disableGalleryAutoArPrewarm: true,
    crewConfirmCode: '2026',
    price4R: 20000,
    price5R: 25000,
    priceMagnet: 5000,
    softcopyEnabled: true,
    priceSoftcopy: 15000,
    qrisImageUrl: '',
    qrisAccountName: '',
    qrisPayload: '',
    routeMaps: [],
    stations: DEFAULT_RUNNING_STATIONS.map(s => ({ ...s })),
    defaultShotsCount: 3,
    defaultStickerTheme: 'white',
    defaultStickerLayout: 'strava_vertical',
    pickupBoothNote: 'Booth Mafaza Photobooth (Area Finish)'
  };
}

function clampInt(val, min, max, fallback) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeShortText(val, maxLen = 80) {
  return String(val ?? '').trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function sanitizeUploadUrl(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (s.startsWith('/uploads/') || s.startsWith('/assets/') || /^https?:\/\//i.test(s)) {
    return s.slice(0, 500);
  }
  return '';
}

export function normalizeRunningConfig(raw = {}) {
  const def = getDefaultRunningConfig();
  const src = (raw && typeof raw === 'object') ? raw : {};

  let routeMaps = [];
  if (Array.isArray(src.routeMaps)) {
    routeMaps = src.routeMaps
      .filter(m => m && typeof m === 'object' && sanitizeUploadUrl(m.imageUrl))
      .slice(0, 12)
      .map((m, idx) => ({
        id: String(m.id || `route_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || `route_${idx + 1}`,
        label: sanitizeShortText(m.label || `Rute ${idx + 1}`, 40) || `Rute ${idx + 1}`,
        imageUrl: sanitizeUploadUrl(m.imageUrl)
      }));
  }

  let stations = DEFAULT_RUNNING_STATIONS.map(s => ({ ...s }));
  if (Array.isArray(src.stations) && src.stations.length > 0) {
    const cleaned = src.stations
      .filter(s => s && typeof s === 'object')
      .slice(0, 6)
      .map((s, idx) => {
        const id = printService.normalizePrinterStation(s.id || `operator_${idx + 1}`) || `operator_${idx + 1}`;
        const label = sanitizeShortText(s.label || `Operator ${idx + 1}`, 32) || `Operator ${idx + 1}`;
        return { id, label };
      });
    if (cleaned.length > 0) stations = cleaned;
  }

  const rawCode = String(src.crewConfirmCode ?? def.crewConfirmCode).trim().replace(/\s+/g, '').slice(0, 24);
  const crewConfirmCode = rawCode.length >= 3 ? rawCode : def.crewConfirmCode;

  const allowedThemes = new Set(['white', 'dark', 'strava', 'neon']);
  const allowedLayouts = new Set(['strava_vertical', 'bottom_bar', 'top_bar', 'left_stack', 'right_stack', 'split_corners']);

  const rawQrisPayload = String(src.qrisPayload ?? '').trim().slice(0, 700);
  const qrisCheck = rawQrisPayload ? qrisService.inspectQrisPayload(rawQrisPayload) : { valid: false };
  const qrisPayload = qrisCheck.valid ? qrisCheck.normalized : '';
  const qrisAccountName = sanitizeShortText(src.qrisAccountName || qrisCheck.merchantName || '', 80);

  return {
    enabled: Boolean(src.enabled),
    disableGalleryZip: src.disableGalleryZip !== false,
    disableGalleryAutoArPrewarm: src.disableGalleryAutoArPrewarm !== false,
    crewConfirmCode,
    price4R: clampInt(src.price4R, 0, 5000000, def.price4R),
    price5R: clampInt(src.price5R, 0, 5000000, def.price5R),
    priceMagnet: clampInt(src.priceMagnet, 0, 5000000, def.priceMagnet),
    softcopyEnabled: src.softcopyEnabled !== false,
    priceSoftcopy: clampInt(src.priceSoftcopy, 0, 5000000, def.priceSoftcopy),
    qrisImageUrl: sanitizeUploadUrl(src.qrisImageUrl),
    qrisAccountName,
    qrisPayload,
    routeMaps,
    stations,
    defaultShotsCount: clampInt(src.defaultShotsCount, 1, 10, def.defaultShotsCount),
    defaultStickerTheme: allowedThemes.has(src.defaultStickerTheme) ? src.defaultStickerTheme : def.defaultStickerTheme,
    defaultStickerLayout: allowedLayouts.has(src.defaultStickerLayout) ? src.defaultStickerLayout : def.defaultStickerLayout,
    pickupBoothNote: sanitizeShortText(src.pickupBoothNote || def.pickupBoothNote, 120) || def.pickupBoothNote
  };
}

export function getEventRunningConfig(ev) {
  if (!ev) return getDefaultRunningConfig();
  const cfg = ev.config || (ev.config_json ? (() => { try { return JSON.parse(ev.config_json); } catch (e) { return {}; } })() : {});
  return normalizeRunningConfig(cfg.runningMode || {});
}

export function getStationLabel(runningCfg, stationId) {
  const clean = printService.normalizePrinterStation(stationId);
  if (!clean) return '';
  const list = (runningCfg && Array.isArray(runningCfg.stations)) ? runningCfg.stations : DEFAULT_RUNNING_STATIONS;
  const found = list.find(s => s.id === clean);
  if (found) return found.label;
  return clean.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

export function getActiveRunningEventId(tenantId = null) {
  try {
    const t = tenantId
      ? db.prepare('SELECT id, brand_config_json FROM tenants WHERE id = ?').get(tenantId)
      : db.prepare("SELECT id, brand_config_json FROM tenants ORDER BY CASE WHEN id = 'tenant_studiokeren_01' THEN 0 ELSE 1 END, created_at ASC LIMIT 1").get();
    if (!t) return null;
    let brandCfg = {};
    try { brandCfg = JSON.parse(t.brand_config_json || '{}') || {}; } catch (e) {}
    if (brandCfg.activeRunningEventId) {
      const pinned = eventService.getEventById(brandCfg.activeRunningEventId, t.id);
      if (pinned && getEventRunningConfig(pinned).enabled) {
        return pinned.id;
      }
    }
    // Fallback: cari event yang runningMode.enabled === true terbaru
    const allEvs = eventService.getEvents(t.id);
    const enabledEv = allEvs.find(e => getEventRunningConfig(e).enabled);
    if (enabledEv) return enabledEv.id;
    // Fallback terakhir: activeEventId global
    if (brandCfg.activeEventId) {
      const activeEv = eventService.getEventById(brandCfg.activeEventId, t.id);
      if (activeEv) return activeEv.id;
    }
    return allEvs[0] ? allEvs[0].id : null;
  } catch (e) {
    return null;
  }
}

export function setActiveRunningEvent(tenantId, eventId) {
  const ev = eventService.getEventById(eventId, tenantId);
  if (!ev) throw new Error('Event tidak ditemukan.');
  const tenant = db.prepare('SELECT id, brand_config_json FROM tenants WHERE id = ?').get(tenantId);
  if (!tenant) throw new Error('Tenant tidak ditemukan.');
  let brandCfg = {};
  try { brandCfg = JSON.parse(tenant.brand_config_json || '{}') || {}; } catch (e) {}
  brandCfg.activeRunningEventId = ev.id;
  db.prepare('UPDATE tenants SET brand_config_json = ? WHERE id = ?').run(JSON.stringify(brandCfg), tenantId);

  // Pastikan runningMode.enabled aktif pada event yang dipin sebagai banner utama
  const curRun = getEventRunningConfig(ev);
  if (!curRun.enabled) {
    eventService.updateEventConfig(ev.id, tenantId, {
      runningMode: { ...curRun, enabled: true }
    });
  }
  return { activeRunningEventId: ev.id, eventName: ev.name };
}

export function resolveRunningEvent(eventIdOrNull = null, tenantId = null) {
  const targetId = (eventIdOrNull && String(eventIdOrNull).trim()) || getActiveRunningEventId(tenantId);
  if (!targetId) return null;
  return eventService.getEventById(targetId, tenantId);
}

export function getPublicRunningEventInfo(eventIdOrNull = null) {
  const ev = resolveRunningEvent(eventIdOrNull);
  if (!ev) return null;
  const runCfg = getEventRunningConfig(ev);
  const tenant = db.prepare('SELECT name, brand_config_json FROM tenants WHERE id = ?').get(ev.tenant_id);
  let brandCfg = {};
  try { brandCfg = JSON.parse((tenant && tenant.brand_config_json) || '{}') || {}; } catch (e) {}

  return {
    eventId: ev.id,
    tenantId: ev.tenant_id,
    eventName: ev.name,
    eventDate: (ev.config && ev.config.eventDate) || (ev.starts_at ? String(ev.starts_at).split(' ')[0] : ''),
    timezone: ev.timezone || 'Asia/Makassar',
    tenantName: (tenant && tenant.name) || 'Mafaza',
    isPrimaryBannerEvent: brandCfg.activeRunningEventId === ev.id,
    showServerPrint: !(ev.config && ev.config.showServerPrint === false),
    runningMode: {
      enabled: runCfg.enabled,
      disableGalleryZip: runCfg.disableGalleryZip,
      disableGalleryAutoArPrewarm: runCfg.disableGalleryAutoArPrewarm,
      price4R: runCfg.price4R,
      price5R: runCfg.price5R,
      priceMagnet: runCfg.priceMagnet,
      softcopyEnabled: runCfg.softcopyEnabled,
      priceSoftcopy: runCfg.priceSoftcopy,
      qrisImageUrl: runCfg.qrisImageUrl,
      qrisAccountName: runCfg.qrisAccountName,
      hasDynamicQris: Boolean(runCfg.qrisPayload),
      routeMaps: runCfg.routeMaps,
      stations: runCfg.stations,
      defaultShotsCount: runCfg.defaultShotsCount,
      defaultStickerTheme: runCfg.defaultStickerTheme,
      defaultStickerLayout: runCfg.defaultStickerLayout,
      pickupBoothNote: runCfg.pickupBoothNote
    }
  };
}

function timingSafeStrEqual(a, b) {
  const sA = String(a ?? '').trim();
  const sB = String(b ?? '').trim();
  if (!sA || !sB) return false;
  const bufA = Buffer.from(sA, 'utf8');
  const bufB = Buffer.from(sB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyCrewCode(ev, rawCode) {
  const input = String(rawCode ?? '').trim();
  if (!input || !ev) return false;
  const runCfg = getEventRunningConfig(ev);
  if (runCfg.crewConfirmCode && timingSafeStrEqual(input, runCfg.crewConfirmCode)) return true;
  if (ev.access_code && timingSafeStrEqual(input, ev.access_code)) return true;
  const master = eventService.getMasterAdminPassword();
  if (master && timingSafeStrEqual(input, master)) return true;
  return false;
}

export function computePaceString(distanceKmRaw, durationRaw) {
  const dist = parseFloat(String(distanceKmRaw || '').replace(',', '.'));
  if (!Number.isFinite(dist) || dist <= 0) return '';
  const parts = String(durationRaw || '').trim().split(':').map(p => parseFloat(p));
  if (parts.some(n => !Number.isFinite(n) || n < 0)) return '';
  let totalSec = 0;
  if (parts.length === 3) totalSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
  else if (parts.length === 2) totalSec = parts[0] * 60 + parts[1];
  else if (parts.length === 1 && parts[0] > 0) totalSec = parts[0] * 60;
  else return '';
  if (totalSec <= 0) return '';
  const paceSecPerKm = Math.round(totalSec / dist);
  const mins = Math.floor(paceSecPerKm / 60);
  const secs = paceSecPerKm % 60;
  return `${mins}:${String(secs).padStart(2, '0')} /km`;
}

export const MAX_STRAVA_ENTRIES = 2;

function normalizeSingleStravaEntry(raw = {}, runCfg = null, defaults = {}) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const runnerName = sanitizeShortText(src.runnerName ?? src.runner_name ?? defaults.runnerName ?? '', 60);
  const bibNumber = sanitizeShortText(src.bibNumber ?? src.bib_number ?? defaults.bibNumber ?? '', 24);
  const distanceKm = sanitizeShortText(src.distanceKm ?? src.stravaDistanceKm ?? src.strava_distance_km ?? '', 20).replace(',', '.');
  const duration = sanitizeShortText(src.duration ?? src.stravaDuration ?? src.strava_duration ?? '', 20);
  let pace = sanitizeShortText(src.pace ?? src.stravaPace ?? src.strava_pace ?? '', 24);
  if (!pace && distanceKm && duration) {
    pace = computePaceString(distanceKm, duration);
  }

  let routeCategory = sanitizeShortText(src.routeCategory ?? src.route_category ?? '', 40);
  let routeMapUrl = sanitizeUploadUrl(src.routeMapUrl ?? src.route_map_url ?? '');
  const maps = (runCfg && Array.isArray(runCfg.routeMaps)) ? runCfg.routeMaps : [];
  if (!routeMapUrl && maps.length > 0) {
    const matched = routeCategory
      ? maps.find(m => m.id === routeCategory || m.label.toLowerCase() === routeCategory.toLowerCase())
      : (defaults.allowDefaultRouteMap ? maps[0] : null);
    if (matched) {
      routeCategory = matched.label;
      routeMapUrl = matched.imageUrl;
    }
  }

  return {
    runnerName,
    bibNumber,
    routeCategory,
    routeMapUrl,
    distanceKm,
    duration,
    pace
  };
}

function hasStravaEntryContent(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return Boolean(entry.distanceKm || entry.duration || entry.pace || entry.routeMapUrl || entry.runnerName || entry.bibNumber);
}

export function normalizeStravaEntriesFromPayload(payload = {}, runCfg = null, primaryRunnerName = '', primaryBibNumber = '', options = {}) {
  const stravaEnabled = payload.stravaEnabled !== false && payload.stravaEnabled !== 'false' && payload.stravaEnabled !== 0;
  if (!stravaEnabled) {
    return { stravaEnabled: false, entries: [] };
  }

  const allowDefaultRouteMap = options.allowDefaultRouteMap !== false;
  const rawList = Array.isArray(payload.stravaEntries)
    ? payload.stravaEntries
    : (Array.isArray(payload.strava_entries) ? payload.strava_entries : null);

  let entries = [];
  if (rawList && rawList.length > 0) {
    entries = rawList
      .slice(0, MAX_STRAVA_ENTRIES)
      .map((item, idx) => normalizeSingleStravaEntry(item, runCfg, {
        runnerName: idx === 0 ? primaryRunnerName : '',
        bibNumber: idx === 0 ? primaryBibNumber : '',
        allowDefaultRouteMap: idx === 0 ? allowDefaultRouteMap : false
      }))
      .filter((entry, idx) => idx === 0 || hasStravaEntryContent(entry));
  } else {
    const first = normalizeSingleStravaEntry({
      runnerName: primaryRunnerName,
      bibNumber: primaryBibNumber,
      routeCategory: payload.routeCategory ?? payload.route_category ?? '',
      routeMapUrl: payload.routeMapUrl ?? payload.route_map_url ?? '',
      distanceKm: payload.stravaDistanceKm ?? payload.distanceKm ?? '',
      duration: payload.stravaDuration ?? payload.duration ?? '',
      pace: payload.stravaPace ?? payload.pace ?? ''
    }, runCfg, {
      runnerName: primaryRunnerName,
      bibNumber: primaryBibNumber,
      allowDefaultRouteMap
    });
    if (!options.requireContent || hasStravaEntryContent({ ...first, runnerName: '', bibNumber: '' })) {
      entries = [first];
    }
  }

  const effectiveEnabled = options.requireContent
    ? entries.some(e => Boolean(e.distanceKm || e.duration || e.pace || e.routeMapUrl))
    : true;

  return {
    stravaEnabled: effectiveEnabled,
    entries: effectiveEnabled ? entries : []
  };
}

export function parseStoredStravaEntries(row) {
  if (!row || !row.strava_enabled) return [];
  let parsed = [];
  if (row.strava_entries_json) {
    try {
      const raw = JSON.parse(row.strava_entries_json);
      if (Array.isArray(raw)) parsed = raw;
    } catch (e) {}
  }

  if (parsed.length > 0) {
    return parsed.slice(0, MAX_STRAVA_ENTRIES).map((item, idx) => {
      const dist = sanitizeShortText(item?.distanceKm ?? '', 20).replace(',', '.');
      const dur = sanitizeShortText(item?.duration ?? '', 20);
      const pace = sanitizeShortText(item?.pace ?? '', 24) || (dist && dur ? computePaceString(dist, dur) : '');
      return {
        enabled: true,
        runnerName: sanitizeShortText(item?.runnerName || (idx === 0 ? (row.runner_name || '') : ''), 60),
        bibNumber: sanitizeShortText(item?.bibNumber || (idx === 0 ? (row.bib_number || '') : ''), 24),
        routeCategory: sanitizeShortText(item?.routeCategory || (idx === 0 ? (row.route_category || '') : ''), 40),
        routeMapUrl: sanitizeUploadUrl(item?.routeMapUrl || (idx === 0 ? (row.route_map_url || '') : '')),
        distanceKm: dist,
        duration: dur,
        pace
      };
    });
  }

  return [{
    enabled: true,
    runnerName: row.runner_name || '',
    bibNumber: row.bib_number || '',
    routeCategory: row.route_category || '',
    routeMapUrl: row.route_map_url || '',
    distanceKm: row.strava_distance_km || '',
    duration: row.strava_duration || '',
    pace: row.strava_pace || ''
  }];
}

export function calculateOrderPricing(runCfg, input = {}) {
  const qty4R = clampInt(input.qty4R ?? input.qty_4r ?? 0, 0, 50, 0);
  const qty5R = clampInt(input.qty5R ?? input.qty_5r ?? 0, 0, 50, 0);
  const totalPrints = qty4R + qty5R;
  const maxMagnet = totalPrints;
  const rawMagnet = clampInt(input.qtyMagnet ?? input.qty_magnet ?? 0, 0, 50, 0);
  const qtyMagnet = Math.min(rawMagnet, maxMagnet);
  const includeSoftcopy = Boolean(runCfg.softcopyEnabled && (input.includeSoftcopy || input.include_softcopy) && totalPrints === 0);

  if (totalPrints === 0 && !includeSoftcopy) {
    throw new Error('Pilih minimal 1 lembar cetak (4R / 5R) atau paket Softcopy Digital.');
  }

  const unitPrice4R = runCfg.price4R;
  const unitPrice5R = runCfg.price5R;
  const unitPriceMagnet = runCfg.priceMagnet;
  const unitPriceSoftcopy = runCfg.priceSoftcopy;

  const totalAmount = (qty4R * unitPrice4R)
    + (qty5R * unitPrice5R)
    + (qtyMagnet * unitPriceMagnet)
    + (includeSoftcopy ? unitPriceSoftcopy : 0);

  return {
    qty4R,
    qty5R,
    totalPrints,
    qtyMagnet,
    includeSoftcopy,
    unitPrice4R,
    unitPrice5R,
    unitPriceMagnet,
    unitPriceSoftcopy,
    totalAmount
  };
}

function normalizePaymentMethod(raw) {
  const s = String(raw || 'QRIS').trim().toLowerCase();
  if (s === 'cash' || s === 'tunai') return 'Tunai';
  if (s === 'transfer') return 'Transfer';
  return 'QRIS';
}

function formatOrderCode(num) {
  return `RUN-${String(num).padStart(3, '0')}`;
}

function getNextOrderNumber(eventId) {
  const row = db.prepare('SELECT COALESCE(MAX(order_number), 0) as max_num FROM running_orders WHERE event_id = ?').get(eventId);
  return (Number(row?.max_num) || 0) + 1;
}

function attachOrderDetails(row, runCfg = null) {
  if (!row) return null;
  const cfg = runCfg || getEventRunningConfig(eventService.getEventById(row.event_id));
  const pass = row.guest_pass_id
    ? db.prepare('SELECT id, token_plain, status FROM guest_passes WHERE id = ?').get(row.guest_pass_id)
    : null;

  const items = db.prepare(`
    SELECT roi.*,
           ma.file_path as media_url,
           pj.state as print_job_state,
           pj.spooler_job_id as spooler_job_id,
           pj.error_message as print_error
    FROM running_order_items roi
    LEFT JOIN media_assets ma ON roi.media_asset_id = ma.id
    LEFT JOIN print_jobs pj ON roi.print_job_id = pj.id
    WHERE roi.order_id = ?
    ORDER BY roi.created_at ASC, roi.rowid ASC
  `).all(row.id);

  let used4R = 0;
  let used5R = 0;
  let usedMagnet = 0;
  let printedSheets = 0;
  let totalOrderedItemsSheets = 0;

  const formattedItems = items.map((it) => {
    const isCancelled = it.status === 'cancelled' || it.print_job_state === 'cancelled';
    const copies = Number(it.copies) || 0;
    const mag = Number(it.magnet_qty) || 0;
    const is5R = String(it.paper_size || '').toUpperCase() === '5R';
    if (!isCancelled) {
      if (is5R) used5R += copies;
      else used4R += copies;
      usedMagnet += mag;
      totalOrderedItemsSheets += copies;
      if (it.print_job_state === 'completed' || it.status === 'printed') {
        printedSheets += copies;
      }
    }
    const baseName = it.media_url && it.media_url.startsWith('/uploads/')
      ? it.media_url.slice('/uploads/'.length)
      : '';
    const thumbUrl = baseName && /\.(jpe?g|png)$/i.test(baseName)
      ? `/api/photos/thumb/${encodeURIComponent(baseName)}`
      : (it.media_url || null);

    return {
      id: it.id,
      orderId: it.order_id,
      photoSessionId: it.photo_session_id,
      mediaAssetId: it.media_asset_id,
      mediaUrl: it.media_url || null,
      thumbUrl,
      paperSize: is5R ? '5R' : '4R',
      copies,
      magnetQty: mag,
      printerStation: it.printer_station || row.printer_station || '',
      printerStationLabel: getStationLabel(cfg, it.printer_station || row.printer_station || ''),
      printJobId: it.print_job_id || null,
      printJobState: it.print_job_state || null,
      spoolerJobId: it.spooler_job_id || null,
      printError: it.print_error || null,
      poseLabel: it.pose_label || '',
      status: it.status,
      createdAt: it.created_at
    };
  });

  const qty4R = Number(row.qty_4r) || 0;
  const qty5R = Number(row.qty_5r) || 0;
  const qtyMagnet = Number(row.qty_magnet) || 0;
  const totalPrints = qty4R + qty5R;
  const remaining4R = Math.max(0, qty4R - used4R);
  const remaining5R = Math.max(0, qty5R - used5R);
  const remainingMagnet = Math.max(0, qtyMagnet - usedMagnet);

  const sessionCount = row.guest_pass_id
    ? (db.prepare('SELECT COUNT(*) as c FROM photo_sessions WHERE guest_pass_id = ?').get(row.guest_pass_id)?.c || 0)
    : 0;

  const token = pass ? pass.token_plain : null;
  const galleryUrl = token ? `/gallery/g/${token}` : null;
  const stationId = row.printer_station || (formattedItems[0]?.printerStation || '');
  const stravaEntries = parseStoredStravaEntries(row);
  const primaryStrava = stravaEntries[0] || {
    distanceKm: row.strava_distance_km || '',
    duration: row.strava_duration || '',
    pace: row.strava_pace || '',
    routeCategory: row.route_category || '',
    routeMapUrl: row.route_map_url || '',
    runnerName: row.runner_name || '',
    bibNumber: row.bib_number || ''
  };

  return {
    id: row.id,
    tenantId: row.tenant_id,
    eventId: row.event_id,
    orderNumber: Number(row.order_number) || 0,
    orderCode: row.order_code,
    guestPassId: row.guest_pass_id || null,
    guestToken: token,
    galleryUrl,
    source: row.source || 'qr_self',
    runnerName: row.runner_name || '',
    bibNumber: row.bib_number || '',
    routeCategory: row.route_category || primaryStrava.routeCategory || '',
    routeMapUrl: row.route_map_url || primaryStrava.routeMapUrl || '',
    strava: {
      enabled: Boolean(row.strava_enabled),
      distanceKm: primaryStrava.distanceKm || '',
      duration: primaryStrava.duration || '',
      pace: primaryStrava.pace || '',
      routeCategory: primaryStrava.routeCategory || '',
      routeMapUrl: primaryStrava.routeMapUrl || '',
      runnerName: primaryStrava.runnerName || row.runner_name || '',
      bibNumber: primaryStrava.bibNumber || row.bib_number || ''
    },
    stravaEntries,
    qty4R,
    qty5R,
    totalPrints,
    qtyMagnet,
    includeSoftcopy: Boolean(row.include_softcopy),
    unitPrice4R: Number(row.unit_price_4r) || 0,
    unitPrice5R: Number(row.unit_price_5r) || 0,
    unitPriceMagnet: Number(row.unit_price_magnet) || 0,
    unitPriceSoftcopy: Number(row.unit_price_softcopy) || 0,
    totalAmount: Number(row.total_amount) || 0,
    paymentMethod: row.payment_method || 'QRIS',
    paymentStatus: row.payment_status || 'pending_payment',
    paymentLocation: row.payment_location || 'field',
    paidAt: row.paid_at || null,
    paidBy: row.paid_by || '',
    salesReceiptId: row.sales_receipt_id || null,
    printerStation: stationId,
    printerStationLabel: getStationLabel(cfg, stationId),
    pickupStatus: row.pickup_status || 'waiting_payment',
    pickupBoothNote: cfg.pickupBoothNote,
    readyAt: row.ready_at || null,
    pickedUpAt: row.picked_up_at || null,
    notes: row.notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sessionCount,
    quota: {
      qty4R,
      qty5R,
      qtyMagnet,
      used4R,
      used5R,
      usedMagnet,
      remaining4R,
      remaining5R,
      remainingMagnet,
      printedSheets,
      totalDispatchedSheets: totalOrderedItemsSheets
    },
    items: formattedItems
  };
}

export function getOrderById(orderId, tenantId = null) {
  const row = tenantId
    ? db.prepare('SELECT * FROM running_orders WHERE id = ? AND tenant_id = ?').get(orderId, tenantId)
    : db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  return attachOrderDetails(row);
}

export function getOrderByGuestPassId(guestPassId) {
  if (!guestPassId) return null;
  const row = db.prepare('SELECT * FROM running_orders WHERE guest_pass_id = ? ORDER BY created_at DESC LIMIT 1').get(guestPassId);
  return attachOrderDetails(row);
}

export function getOrderByGuestToken(token) {
  if (!token) return null;
  const clean = token.includes('/gallery/g/') ? token.split('/gallery/g/')[1].split('?')[0] : String(token).trim();
  const row = db.prepare(`
    SELECT ro.*
    FROM running_orders ro
    JOIN guest_passes gp ON ro.guest_pass_id = gp.id
    WHERE gp.token_plain = ?
    ORDER BY ro.created_at DESC
    LIMIT 1
  `).get(clean);
  return attachOrderDetails(row);
}

function recordOrderPaymentToSales(orderRow, itemsSpec, actorName = 'Kru Lapangan') {
  const saleItems = [];
  if (itemsSpec.qty4R > 0) {
    saleItems.push({
      productName: 'Cetak Foto 4R (Event Lari)',
      category: 'Event Lari',
      unit: 'lembar',
      unitPrice: itemsSpec.unitPrice4R,
      quantity: itemsSpec.qty4R
    });
  }
  if (itemsSpec.qty5R > 0) {
    saleItems.push({
      productName: 'Cetak Foto 5R (Event Lari)',
      category: 'Event Lari',
      unit: 'lembar',
      unitPrice: itemsSpec.unitPrice5R,
      quantity: itemsSpec.qty5R
    });
  }
  if (itemsSpec.qtyMagnet > 0) {
    saleItems.push({
      productName: 'Add-on Magnet Foto',
      category: 'Aksesoris',
      unit: 'pcs',
      unitPrice: itemsSpec.unitPriceMagnet,
      quantity: itemsSpec.qtyMagnet
    });
  }
  if (itemsSpec.includeSoftcopy) {
    saleItems.push({
      productName: 'Softcopy / File Digital (Event Lari)',
      category: 'Digital',
      unit: 'sesi',
      unitPrice: itemsSpec.unitPriceSoftcopy,
      quantity: 1
    });
  }
  if (saleItems.length === 0) return null;

  const customerLabel = [orderRow.order_code, orderRow.runner_name, orderRow.bib_number ? `BIB ${orderRow.bib_number}` : '']
    .filter(Boolean)
    .join(' · ')
    .slice(0, 120);

  const batch = salesService.recordSaleBatch(orderRow.tenant_id, {
    eventId: orderRow.event_id,
    paymentMethod: normalizePaymentMethod(orderRow.payment_method),
    customerName: customerLabel,
    notes: itemsSpec.notes || `Order Lari ${orderRow.order_code}`,
    items: saleItems
  }, actorName);

  return batch ? batch.receiptId : null;
}

export function createRunnerOrder(eventIdOrNull, payload = {}, baseUrl = '') {
  const ev = resolveRunningEvent(eventIdOrNull);
  if (!ev) throw new Error('Event lari tidak ditemukan.');
  const runCfg = getEventRunningConfig(ev);
  if (!runCfg.enabled) {
    throw new Error('Mode Event Lari belum diaktifkan pada event ini.');
  }

  const pricing = calculateOrderPricing(runCfg, payload);
  const runnerName = sanitizeShortText(payload.runnerName || payload.runner_name || '', 60);
  const bibNumber = sanitizeShortText(payload.bibNumber || payload.bib_number || '', 24);
  const normalizedStrava = normalizeStravaEntriesFromPayload(payload, runCfg, runnerName, bibNumber, {
    allowDefaultRouteMap: true,
    requireContent: false
  });
  const stravaEnabled = normalizedStrava.stravaEnabled;
  const stravaEntries = normalizedStrava.entries;
  const primaryStrava = stravaEntries[0] || {
    routeCategory: '',
    routeMapUrl: '',
    distanceKm: '',
    duration: '',
    pace: ''
  };
  const routeCategory = primaryStrava.routeCategory;
  const routeMapUrl = primaryStrava.routeMapUrl;
  const distanceKm = primaryStrava.distanceKm;
  const duration = primaryStrava.duration;
  const pace = primaryStrava.pace;
  const stravaEntriesJson = JSON.stringify(stravaEntries);
  const paymentMethod = normalizePaymentMethod(payload.paymentMethod || 'QRIS');
  const notes = sanitizeShortText(payload.notes || '', 200);
  const orderId = 'rord_' + crypto.randomBytes(8).toString('hex');

  const createdId = runInTransaction(() => {
    const orderNumber = getNextOrderNumber(ev.id);
    const orderCode = formatOrderCode(orderNumber);
    const pass = qrService.createGuestPassRecordSync(ev.tenant_id, ev.id, 'running_order', baseUrl);

    db.prepare(`
      INSERT INTO running_orders (
        id, tenant_id, event_id, order_number, order_code, guest_pass_id, source,
        runner_name, bib_number, route_category, route_map_url,
        strava_distance_km, strava_duration, strava_pace, strava_enabled, strava_entries_json,
        qty_4r, qty_5r, qty_magnet, include_softcopy,
        unit_price_4r, unit_price_5r, unit_price_magnet, unit_price_softcopy, total_amount,
        payment_method, payment_status, payment_location, pickup_status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, 'qr_self', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_payment', 'field', 'waiting_payment', ?)
    `).run(
      orderId, ev.tenant_id, ev.id, orderNumber, orderCode, pass.id,
      runnerName, bibNumber, routeCategory, routeMapUrl,
      distanceKm, duration, pace, stravaEnabled ? 1 : 0, stravaEntriesJson,
      pricing.qty4R, pricing.qty5R, pricing.qtyMagnet, pricing.includeSoftcopy ? 1 : 0,
      pricing.unitPrice4R, pricing.unitPrice5R, pricing.unitPriceMagnet, pricing.unitPriceSoftcopy, pricing.totalAmount,
      paymentMethod, notes
    );

    return orderId;
  });

  return getOrderById(createdId);
}

function resolveValidDeviceId(deviceId) {
  if (!deviceId || typeof deviceId !== 'string') return null;
  const row = db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId);
  return row ? row.id : null;
}

function releaseHeldItemsForOrder(orderRow, baseUrl = '') {
  const heldItems = db.prepare(`
    SELECT * FROM running_order_items
    WHERE order_id = ? AND status = 'pending_payment' AND print_job_id IS NULL
    ORDER BY created_at ASC, rowid ASC
  `).all(orderRow.id);

  const dispatchedJobs = [];
  for (const item of heldItems) {
    if (!item.media_asset_id || !item.photo_session_id) continue;
    const paperCode = String(item.paper_size || '4R').toUpperCase() === '5R' ? '5x7' : '4x6';
    const station = printService.normalizePrinterStation(item.printer_station || orderRow.printer_station || '');
    const job = printService.createPrintJob(
      orderRow.tenant_id,
      orderRow.event_id,
      null,
      item.photo_session_id,
      item.media_asset_id,
      item.copies || 1,
      {
        baseUrl,
        paperSize: paperCode,
        paperConfirmed: paperCode !== '5x7',
        printerStation: station,
        runningOrderId: orderRow.id,
        runningOrderItemId: item.id,
        runningMeta: {
          orderCode: orderRow.order_code,
          runnerName: orderRow.runner_name || '',
          magnetQty: Number(item.magnet_qty) || 0,
          poseLabel: item.pose_label || ''
        }
      }
    );
    db.prepare("UPDATE running_order_items SET print_job_id = ?, status = 'queued' WHERE id = ?")
      .run(job.printJobId, item.id);
    dispatchedJobs.push(job);
  }
  return dispatchedJobs;
}

export function confirmOrderPayment(orderId, options = {}) {
  const row = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (!row) {
    const err = new Error('Pesanan tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  const ev = eventService.getEventById(row.event_id, row.tenant_id);
  if (!ev) throw new Error('Event tidak ditemukan.');

  if (!options.skipCodeCheck) {
    if (!verifyCrewCode(ev, options.crewCode)) {
      const err = new Error('Kode konfirmasi kru salah! Silakan cek kembali kode khusus event.');
      err.statusCode = 403;
      throw err;
    }
  }

  if (row.payment_status === 'cancelled') {
    throw new Error('Pesanan ini sudah dibatalkan.');
  }

  const finalMethod = options.paymentMethod ? normalizePaymentMethod(options.paymentMethod) : (row.payment_method || 'QRIS');
  const actorName = sanitizeShortText(options.actorName || 'Kru Lapangan', 60) || 'Kru Lapangan';
  const baseUrl = options.baseUrl || '';

  let releasedJobs = [];
  if (row.payment_status !== 'paid') {
    let receiptId = row.sales_receipt_id || null;
    if (!receiptId) {
      receiptId = recordOrderPaymentToSales(
        { ...row, payment_method: finalMethod },
        {
          qty4R: Number(row.qty_4r) || 0,
          qty5R: Number(row.qty_5r) || 0,
          qtyMagnet: Number(row.qty_magnet) || 0,
          includeSoftcopy: Boolean(row.include_softcopy),
          unitPrice4R: Number(row.unit_price_4r) || 0,
          unitPrice5R: Number(row.unit_price_5r) || 0,
          unitPriceMagnet: Number(row.unit_price_magnet) || 0,
          unitPriceSoftcopy: Number(row.unit_price_softcopy) || 0
        },
        actorName
      );
    }

    const existingItemsCount = db.prepare("SELECT COUNT(*) as c FROM running_order_items WHERE order_id = ? AND status != 'cancelled'").get(row.id)?.c || 0;
    const hasPhotoSession = row.guest_pass_id
      ? (db.prepare('SELECT COUNT(*) as c FROM photo_sessions WHERE guest_pass_id = ?').get(row.guest_pass_id)?.c || 0) > 0
      : false;
    const nextPickup = existingItemsCount > 0
      ? 'printing'
      : (hasPhotoSession ? 'photo_taken' : 'waiting_photo');

    db.prepare(`
      UPDATE running_orders
      SET payment_status = 'paid',
          payment_method = ?,
          paid_at = datetime('now'),
          paid_by = ?,
          sales_receipt_id = COALESCE(sales_receipt_id, ?),
          pickup_status = CASE WHEN pickup_status IN ('waiting_payment', 'waiting_photo') THEN ? ELSE pickup_status END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(finalMethod, actorName, receiptId, nextPickup, row.id);

    const updatedRow = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(row.id);
    releasedJobs = releaseHeldItemsForOrder(updatedRow, baseUrl);
  }

  return {
    order: getOrderById(row.id),
    releasedJobs
  };
}

export function resolveRunnerOrderForMingle(eventId, rawQuery) {
  const q = String(rawQuery || '').trim();
  if (!q) return null;

  // 1. Jika berbentuk URL atau token guest pass (gst_...)
  const cleanToken = q.includes('/gallery/g/') ? q.split('/gallery/g/')[1].split('?')[0] : q;
  if (cleanToken.startsWith('gst_')) {
    const byToken = db.prepare(`
      SELECT ro.*
      FROM running_orders ro
      JOIN guest_passes gp ON ro.guest_pass_id = gp.id
      WHERE gp.token_plain = ? ${eventId ? 'AND ro.event_id = ?' : ''}
      ORDER BY ro.created_at DESC
      LIMIT 1
    `).get(...(eventId ? [cleanToken, eventId] : [cleanToken]));
    if (byToken) return attachOrderDetails(byToken);
  }

  // 2. Cek berdasarkan order_id
  const byId = db.prepare(`SELECT * FROM running_orders WHERE id = ? ${eventId ? 'AND event_id = ?' : ''}`).get(...(eventId ? [q, eventId] : [q]));
  if (byId) return attachOrderDetails(byId);

  // 3. Cek berdasarkan nomor/kode order (RUN-014, #014, 014, 14)
  const digitsMatch = q.match(/^(?:run[-_\s]*)?#?0*(\d+)$/i);
  if (digitsMatch) {
    const num = parseInt(digitsMatch[1], 10);
    const byNum = db.prepare(`
      SELECT * FROM running_orders
      WHERE order_number = ? ${eventId ? 'AND event_id = ?' : ''}
      ORDER BY created_at DESC LIMIT 1
    `).get(...(eventId ? [num, eventId] : [num]));
    if (byNum) return attachOrderDetails(byNum);
  }

  // 4. Pencarian parsial berdasarkan kode / nama / BIB
  const like = `%${q}%`;
  const bySearch = db.prepare(`
    SELECT * FROM running_orders
    WHERE ${eventId ? 'event_id = ? AND' : ''} (
      UPPER(order_code) LIKE UPPER(?)
      OR LOWER(runner_name) LIKE LOWER(?)
      OR LOWER(bib_number) LIKE LOWER(?)
    )
    ORDER BY order_number DESC
    LIMIT 1
  `).get(...(eventId ? [eventId, like, like, like] : [like, like, like]));
  return attachOrderDetails(bySearch);
}

export function dispatchOrderPrintItem(orderId, input = {}) {
  const row = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (!row) {
    const err = new Error('Order pelari tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  if (row.payment_status === 'cancelled') {
    throw new Error('Order sudah dibatalkan.');
  }

  const order = attachOrderDetails(row);
  const paperSize = String(input.paperSize || '4R').toUpperCase() === '5R' ? '5R' : '4R';
  const copies = clampInt(input.copies, 1, 20, 1);
  const magnetQty = clampInt(input.magnetQty ?? 0, 0, copies, 0);
  const printerStation = printService.normalizePrinterStation(input.printerStation || input.station || row.printer_station || '');
  const poseLabel = sanitizeShortText(input.poseLabel || '', 60);
  const mediaAssetId = input.mediaAssetId ? String(input.mediaAssetId).trim() : null;
  const photoSessionId = input.photoSessionId ? String(input.photoSessionId).trim() : null;
  const allowOverQuota = Boolean(input.allowOverQuota);

  if (!mediaAssetId || !photoSessionId) {
    throw new Error('Foto hasil belum tersimpan di server. Tunggu sinkronisasi selesai.');
  }

  if (row.payment_status === 'paid' && !allowOverQuota) {
    const availPaper = paperSize === '5R' ? order.quota.remaining5R : order.quota.remaining4R;
    if (copies > availPaper) {
      throw new Error(`Sisa kuota cetak ${paperSize} tinggal ${availPaper} lembar. Gunakan tombol "+ Tambah Order" jika pelari ingin tambah cetak.`);
    }
    if (magnetQty > order.quota.remainingMagnet) {
      throw new Error(`Sisa kuota Add-on Magnet tinggal ${order.quota.remainingMagnet} pcs.`);
    }
  }

  const itemId = 'roitem_' + crypto.randomBytes(8).toString('hex');
  const isPaid = row.payment_status === 'paid';
  let printJob = null;

  if (isPaid) {
    const paperCode = paperSize === '5R' ? '5x7' : '4x6';
    printJob = printService.createPrintJob(
      row.tenant_id,
      row.event_id,
      resolveValidDeviceId(input.deviceId),
      photoSessionId,
      mediaAssetId,
      copies,
      {
        baseUrl: input.baseUrl || '',
        paperSize: paperCode,
        paperConfirmed: Boolean(input.paperConfirmed) || paperCode !== '5x7',
        printerStation,
        runningOrderId: row.id,
        runningOrderItemId: itemId,
        runningMeta: {
          orderCode: row.order_code,
          runnerName: row.runner_name || '',
          magnetQty,
          poseLabel
        }
      }
    );
  }

  db.prepare(`
    INSERT INTO running_order_items (
      id, order_id, tenant_id, event_id, photo_session_id, media_asset_id,
      paper_size, copies, magnet_qty, printer_station, print_job_id, pose_label, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    itemId, row.id, row.tenant_id, row.event_id, photoSessionId, mediaAssetId,
    paperSize, copies, magnetQty, printerStation,
    printJob ? printJob.printJobId : null,
    poseLabel,
    isPaid ? 'queued' : 'pending_payment'
  );

  db.prepare(`
    UPDATE running_orders
    SET printer_station = CASE WHEN ? != '' THEN ? ELSE printer_station END,
        pickup_status = CASE
          WHEN payment_status = 'paid' AND pickup_status IN ('waiting_photo', 'photo_taken') THEN 'printing'
          ELSE pickup_status
        END,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(printerStation, printerStation, row.id);

  return {
    itemId,
    printJob,
    heldForPayment: !isPaid,
    order: getOrderById(row.id)
  };
}

export function createWalkinOrderFromMingle(eventId, payload = {}, baseUrl = '') {
  const ev = eventService.getEventById(eventId);
  if (!ev) throw new Error('Event tidak ditemukan.');
  const runCfg = getEventRunningConfig(ev);
  if (!runCfg.enabled) {
    throw new Error('Mode Event Lari belum diaktifkan pada event ini.');
  }

  const paymentLocation = payload.paymentLocation === 'booth' ? 'booth' : 'field';
  const paymentMethod = normalizePaymentMethod(payload.paymentMethod || 'Tunai');

  if (paymentLocation === 'field' && !payload.skipCodeCheck) {
    if (!verifyCrewCode(ev, payload.crewCode)) {
      const err = new Error('Kode konfirmasi kru salah! Masukkan kode khusus kru untuk pembayaran lunas di Mingle.');
      err.statusCode = 403;
      throw err;
    }
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  let qty4R = 0;
  let qty5R = 0;
  let qtyMagnet = 0;
  const cleanItems = rawItems
    .filter(it => it && it.mediaAssetId && it.photoSessionId)
    .slice(0, 20)
    .map((it, idx) => {
      const paperSize = String(it.paperSize || '4R').toUpperCase() === '5R' ? '5R' : '4R';
      const copies = clampInt(it.copies, 1, 20, 1);
      const magnetQty = clampInt(it.magnetQty ?? 0, 0, copies, 0);
      if (paperSize === '5R') qty5R += copies;
      else qty4R += copies;
      qtyMagnet += magnetQty;
      return {
        photoSessionId: String(it.photoSessionId).trim(),
        mediaAssetId: String(it.mediaAssetId).trim(),
        paperSize,
        copies,
        magnetQty,
        poseLabel: sanitizeShortText(it.poseLabel || `Foto #${idx + 1}`, 60)
      };
    });

  const includeSoftcopy = Boolean(runCfg.softcopyEnabled && payload.includeSoftcopy && cleanItems.length === 0);
  if (cleanItems.length === 0 && !includeSoftcopy) {
    throw new Error('Tambahkan minimal 1 foto cetak (4R/5R) atau pilih Softcopy Digital.');
  }

  const pricing = calculateOrderPricing(runCfg, { qty4R, qty5R, qtyMagnet, includeSoftcopy });
  const runnerName = sanitizeShortText(payload.runnerName || '', 60);
  const bibNumber = sanitizeShortText(payload.bibNumber || '', 24);
  const normalizedStrava = normalizeStravaEntriesFromPayload(
    { ...payload, stravaEnabled: Boolean(payload.stravaEnabled) },
    runCfg,
    runnerName,
    bibNumber,
    { allowDefaultRouteMap: false, requireContent: true }
  );
  const stravaEnabled = normalizedStrava.stravaEnabled;
  const stravaEntries = normalizedStrava.entries;
  const primaryStrava = stravaEntries[0] || {
    routeCategory: '',
    routeMapUrl: '',
    distanceKm: '',
    duration: '',
    pace: ''
  };
  const routeCategory = primaryStrava.routeCategory;
  const routeMapUrl = primaryStrava.routeMapUrl;
  const distanceKm = primaryStrava.distanceKm;
  const duration = primaryStrava.duration;
  const pace = primaryStrava.pace;
  const stravaEntriesJson = JSON.stringify(stravaEntries);
  const printerStation = printService.normalizePrinterStation(payload.printerStation || payload.station || '');
  const actorName = sanitizeShortText(payload.actorName || 'Kru Mingle', 60) || 'Kru Mingle';

  // Pakai guest_pass_id dari sesi yang sudah ada jika valid, atau buat baru
  let guestPassId = payload.guestPassId ? String(payload.guestPassId).trim() : null;
  if (guestPassId) {
    const exists = db.prepare('SELECT id FROM guest_passes WHERE id = ?').get(guestPassId);
    if (!exists) guestPassId = null;
  }

  const orderId = 'rord_' + crypto.randomBytes(8).toString('hex');
  const isPaidNow = paymentLocation === 'field';

  runInTransaction(() => {
    const orderNumber = getNextOrderNumber(ev.id);
    const orderCode = formatOrderCode(orderNumber);
    if (!guestPassId) {
      const pass = qrService.createGuestPassRecordSync(ev.tenant_id, ev.id, 'running_walkin', baseUrl);
      guestPassId = pass.id;
    }

    // Pastikan semua sesi item terhubung ke guestPassId ini
    const sessionIds = Array.from(new Set([
      ...(payload.photoSessionId ? [String(payload.photoSessionId).trim()] : []),
      ...cleanItems.map(i => i.photoSessionId)
    ].filter(Boolean)));
    for (const sid of sessionIds) {
      db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(guestPassId, sid);
    }

    const pickupStatus = isPaidNow
      ? (cleanItems.length > 0 ? 'printing' : 'photo_taken')
      : 'waiting_payment';

    db.prepare(`
      INSERT INTO running_orders (
        id, tenant_id, event_id, order_number, order_code, guest_pass_id, source,
        runner_name, bib_number, route_category, route_map_url,
        strava_distance_km, strava_duration, strava_pace, strava_enabled, strava_entries_json,
        qty_4r, qty_5r, qty_magnet, include_softcopy,
        unit_price_4r, unit_price_5r, unit_price_magnet, unit_price_softcopy, total_amount,
        payment_method, payment_status, payment_location, paid_at, paid_by,
        printer_station, pickup_status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId, ev.tenant_id, ev.id, orderNumber, orderCode, guestPassId,
      isPaidNow ? 'mingle_walkin' : 'booth_walkin',
      runnerName, bibNumber, routeCategory, routeMapUrl,
      distanceKm, duration, pace, stravaEnabled ? 1 : 0, stravaEntriesJson,
      pricing.qty4R, pricing.qty5R, pricing.qtyMagnet, pricing.includeSoftcopy ? 1 : 0,
      pricing.unitPrice4R, pricing.unitPrice5R, pricing.unitPriceMagnet, pricing.unitPriceSoftcopy, pricing.totalAmount,
      paymentMethod,
      isPaidNow ? 'paid' : 'pending_payment',
      paymentLocation,
      isPaidNow ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null,
      isPaidNow ? actorName : '',
      printerStation,
      pickupStatus,
      sanitizeShortText(payload.notes || '', 200)
    );
  });

  const createdRow = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (isPaidNow) {
    const receiptId = recordOrderPaymentToSales(createdRow, pricing, actorName);
    if (receiptId) {
      db.prepare('UPDATE running_orders SET sales_receipt_id = ? WHERE id = ?').run(receiptId, orderId);
    }
  }

  const dispatchedJobs = [];
  for (const it of cleanItems) {
    const res = dispatchOrderPrintItem(orderId, {
      photoSessionId: it.photoSessionId,
      mediaAssetId: it.mediaAssetId,
      paperSize: it.paperSize,
      copies: it.copies,
      magnetQty: it.magnetQty,
      printerStation,
      poseLabel: it.poseLabel,
      baseUrl,
      allowOverQuota: true
    });
    if (res.printJob) dispatchedJobs.push(res.printJob);
  }

  return {
    order: getOrderById(orderId),
    dispatchedJobs,
    heldForPayment: !isPaidNow
  };
}

export function addOrderTopUp(orderId, input = {}) {
  const row = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (!row) {
    const err = new Error('Order tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  const ev = eventService.getEventById(row.event_id, row.tenant_id);
  if (!ev) throw new Error('Event tidak ditemukan.');
  const runCfg = getEventRunningConfig(ev);

  if (!input.skipCodeCheck && !verifyCrewCode(ev, input.crewCode)) {
    const err = new Error('Kode konfirmasi kru salah!');
    err.statusCode = 403;
    throw err;
  }

  const add4R = clampInt(input.add4R ?? 0, 0, 30, 0);
  const add5R = clampInt(input.add5R ?? 0, 0, 30, 0);
  const maxNewMagnet = (Number(row.qty_4r) + Number(row.qty_5r) + add4R + add5R) - (Number(row.qty_magnet) || 0);
  const addMagnet = Math.min(Math.max(0, maxNewMagnet), clampInt(input.addMagnet ?? 0, 0, 30, 0));

  if (add4R === 0 && add5R === 0 && addMagnet === 0) {
    throw new Error('Pilih minimal 1 tambahan cetak atau magnet.');
  }

  const addAmount = (add4R * runCfg.price4R) + (add5R * runCfg.price5R) + (addMagnet * runCfg.priceMagnet);
  const method = normalizePaymentMethod(input.paymentMethod || row.payment_method || 'Tunai');
  const actorName = sanitizeShortText(input.actorName || 'Kru Mingle', 60) || 'Kru Mingle';

  db.prepare(`
    UPDATE running_orders
    SET qty_4r = qty_4r + ?,
        qty_5r = qty_5r + ?,
        qty_magnet = qty_magnet + ?,
        total_amount = total_amount + ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(add4R, add5R, addMagnet, addAmount, row.id);

  if (row.payment_status === 'paid') {
    recordOrderPaymentToSales(
      { ...row, payment_method: method },
      {
        qty4R: add4R,
        qty5R: add5R,
        qtyMagnet: addMagnet,
        includeSoftcopy: false,
        unitPrice4R: runCfg.price4R,
        unitPrice5R: runCfg.price5R,
        unitPriceMagnet: runCfg.priceMagnet,
        unitPriceSoftcopy: 0,
        notes: `Tambahan Order ${row.order_code}`
      },
      actorName
    );
  }

  return {
    addedAmount: addAmount,
    order: getOrderById(row.id)
  };
}

export function updateOrderPickupStatus(orderId, nextStatus, options = {}) {
  const row = options.tenantId
    ? db.prepare('SELECT * FROM running_orders WHERE id = ? AND tenant_id = ?').get(orderId, options.tenantId)
    : db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (!row) {
    const err = new Error('Order tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }

  const allowed = new Set(['waiting_payment', 'waiting_photo', 'photo_taken', 'printing', 'ready_for_pickup', 'picked_up']);
  if (!allowed.has(nextStatus)) {
    throw new Error('Status pickup tidak valid.');
  }

  const station = printService.normalizePrinterStation(options.printerStation || options.station || '');
  const readySql = nextStatus === 'ready_for_pickup' ? "ready_at = COALESCE(ready_at, datetime('now'))," : '';
  const pickedSql = nextStatus === 'picked_up' ? "picked_up_at = COALESCE(picked_up_at, datetime('now'))," : '';

  db.prepare(`
    UPDATE running_orders
    SET pickup_status = ?,
        ${readySql}
        ${pickedSql}
        printer_station = CASE WHEN ? != '' THEN ? ELSE printer_station END,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(nextStatus, station, station, row.id);

  if (nextStatus === 'ready_for_pickup' || nextStatus === 'picked_up') {
    try {
      db.prepare("UPDATE running_order_items SET status = 'printed' WHERE order_id = ? AND status = 'queued'").run(row.id);
    } catch (e) {}
  }

  return getOrderById(row.id);
}

export function cancelRunnerOrder(orderId, tenantId = null) {
  const row = tenantId
    ? db.prepare('SELECT * FROM running_orders WHERE id = ? AND tenant_id = ?').get(orderId, tenantId)
    : db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (!row) {
    const err = new Error('Order tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  db.prepare("UPDATE running_orders SET payment_status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(row.id);
  db.prepare("UPDATE running_order_items SET status = 'cancelled' WHERE order_id = ?").run(row.id);
  return getOrderById(row.id);
}

export function markOrderPhotoTakenByPass(guestPassId) {
  if (!guestPassId) return;
  try {
    db.prepare(`
      UPDATE running_orders
      SET pickup_status = 'photo_taken', updated_at = datetime('now')
      WHERE guest_pass_id = ? AND payment_status = 'paid' AND pickup_status = 'waiting_photo'
    `).run(guestPassId);
  } catch (e) {}
}

/**
 * Endpoint super ringan (< 250 byte) untuk polling status pembayaran / status pickup di HP pelari.
 * Tidak memuat daftar media agar VPS 1 GB kuat melayani 1.000+ pelari!
 */
export function getLightweightOrderStatus({ orderId = null, token = null } = {}) {
  let row = null;
  if (orderId) {
    row = db.prepare(`
      SELECT ro.id, ro.event_id, ro.order_code, ro.runner_name, ro.payment_status, ro.payment_method,
             ro.total_amount, ro.pickup_status, ro.printer_station, ro.ready_at, ro.picked_up_at,
             ro.qty_4r, ro.qty_5r, ro.qty_magnet, ro.include_softcopy,
             gp.token_plain as guest_token
      FROM running_orders ro
      LEFT JOIN guest_passes gp ON ro.guest_pass_id = gp.id
      WHERE ro.id = ?
    `).get(orderId);
  } else if (token) {
    const clean = token.includes('/gallery/g/') ? token.split('/gallery/g/')[1].split('?')[0] : String(token).trim();
    row = db.prepare(`
      SELECT ro.id, ro.event_id, ro.order_code, ro.runner_name, ro.payment_status, ro.payment_method,
             ro.total_amount, ro.pickup_status, ro.printer_station, ro.ready_at, ro.picked_up_at,
             ro.qty_4r, ro.qty_5r, ro.qty_magnet, ro.include_softcopy,
             gp.token_plain as guest_token
      FROM running_orders ro
      JOIN guest_passes gp ON ro.guest_pass_id = gp.id
      WHERE gp.token_plain = ?
      ORDER BY ro.created_at DESC LIMIT 1
    `).get(clean);
  }
  if (!row) return null;

  const ev = eventService.getEventById(row.event_id);
  const runCfg = getEventRunningConfig(ev);
  const counts = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN roi.status != 'cancelled' THEN roi.copies ELSE 0 END), 0) as dispatched_sheets,
      COALESCE(SUM(CASE WHEN roi.status = 'printed' OR pj.state = 'completed' THEN roi.copies ELSE 0 END), 0) as printed_sheets
    FROM running_order_items roi
    LEFT JOIN print_jobs pj ON roi.print_job_id = pj.id
    WHERE roi.order_id = ?
  `).get(row.id);

  return {
    id: row.id,
    orderCode: row.order_code,
    runnerName: row.runner_name || '',
    paymentStatus: row.payment_status,
    paymentMethod: row.payment_method,
    totalAmount: Number(row.total_amount) || 0,
    pickupStatus: row.pickup_status,
    printerStation: row.printer_station || '',
    printerStationLabel: getStationLabel(runCfg, row.printer_station || ''),
    pickupBoothNote: runCfg.pickupBoothNote,
    qty4R: Number(row.qty_4r) || 0,
    qty5R: Number(row.qty_5r) || 0,
    qtyMagnet: Number(row.qty_magnet) || 0,
    includeSoftcopy: Boolean(row.include_softcopy),
    dispatchedSheets: Number(counts?.dispatched_sheets) || 0,
    printedSheets: Number(counts?.printed_sheets) || 0,
    readyAt: row.ready_at || null,
    pickedUpAt: row.picked_up_at || null,
    guestToken: row.guest_token || null,
    galleryUrl: row.guest_token ? `/gallery/g/${row.guest_token}` : null
  };
}

export function reprintOrderItem(itemId, options = {}) {
  const item = db.prepare('SELECT * FROM running_order_items WHERE id = ?').get(itemId);
  if (!item) {
    const err = new Error('Item foto cetak tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  const order = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(item.order_id);
  if (!order) {
    const err = new Error('Order tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  if (order.payment_status !== 'paid') {
    const err = new Error('Order belum lunas. Konfirmasi pembayaran terlebih dahulu sebelum mencetak.');
    err.statusCode = 400;
    throw err;
  }

  const copies = clampInt(options.copies ?? 1, 1, 20, 1);
  const targetStation = printService.normalizePrinterStation(options.printerStation || item.printer_station || order.printer_station || '');
  const chosenPaper = String(options.paperSize || item.paper_size || '4R').toUpperCase();
  const paperCode = (chosenPaper === '5R' || chosenPaper === '5X7') ? '5x7' : '4x6';
  const completedLocally = Boolean(options.completedLocally);

  let printJob;
  if (item.print_job_id) {
    printJob = printService.reprintJob(item.print_job_id, order.tenant_id, options.operatorId || null, copies, {
      baseUrl: options.baseUrl || '',
      paperSize: paperCode,
      paperConfirmed: options.paperConfirmed !== undefined ? Boolean(options.paperConfirmed) : (paperCode !== '5x7'),
      completedLocally,
      printerStation: targetStation
    });
  } else {
    printJob = printService.createPrintJob(
      order.tenant_id,
      order.event_id,
      null,
      item.photo_session_id,
      item.media_asset_id,
      copies,
      {
        baseUrl: options.baseUrl || '',
        paperSize: paperCode,
        paperConfirmed: options.paperConfirmed !== undefined ? Boolean(options.paperConfirmed) : (paperCode !== '5x7'),
        completedLocally,
        printerStation: targetStation,
        runningOrderId: order.id,
        runningOrderItemId: item.id,
        runningMeta: {
          orderCode: order.order_code,
          runnerName: order.runner_name || '',
          magnetQty: Number(item.magnet_qty) || 0,
          poseLabel: item.pose_label || ''
        }
      }
    );
    db.prepare("UPDATE running_order_items SET print_job_id = ?, status = ? WHERE id = ?")
      .run(printJob.printJobId, completedLocally ? 'printed' : 'queued', item.id);
  }
  if (completedLocally) {
    db.prepare("UPDATE running_order_items SET status = 'printed' WHERE id = ?").run(item.id);
  }

  db.prepare(`
    UPDATE running_orders
    SET pickup_status = CASE WHEN pickup_status = 'ready_for_pickup' THEN 'printing' ELSE pickup_status END,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(order.id);

  return {
    printJob,
    order: getOrderById(order.id)
  };
}

export async function getOrderDynamicQris(orderId, options = {}) {
  const row = db.prepare('SELECT * FROM running_orders WHERE id = ?').get(orderId);
  if (!row) {
    const err = new Error('Order tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  const ev = eventService.getEventById(row.event_id, row.tenant_id);
  const runCfg = getEventRunningConfig(ev);
  const amount = Math.round(Number(row.total_amount) || 0);

  if (runCfg.qrisPayload && amount > 0) {
    const built = await qrisService.generateDynamicQrisDataUrl(runCfg.qrisPayload, amount, options);
    return {
      hasDynamicQris: true,
      orderId: row.id,
      orderCode: row.order_code,
      runnerName: row.runner_name || '',
      amount: built.amount,
      merchantName: runCfg.qrisAccountName || built.merchantName || 'Mafaza Photobooth',
      qrisMerchantName: built.merchantName || '',
      merchantCity: built.merchantCity || '',
      qrDataUrl: built.qrDataUrl,
      fallbackImageUrl: runCfg.qrisImageUrl || ''
    };
  }

  return {
    hasDynamicQris: false,
    orderId: row.id,
    orderCode: row.order_code,
    runnerName: row.runner_name || '',
    amount,
    merchantName: runCfg.qrisAccountName || 'Mafaza Photobooth',
    qrisMerchantName: '',
    merchantCity: '',
    qrDataUrl: null,
    fallbackImageUrl: runCfg.qrisImageUrl || ''
  };
}

export function listEventOrders(eventId, tenantId = null, filters = {}) {
  const ev = eventService.getEventById(eventId, tenantId);
  if (!ev) return { orders: [], summary: { total: 0, pendingPayment: 0, waitingPhoto: 0, printing: 0, readyForPickup: 0, pickedUp: 0, totalRevenue: 0, total4R: 0, total5R: 0, totalMagnet: 0 } };
  const runCfg = getEventRunningConfig(ev);

  const where = ['event_id = ?'];
  const params = [ev.id];
  if (tenantId) {
    where.push('tenant_id = ?');
    params.push(tenantId);
  }

  const station = printService.normalizePrinterStation(filters.station || '');
  if (station) {
    where.push("(printer_station = ? OR EXISTS (SELECT 1 FROM running_order_items roi WHERE roi.order_id = running_orders.id AND roi.printer_station = ?))");
    params.push(station, station);
  }

  const statusFilter = String(filters.status || '').trim();
  if (statusFilter === 'pending_payment') {
    where.push("payment_status = 'pending_payment'");
  } else if (statusFilter === 'waiting_photo') {
    where.push("payment_status = 'paid' AND pickup_status = 'waiting_photo'");
  } else if (statusFilter === 'printing') {
    where.push("payment_status = 'paid' AND pickup_status IN ('photo_taken', 'printing')");
  } else if (statusFilter === 'ready_for_pickup') {
    where.push("pickup_status = 'ready_for_pickup'");
  } else if (statusFilter === 'picked_up') {
    where.push("pickup_status = 'picked_up'");
  } else if (statusFilter !== 'all_with_cancelled') {
    where.push("payment_status != 'cancelled'");
  }

  const search = String(filters.q || filters.search || '').trim();
  if (search) {
    const like = `%${search}%`;
    where.push('(UPPER(order_code) LIKE UPPER(?) OR LOWER(runner_name) LIKE LOWER(?) OR LOWER(bib_number) LIKE LOWER(?))');
    params.push(like, like, like);
  }

  const limit = clampInt(filters.limit, 1, 300, 120);
  const rows = db.prepare(`
    SELECT * FROM running_orders
    WHERE ${where.join(' AND ')}
    ORDER BY
      CASE
        WHEN pickup_status = 'printing' THEN 1
        WHEN payment_status = 'pending_payment' AND source = 'booth_walkin' THEN 2
        WHEN pickup_status = 'ready_for_pickup' THEN 3
        WHEN payment_status = 'pending_payment' THEN 4
        WHEN pickup_status = 'waiting_photo' THEN 5
        WHEN pickup_status = 'photo_taken' THEN 6
        ELSE 7
      END ASC,
      order_number DESC
    LIMIT ?
  `).all(...params, limit);

  const agg = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN payment_status = 'pending_payment' THEN 1 ELSE 0 END) as pending_payment,
      SUM(CASE WHEN payment_status = 'paid' AND pickup_status = 'waiting_photo' THEN 1 ELSE 0 END) as waiting_photo,
      SUM(CASE WHEN payment_status = 'paid' AND pickup_status IN ('photo_taken', 'printing') THEN 1 ELSE 0 END) as printing,
      SUM(CASE WHEN pickup_status = 'ready_for_pickup' THEN 1 ELSE 0 END) as ready_for_pickup,
      SUM(CASE WHEN pickup_status = 'picked_up' THEN 1 ELSE 0 END) as picked_up,
      SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as total_revenue,
      SUM(CASE WHEN payment_status = 'paid' THEN qty_4r ELSE 0 END) as total_4r,
      SUM(CASE WHEN payment_status = 'paid' THEN qty_5r ELSE 0 END) as total_5r,
      SUM(CASE WHEN payment_status = 'paid' THEN qty_magnet ELSE 0 END) as total_magnet
    FROM running_orders
    WHERE event_id = ? AND payment_status != 'cancelled'
  `).get(ev.id);

  return {
    eventId: ev.id,
    eventName: ev.name,
    runningEnabled: Boolean(runCfg.enabled),
    stations: runCfg.stations,
    summary: {
      total: Number(agg?.total) || 0,
      pendingPayment: Number(agg?.pending_payment) || 0,
      waitingPhoto: Number(agg?.waiting_photo) || 0,
      printing: Number(agg?.printing) || 0,
      readyForPickup: Number(agg?.ready_for_pickup) || 0,
      pickedUp: Number(agg?.picked_up) || 0,
      totalRevenue: Number(agg?.total_revenue) || 0,
      total4R: Number(agg?.total_4r) || 0,
      total5R: Number(agg?.total_5r) || 0,
      totalMagnet: Number(agg?.total_magnet) || 0
    },
    orders: rows.map(r => attachOrderDetails(r, runCfg))
  };
}
