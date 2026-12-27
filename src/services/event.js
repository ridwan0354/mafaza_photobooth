import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/database.js';

export function getMasterAdminPassword() {
  return (process.env.MASTER_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || '99313354').trim();
}

export function normalizeAccessCode(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim();
}

export function validateEventAccessCode(tenantId, rawCode, { excludeEventId = null, allowEmpty = false } = {}) {
  const code = normalizeAccessCode(rawCode);
  if (!code) {
    if (allowEmpty) return null;
    throw new Error('Kode rahasia akses event wajib diisi (minimal 4 karakter).');
  }
  if (code.length < 4 || code.length > 32) {
    throw new Error('Kode rahasia event harus terdiri dari 4 sampai 32 karakter.');
  }
  if (/\s/.test(code)) {
    throw new Error('Kode rahasia event tidak boleh mengandung spasi.');
  }
  const master = getMasterAdminPassword();
  if (master && code === master) {
    throw new Error('Kode rahasia event tidak boleh sama dengan Kode Master/Owner.');
  }
  const existing = excludeEventId
    ? db.prepare('SELECT id, name FROM events WHERE tenant_id = ? AND access_code = ? AND id != ?').get(tenantId, code, excludeEventId)
    : db.prepare('SELECT id, name FROM events WHERE tenant_id = ? AND access_code = ?').get(tenantId, code);
  if (existing) {
    throw new Error(`Kode rahasia "${code}" sudah dipakai oleh event "${existing.name}". Buat kode baru yang berbeda.`);
  }
  return code;
}

export function generateUniqueAccessCode(tenantId) {
  const master = getMasterAdminPassword();
  for (let i = 0; i < 30; i++) {
    const num = String(100000 + crypto.randomInt(0, 900000));
    if (num === master) continue;
    const clash = db.prepare('SELECT id FROM events WHERE tenant_id = ? AND access_code = ?').get(tenantId, num);
    if (!clash) return num;
  }
  return 'EV' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

export function findEventByAccessCode(rawCode, tenantId = null) {
  const input = normalizeAccessCode(rawCode);
  if (!input) return null;
  const rows = tenantId
    ? db.prepare("SELECT * FROM events WHERE tenant_id = ? AND access_code IS NOT NULL AND access_code != ''").all(tenantId)
    : db.prepare("SELECT * FROM events WHERE access_code IS NOT NULL AND access_code != ''").all();
  const bufIn = Buffer.from(input, 'utf8');
  for (const row of rows) {
    const candidate = normalizeAccessCode(row.access_code);
    const bufCand = Buffer.from(candidate, 'utf8');
    if (bufCand.length > 0 && bufIn.length === bufCand.length && crypto.timingSafeEqual(bufIn, bufCand)) {
      return {
        ...row,
        config: JSON.parse(row.config_json || '{}')
      };
    }
  }
  return null;
}

export function getEvents(tenantId) {
  return db.prepare('SELECT * FROM events WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId).map(e => ({
    ...e,
    config: JSON.parse(e.config_json)
  }));
}

export function getEventById(eventId, tenantId = null) {
  let query = 'SELECT * FROM events WHERE id = ?';
  const params = [eventId];
  if (tenantId) {
    query += ' AND tenant_id = ?';
    params.push(tenantId);
  }
  const event = db.prepare(query).get(...params);
  if (!event) return null;
  return {
    ...event,
    config: JSON.parse(event.config_json)
  };
}

export function createEvent(tenantId, data) {
  const eventId = 'event_' + crypto.randomBytes(8).toString('hex');

  // Format Tanggal Acara (YYYY-MM-DD)
  let eventDate = data.eventDate;
  if (!eventDate) {
    if (data.startsAt) {
      eventDate = data.startsAt.split('T')[0];
    } else {
      eventDate = new Date().toISOString().split('T')[0];
    }
  }

  const eventTime = data.eventTime || '08:00';
  const timezone = data.timezone || 'Asia/Makassar';

  const startsAt = `${eventDate} ${eventTime}:00`;
  const endsAt = `${eventDate} 23:59:59`;

  // Hitung tanggal otomatis hapus foto: Tepat 1 Tahun setelah tanggal acara selesai
  const [year, month, day] = eventDate.split('-').map(Number);
  const nextYear = year + 1;
  const autoDeleteAtDate = new Date(Date.UTC(nextYear, month - 1, day, 23, 59, 59));
  const autoDeleteAt = autoDeleteAtDate.toISOString();

  // Berapa kali cekrek foto (default: 3 kali cekrek)
  const shotsCount = parseInt(data.shotsCount) || 3;

  const defaultConfig = {
    eventDate: eventDate,
    eventTime: eventTime,
    timezone: timezone,
    autoDeleteAt: autoDeleteAt,
    retentionYears: 1,
    shotsCount: shotsCount,
    countdownSeconds: parseInt(data.countdownSeconds) || 3,
    enabledModes: data.enabledModes || ['single', 'strip', 'collage', 'gif'],
    soundEffects: data.soundEffects !== false,
    flashScreen: data.flashScreen !== false,
    maxCopiesPerSession: parseInt(data.maxCopiesPerSession) || 2,
    qrRequirement: data.qrRequirement || 'disabled',
    idleTimeoutSeconds: data.idleTimeoutSeconds || 30,
    pinLock: data.pinLock || '1234',
    welcomeHeadline: data.welcomeHeadline || 'Abadikan Momen Spesialmu Di Sini! 😊',
    welcomeBtnText: data.welcomeBtnText || 'Mulai Foto ➔',
    defaultPhotoFilter: data.defaultPhotoFilter || 'normal',
    livePhotoFilter: Boolean(data.livePhotoFilter),
    showServerPrint: data.showServerPrint !== false,
    kioskBackground: data.kioskBackground || {
      type: 'default',
      url: '',
      overlayOpacity: 35
    },
    uploadedBackgrounds: data.uploadedBackgrounds || [],
    themeTokens: data.themeTokens || {
      welcomeTitle: data.name,
      welcomeSubtitle: `Photobooth Event • ${eventDate}`,
      bgGradient: 'from-pink-500 via-purple-500 to-indigo-500',
      ctaText: 'Mulai Foto'
    }
  };

  const hasExplicitAccessCode = (data.accessCode !== undefined || data.access_code !== undefined);
  const rawAccessCode = data.accessCode !== undefined ? data.accessCode : data.access_code;
  const accessCode = hasExplicitAccessCode
    ? validateEventAccessCode(tenantId, rawAccessCode, { allowEmpty: false })
    : generateUniqueAccessCode(tenantId);

  // Pastikan Event Utama Global sudah terpancang ke event lama sebelum event paralel baru disisipkan
  try {
    const tenantRow = db.prepare('SELECT brand_config_json FROM tenants WHERE id = ?').get(tenantId);
    if (tenantRow) {
      let cfg = {};
      try { cfg = JSON.parse(tenantRow.brand_config_json || '{}') || {}; } catch (e) { cfg = {}; }
      const pinnedExists = cfg.activeEventId
        ? db.prepare('SELECT id FROM events WHERE id = ? AND tenant_id = ?').get(cfg.activeEventId, tenantId)
        : null;
      if (!pinnedExists) {
        const prevLatest = db.prepare('SELECT id FROM events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1').get(tenantId);
        if (prevLatest) {
          cfg.activeEventId = prevLatest.id;
          db.prepare('UPDATE tenants SET brand_config_json = ? WHERE id = ?').run(JSON.stringify(cfg), tenantId);
        }
      }
    }
  } catch (e) {}

  db.prepare(`
    INSERT INTO events (id, tenant_id, name, starts_at, ends_at, status, timezone, config_version, config_json, access_code)
    VALUES (?, ?, ?, ?, ?, 'active', ?, 1, ?, ?)
  `).run(
    eventId,
    tenantId,
    data.name,
    startsAt,
    endsAt,
    timezone,
    JSON.stringify(defaultConfig),
    accessCode
  );

  return getEventById(eventId, tenantId);
}

export function updateEventConfig(eventId, tenantId, newConfig) {
  const current = getEventById(eventId, tenantId);
  if (!current) throw new Error('Event tidak ditemukan');

  const safeIncoming = { ...(newConfig || {}) };
  let nextAccessCode = current.access_code || null;
  if (safeIncoming.accessCode !== undefined || safeIncoming.access_code !== undefined) {
    const rawCode = safeIncoming.accessCode !== undefined ? safeIncoming.accessCode : safeIncoming.access_code;
    nextAccessCode = validateEventAccessCode(tenantId, rawCode, { excludeEventId: eventId, allowEmpty: false });
    delete safeIncoming.accessCode;
    delete safeIncoming.access_code;
  }

  const mergedConfig = { ...current.config, ...safeIncoming };
  const newVersion = current.config_version + 1;
  const timezone = safeIncoming.timezone || current.timezone || 'Asia/Makassar';

  let startsAt = current.starts_at;
  let endsAt = current.ends_at;
  if (safeIncoming.eventDate || safeIncoming.eventTime) {
    const eDate = safeIncoming.eventDate || (current.starts_at ? current.starts_at.split(' ')[0] : new Date().toISOString().split('T')[0]);
    const eTime = safeIncoming.eventTime || '08:00';
    startsAt = `${eDate} ${eTime}:00`;
    endsAt = `${eDate} 23:59:59`;
  }

  // Sinkronkan autoDeleteAt & pembaruan masa berlaku ke semua guest_passes pada event ini
  if (safeIncoming.galleryExpiryMode === 'forever' || safeIncoming.galleryExpiry === 'forever') {
    mergedConfig.autoDeleteAt = null;
    db.prepare("UPDATE guest_passes SET expires_at = NULL WHERE event_id = ?").run(eventId);
  } else if (safeIncoming.galleryExpiryDate) {
    mergedConfig.autoDeleteAt = `${safeIncoming.galleryExpiryDate}T23:59:59.000Z`;
    db.prepare("UPDATE guest_passes SET expires_at = ? WHERE event_id = ?").run(`${safeIncoming.galleryExpiryDate} 23:59:59`, eventId);
  } else if (safeIncoming.galleryExpiryDays !== undefined && safeIncoming.galleryExpiryDays !== null && safeIncoming.galleryExpiryDays !== '') {
    const days = parseInt(safeIncoming.galleryExpiryDays, 10);
    if (Number.isFinite(days) && days > 0) {
      const baseStr = endsAt || current.starts_at || current.created_at || new Date().toISOString();
      const baseDate = new Date(baseStr);
      if (!Number.isNaN(baseDate.getTime())) {
        baseDate.setUTCDate(baseDate.getUTCDate() + days);
        mergedConfig.autoDeleteAt = baseDate.toISOString();
      }
      db.prepare(`UPDATE guest_passes SET expires_at = datetime('now', '+${days} days') WHERE event_id = ?`).run(eventId);
    }
  }

  db.prepare(`
    UPDATE events
    SET config_json = ?, config_version = ?, timezone = ?, starts_at = ?, ends_at = ?, access_code = ?
    WHERE id = ? AND tenant_id = ?
  `).run(JSON.stringify(mergedConfig), newVersion, timezone, startsAt, endsAt, nextAccessCode, eventId, tenantId);

  return getEventById(eventId, tenantId);
}

export function getEventAnalytics(eventId, tenantId) {
  const sessionsCount = db.prepare('SELECT COUNT(*) as count FROM photo_sessions WHERE event_id = ?').get(eventId).count;
  const printJobs = db.prepare('SELECT COUNT(*) as total, SUM(copies) as total_copies FROM print_jobs WHERE event_id = ?').get(eventId);
  const guestPassesCount = db.prepare('SELECT COUNT(*) as count FROM guest_passes WHERE event_id = ?').get(eventId).count;
  const mediaCount = db.prepare('SELECT COUNT(*) as count FROM media_assets WHERE event_id = ?').get(eventId).count;

  return {
    totalSessions: sessionsCount,
    totalPrintJobs: printJobs.total || 0,
    totalPrintsPrinted: printJobs.total_copies || 0,
    totalGuestPasses: guestPassesCount,
    totalMediaCreated: mediaCount,
    sharesMeasured: Math.floor(sessionsCount * 0.75), // Estimated tracked share clicks
    downloadsMeasured: Math.floor(sessionsCount * 1.2)
  };
}

// ==============================================================
// SISTEM MASA AKTIF & PENGINGAT RETENSI FOTO EVENT (MANUAL / ADD-ON)
// ==============================================================
export function computeEventExpiryDate(ev, config = {}) {
  if (config.galleryExpiryMode === 'forever' || config.galleryExpiry === 'forever') {
    return null;
  }
  if (config.galleryExpiryDate) {
    const d = new Date(`${config.galleryExpiryDate}T23:59:59`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (config.autoDeleteAt) {
    const d = new Date(config.autoDeleteAt);
    if (!Number.isNaN(d.getTime())) return d;
  }
  if (config.galleryExpiryDays) {
    const days = parseInt(config.galleryExpiryDays, 10);
    if (Number.isFinite(days) && days > 0) {
      const base = new Date(ev.ends_at || ev.starts_at || ev.created_at || Date.now());
      if (!Number.isNaN(base.getTime())) {
        base.setUTCDate(base.getUTCDate() + days);
        return base;
      }
    }
  }
  if (ev.ends_at) {
    const endsDate = new Date(ev.ends_at);
    if (!Number.isNaN(endsDate.getTime())) {
      endsDate.setFullYear(endsDate.getFullYear() + 1);
      return endsDate;
    }
  }
  return null;
}

export function getExpiringOrExpiredEvents(tenantId, warningDays = 30) {
  const now = new Date();
  const events = db.prepare('SELECT * FROM events WHERE tenant_id = ? ORDER BY starts_at ASC').all(tenantId);
  const alerts = [];

  for (const ev of events) {
    let config = {};
    try {
      config = JSON.parse(ev.config_json || '{}');
    } catch (e) {}

    const expiryDate = computeEventExpiryDate(ev, config);
    if (!expiryDate) continue; // Mode Selamanya

    const diffMs = expiryDate.getTime() - now.getTime();
    const daysRemaining = Math.ceil(diffMs / (24 * 3600 * 1000));
    if (daysRemaining > warningDays) continue;

    const counts = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM photo_sessions WHERE event_id = ?) as sessions_count,
        (SELECT COUNT(*) FROM media_assets WHERE event_id = ?) as media_count
    `).get(ev.id, ev.id);

    const mediaCount = counts?.media_count || 0;
    const sessionsCount = counts?.sessions_count || 0;
    if (mediaCount === 0 && sessionsCount === 0) continue;

    alerts.push({
      eventId: ev.id,
      eventName: ev.name,
      eventDate: config.eventDate || (ev.starts_at ? String(ev.starts_at).split(' ')[0] : ''),
      expiresAt: expiryDate.toISOString(),
      daysRemaining,
      status: daysRemaining <= 0 ? 'expired' : 'expiring_soon',
      mediaCount,
      sessionsCount
    });
  }

  alerts.sort((a, b) => a.daysRemaining - b.daysRemaining);
  return alerts;
}

export function extendEventRetention(eventId, tenantId, options = {}) {
  const current = getEventById(eventId, tenantId);
  if (!current) throw new Error('Event tidak ditemukan');

  if (options.forever) {
    return updateEventConfig(eventId, tenantId, {
      galleryExpiry: 'forever',
      galleryExpiryMode: 'forever',
      galleryExpiryDays: null,
      galleryExpiryDate: null,
      autoDeleteAt: null
    });
  }

  const addDays = parseInt(options.addDays, 10) || 365;
  const now = new Date();
  const currentExpiry = computeEventExpiryDate(current, current.config || {});
  const baseDate = (currentExpiry && currentExpiry.getTime() > now.getTime()) ? new Date(currentExpiry.getTime()) : now;
  baseDate.setUTCDate(baseDate.getUTCDate() + addDays);
  const newDateStr = baseDate.toISOString().split('T')[0];

  return updateEventConfig(eventId, tenantId, {
    galleryExpiry: 'custom',
    galleryExpiryMode: 'custom',
    galleryExpiryDays: null,
    galleryExpiryDate: newDateStr
  });
}

export function cleanupExpiredEventPhotos(options = {}) {
  const now = new Date();
  let events;
  if (options.eventId && options.tenantId) {
    events = db.prepare('SELECT * FROM events WHERE id = ? AND tenant_id = ?').all(options.eventId, options.tenantId);
  } else if (options.eventId) {
    events = db.prepare('SELECT * FROM events WHERE id = ?').all(options.eventId);
  } else {
    events = db.prepare('SELECT * FROM events').all();
  }

  let deletedMediaCount = 0;
  let affectedEventsCount = 0;

  for (const ev of events) {
    let config = {};
    try {
      config = JSON.parse(ev.config_json);
    } catch (e) {}

    const expiryDate = computeEventExpiryDate(ev, config);
    const isExpired = expiryDate && expiryDate.getTime() <= now.getTime();

    if (options.force || isExpired) {
      // Hapus foto fisik dari disk & database
      const mediaList = db.prepare('SELECT id, file_path FROM media_assets WHERE event_id = ?').all(ev.id);
      for (const m of mediaList) {
        if (m.file_path) {
          try {
            const cleanPath = String(m.file_path).replace(/^\/+/, '');
            const filePath = path.join(process.cwd(), 'public', cleanPath);
            if (fs.existsSync(filePath)) {
              fs.unlinkSync(filePath);
            }
          } catch (err) {}
        }
      }

      // Hapus data sesi & media dari SQLite menggunakan kolom skema yang benar
      const sessions = db.prepare('SELECT id FROM photo_sessions WHERE event_id = ?').all(ev.id);
      const delCapturesStmt = db.prepare('DELETE FROM captures WHERE photo_session_id = ?');
      for (const s of sessions) {
        delCapturesStmt.run(s.id);
      }
      db.prepare('DELETE FROM media_assets WHERE event_id = ?').run(ev.id);
      const res = db.prepare('DELETE FROM photo_sessions WHERE event_id = ?').run(ev.id);

      deletedMediaCount += (mediaList.length + res.changes);
      affectedEventsCount++;

      // Log ke Audit Trail sesuai kolom audit_logs (id, tenant_id, user_id, actor_name, action, details_json)
      db.prepare(`
        INSERT INTO audit_logs (id, tenant_id, user_id, actor_name, action, details_json)
        VALUES (?, ?, NULL, ?, ?, ?)
      `).run(
        'audit_' + crypto.randomBytes(6).toString('hex'),
        ev.tenant_id,
        options.force ? 'Admin Manual Cleanup' : 'System Auto Cleanup',
        options.force ? 'manual_delete_event_photos' : 'auto_delete_photos_expired_1_year',
        JSON.stringify({ eventId: ev.id, eventName: ev.name, autoDeleteAt: expiryDate ? expiryDate.toISOString() : null, cleanedAt: now.toISOString(), deletedMediaCount: mediaList.length })
      );
    }
  }

  return { affectedEventsCount, deletedMediaCount };
}
