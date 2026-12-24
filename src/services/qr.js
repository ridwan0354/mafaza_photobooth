import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { db, runInTransaction } from '../db/database.js';
import { encodePng, getMafazaLogoImage } from './sheet.js';

/**
 * Buat Data URL gambar QR Code beresolusi tinggi dengan logo Mafaza tercetak presisi di bagian tengah.
 * Menggunakan QR Error Correction Level H (daya pulih 30%) sehingga penempatan logo di tengah
 * tidak mengganggu pemindaian kamera HP sama sekali.
 */
export async function createQrWithLogoDataUrl(url, options = {}) {
  const targetSize = options.size || options.width || 340;
  const qr = QRCode.create(url, { errorCorrectionLevel: 'H' });
  const modCount = qr.modules.size;
  const marginMods = options.margin !== undefined ? options.margin : 2;
  const totalMods = modCount + marginMods * 2;
  const modulePx = Math.max(1, Math.floor(targetSize / totalMods));
  const innerSize = totalMods * modulePx;
  const outW = innerSize;
  const outH = innerSize;

  const data = Buffer.alloc(outW * outH * 4, 255); // Background putih bersih

  // 1. Gambar modul-modul hitam QR
  for (let r = 0; r < modCount; r++) {
    for (let c = 0; c < modCount; c++) {
      if (qr.modules.get(r, c) === 1) {
        const startX = (c + marginMods) * modulePx;
        const startY = (r + marginMods) * modulePx;
        for (let y = 0; y < modulePx; y++) {
          const py = startY + y;
          const rowOffset = py * outW * 4;
          for (let x = 0; x < modulePx; x++) {
            const px = startX + x;
            const idx = rowOffset + px * 4;
            data[idx + 0] = 0;
            data[idx + 1] = 0;
            data[idx + 2] = 0;
            data[idx + 3] = 255;
          }
        }
      }
    }
  }

  // 2. Gambar logo Mafaza di tengah QR
  const logoImg = getMafazaLogoImage();
  if (logoImg) {
    const qrMatrixPx = modCount * modulePx;
    const qrStartX = marginMods * modulePx;
    const qrStartY = marginMods * modulePx;

    const logoBoxSize = Math.round(qrMatrixPx * 0.22);
    const logoX = qrStartX + Math.floor((qrMatrixPx - logoBoxSize) / 2);
    const logoY = qrStartY + Math.floor((qrMatrixPx - logoBoxSize) / 2);

    const pad = Math.max(3, Math.round(logoBoxSize * 0.08));
    const badgeX = logoX - pad;
    const badgeY = logoY - pad;
    const badgeW = logoBoxSize + pad * 2;
    const badgeH = logoBoxSize + pad * 2;
    const radius = Math.round(badgeW * 0.20);

    for (let cy = 0; cy < badgeH; cy++) {
      const py = badgeY + cy;
      if (py < 0 || py >= outH) continue;
      for (let cx = 0; cx < badgeW; cx++) {
        const px = badgeX + cx;
        if (px < 0 || px >= outW) continue;

        let isCorner = false;
        if (cx < radius && cy < radius) {
          const dx = radius - cx, dy = radius - cy;
          if (dx * dx + dy * dy > radius * radius) isCorner = true;
        } else if (cx >= badgeW - radius && cy < radius) {
          const dx = cx - (badgeW - radius - 1), dy = radius - cy;
          if (dx * dx + dy * dy > radius * radius) isCorner = true;
        } else if (cx < radius && cy >= badgeH - radius) {
          const dx = radius - cx, dy = cy - (badgeH - radius - 1);
          if (dx * dx + dy * dy > radius * radius) isCorner = true;
        } else if (cx >= badgeW - radius && cy >= badgeH - radius) {
          const dx = cx - (badgeW - radius - 1), dy = cy - (badgeH - radius - 1);
          if (dx * dx + dy * dy > radius * radius) isCorner = true;
        }
        if (isCorner) continue;

        const idx = (py * outW + px) * 4;
        data[idx + 0] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = 255;
      }
    }

    const srcW = logoImg.width;
    const srcH = logoImg.height;
    const logoRadius = Math.max(2, radius - pad);

    for (let ly = 0; ly < logoBoxSize; ly++) {
      const py = logoY + ly;
      if (py < 0 || py >= outH) continue;
      const sy = Math.floor((ly / logoBoxSize) * srcH);
      const srcRow = sy * srcW * 4;

      for (let lx = 0; lx < logoBoxSize; lx++) {
        const px = logoX + lx;
        if (px < 0 || px >= outW) continue;

        let isCorner = false;
        if (lx < logoRadius && ly < logoRadius) {
          const dx = logoRadius - lx, dy = logoRadius - ly;
          if (dx * dx + dy * dy > logoRadius * logoRadius) isCorner = true;
        } else if (lx >= logoBoxSize - logoRadius && ly < logoRadius) {
          const dx = lx - (logoBoxSize - logoRadius - 1), dy = logoRadius - ly;
          if (dx * dx + dy * dy > logoRadius * logoRadius) isCorner = true;
        } else if (lx < logoRadius && ly >= logoBoxSize - logoRadius) {
          const dx = logoRadius - lx, dy = ly - (logoBoxSize - logoRadius - 1);
          if (dx * dx + dy * dy > logoRadius * logoRadius) isCorner = true;
        } else if (lx >= logoBoxSize - logoRadius && ly >= logoBoxSize - logoRadius) {
          const dx = lx - (logoBoxSize - logoRadius - 1), dy = ly - (logoBoxSize - logoRadius - 1);
          if (dx * dx + dy * dy > logoRadius * logoRadius) isCorner = true;
        }
        if (isCorner) continue;

        const sx = Math.floor((lx / logoBoxSize) * srcW);
        const srcIdx = srcRow + sx * 4;
        const targetIdx = (py * outW + px) * 4;

        data[targetIdx + 0] = logoImg.data[srcIdx + 0];
        data[targetIdx + 1] = logoImg.data[srcIdx + 1];
        data[targetIdx + 2] = logoImg.data[srcIdx + 2];
        data[targetIdx + 3] = 255;
      }
    }
  }

  const pngBuf = encodePng({ width: outW, height: outH, channels: 4, data });
  return `data:image/png;base64,${pngBuf.toString('base64')}`;
}

function resolveEventContextForPass(tenantId, eventId) {
  let validEventId = eventId;
  const ev = db.prepare('SELECT id, tenant_id, config_json FROM events WHERE id = ?').get(validEventId);
  let validTenantId = tenantId || (ev ? ev.tenant_id : 'tenant_studiokeren_01');
  if (!ev) {
    const fallbackEv = db.prepare('SELECT id, tenant_id, config_json FROM events ORDER BY created_at DESC LIMIT 1').get();
    if (fallbackEv) {
      validEventId = fallbackEv.id;
      validTenantId = fallbackEv.tenant_id;
    }
  } else {
    validTenantId = ev.tenant_id;
  }

  let expiresAtClause = "datetime('now', '+365 days')";
  const expiryParams = [];
  const targetEv = ev || db.prepare('SELECT config_json FROM events WHERE id = ?').get(validEventId);
  if (targetEv && targetEv.config_json) {
    try {
      const cfg = JSON.parse(targetEv.config_json);
      if (cfg.galleryExpiryMode === 'forever' || cfg.galleryExpiry === 'forever') {
        expiresAtClause = "NULL";
      } else if (cfg.galleryExpiryDate) {
        expiresAtClause = "?";
        expiryParams.push(`${cfg.galleryExpiryDate} 23:59:59`);
      } else if (cfg.galleryExpiryDays) {
        const days = parseInt(cfg.galleryExpiryDays) || 365;
        expiresAtClause = `datetime('now', '+${days} days')`;
      }
    } catch (e) {}
  }

  return { validEventId, validTenantId, expiresAtClause, expiryParams };
}

function buildAndInsertPassRow(insertStmt, ctx, issuedVia, baseUrl) {
  const tokenPlain = 'gst_' + crypto.randomBytes(16).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(tokenPlain).digest('hex');
  const passId = 'pass_' + crypto.randomBytes(8).toString('hex');

  insertStmt.run(passId, ctx.validTenantId, ctx.validEventId, tokenHash, tokenPlain, issuedVia, ...ctx.expiryParams);

  const galleryUrl = `/gallery/g/${tokenPlain}`;
  const fullQrUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}${galleryUrl}` : galleryUrl;

  return {
    id: passId,
    tenant_id: ctx.validTenantId,
    event_id: ctx.validEventId,
    token: tokenPlain,
    token_plain: tokenPlain,
    galleryUrl,
    fullQrUrl,
    status: 'active'
  };
}

export function createGuestPassRecordSync(tenantId, eventId, issuedVia = 'booth', baseUrl = '') {
  const ctx = resolveEventContextForPass(tenantId, eventId);
  const insertStmt = db.prepare(`
    INSERT INTO guest_passes (id, tenant_id, event_id, opaque_token_hash, token_plain, status, issued_via, expires_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?, ${ctx.expiresAtClause})
  `);
  return buildAndInsertPassRow(insertStmt, ctx, issuedVia, baseUrl);
}

export async function createGuestPass(tenantId, eventId, issuedVia = 'booth', baseUrl = '', options = {}) {
  const pass = createGuestPassRecordSync(tenantId, eventId, issuedVia, baseUrl);
  const qrDataUrl = await createQrWithLogoDataUrl(pass.fullQrUrl, { size: options.qrSize || 280 });
  return {
    ...pass,
    qrDataUrl
  };
}

export async function createBatchGuestPasses(tenantId, eventId, count = 10, baseUrl = '', options = {}) {
  const safeCount = Math.max(1, parseInt(count, 10) || 10);
  const issuedVia = options.issuedVia || 'batch';
  const qrSize = options.qrSize || 240;

  // Masukkan seluruh row dalam satu transaksi atomik agar disk/WASM SQLite hanya sync 1x
  const records = runInTransaction(() => {
    const ctx = resolveEventContextForPass(tenantId, eventId);
    const insertStmt = db.prepare(`
      INSERT INTO guest_passes (id, tenant_id, event_id, opaque_token_hash, token_plain, status, issued_via, expires_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ${ctx.expiresAtClause})
    `);
    const rows = [];
    for (let i = 0; i < safeCount; i++) {
      rows.push(buildAndInsertPassRow(insertStmt, ctx, issuedVia, baseUrl));
    }
    return rows;
  });

  const results = [];
  for (const pass of records) {
    const qrDataUrl = await createQrWithLogoDataUrl(pass.fullQrUrl, { size: qrSize });
    results.push({ ...pass, qrDataUrl });
  }
  return results;
}

export async function listGuestPasses(tenantId, eventId, baseUrl = '') {
  let query = `
    SELECT gp.*,
           COUNT(ps.id) as session_count,
           MAX(ps.started_at) as last_session_at
    FROM guest_passes gp
    LEFT JOIN photo_sessions ps ON ps.guest_pass_id = gp.id
    WHERE gp.tenant_id = ?
  `;
  const params = [tenantId];
  if (eventId) {
    query += ` AND gp.event_id = ? `;
    params.push(eventId);
  }
  query += ` GROUP BY gp.id ORDER BY gp.created_at ASC `;

  const passes = db.prepare(query).all(...params);

  const list = [];
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    const galleryUrl = `/gallery/g/${p.token_plain}`;
    const fullQrUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}${galleryUrl}` : galleryUrl;
    const qrDataUrl = await createQrWithLogoDataUrl(fullQrUrl, { size: 280 });
    list.push({
      ...p,
      token: p.token_plain,
      guestNumber: i + 1,
      galleryUrl,
      fullQrUrl,
      qrDataUrl
    });
  }
  return list;
}

function safeParseJson(raw, fallback) {
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

export function resolveGuestPass(token) {
  if (!token) return null;
  // Can resolve either by plain token or extracted from URL
  const cleanToken = token.includes('/gallery/g/') ? token.split('/gallery/g/')[1].split('?')[0] : token;
  const pass = db.prepare(`
    SELECT gp.*, e.name as event_name, e.status as event_status, e.timezone as event_timezone, e.starts_at as event_starts_at, t.name as tenant_name
    FROM guest_passes gp
    JOIN events e ON gp.event_id = e.id
    JOIN tenants t ON gp.tenant_id = t.id
    WHERE (gp.token_plain = ? OR gp.id = ?) AND gp.status = 'active'
      AND (gp.expires_at IS NULL OR datetime(gp.expires_at) > datetime('now'))
  `).get(cleanToken, cleanToken);

  return pass || null;
}

export async function resolveGuestPassWithQr(token, baseUrl = '') {
  const pass = resolveGuestPass(token);
  if (!pass) return null;
  const galleryUrl = `/gallery/g/${pass.token_plain}`;
  const fullQrUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}${galleryUrl}` : galleryUrl;
  const qrDataUrl = await createQrWithLogoDataUrl(fullQrUrl, { size: 340 });
  return {
    ...pass,
    token: pass.token_plain,
    galleryUrl,
    fullQrUrl,
    qrDataUrl
  };
}

function getEventTemplate(eventId, sessionMode = 'portrait', templateId = null, slotCount = 1) {
  try {
    let tpl = null;
    // 1. If explicit templateId is associated with this session
    if (templateId) {
      tpl = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.chroma_key, tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.id = ? AND t.status != 'archived'
      `).get(templateId);
    }

    const isStrip = (sessionMode === 'strip');
    const isLandscape = (sessionMode === 'landscape');
    const targetOrientation = isStrip ? 'strip' : (isLandscape ? 'landscape' : 'portrait');

    // 2. By event_id AND matching orientation/aspect-ratio & slot count preference
    if (!tpl && eventId) {
      tpl = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.chroma_key, tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.event_id = ? AND t.status != 'archived'
          AND (
            t.orientation = ? 
            OR (? = 'portrait' AND (t.orientation = 'portrait' OR t.orientation = 'single' OR t.width <= t.height))
            OR (? = 'landscape' AND (t.orientation = 'landscape' OR t.width > t.height))
            OR (? = 'strip' AND t.orientation = 'strip')
          )
        ORDER BY 
          CASE 
            WHEN ? = 'single' THEN ABS(COALESCE(json_array_length(tv.slots_json), 1) - 1)
            WHEN ? = 'strip' THEN ABS(COALESCE(json_array_length(tv.slots_json), 3) - 3)
            ELSE 0
          END ASC,
          t.created_at DESC
        LIMIT 1
      `).get(eventId, targetOrientation, targetOrientation, targetOrientation, targetOrientation, sessionMode, sessionMode);
    }

    // 3. Match by matching orientation across same-tenant non-archived templates (mencegah kebocoran lintas tenant)
    if (!tpl) {
      let tenantFilterId = null;
      if (eventId) {
        const evTenant = db.prepare('SELECT tenant_id FROM events WHERE id = ?').get(eventId);
        tenantFilterId = evTenant ? evTenant.tenant_id : null;
      }
      const tenantSql = tenantFilterId ? 'AND t.tenant_id = ?' : '';
      const params3 = [
        ...(tenantFilterId ? [tenantFilterId] : []),
        targetOrientation, targetOrientation, targetOrientation, targetOrientation,
        sessionMode, sessionMode
      ];
      tpl = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.chroma_key, tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.status != 'archived' ${tenantSql}
          AND (
            t.orientation = ? 
            OR (? = 'portrait' AND (t.orientation = 'portrait' OR t.orientation = 'single' OR t.width <= t.height))
            OR (? = 'landscape' AND (t.orientation = 'landscape' OR t.width > t.height))
            OR (? = 'strip' AND t.orientation = 'strip')
          )
        ORDER BY 
          CASE 
            WHEN ? = 'single' THEN ABS(COALESCE(json_array_length(tv.slots_json), 1) - 1)
            WHEN ? = 'strip' THEN ABS(COALESCE(json_array_length(tv.slots_json), 3) - 3)
            ELSE 0
          END ASC,
          t.created_at DESC
        LIMIT 1
      `).get(...params3);
    }

    // 4. Fallback to any template for this event
    if (!tpl && eventId) {
      tpl = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.chroma_key, tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.event_id = ? AND t.status != 'archived'
        ORDER BY t.created_at DESC LIMIT 1
      `).get(eventId);
    }

    // 5. General fallback
    if (!tpl) {
      tpl = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.chroma_key, tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.status != 'archived'
        ORDER BY t.created_at DESC LIMIT 1
      `).get();
    }

    if (!tpl) return null;
    let slots = [];
    try { slots = JSON.parse(tpl.slots_json || '[]'); } catch (e) {}
    return {
      id: tpl.id,
      name: tpl.name,
      width: tpl.width || 1200,
      height: tpl.height || 1800,
      orientation: tpl.orientation || 'portrait',
      chromaKey: Boolean(tpl.chroma_key || /^\/assets\/templates\/.*\.svg$/i.test(tpl.image_storage_key || '')),
      imageUrl: tpl.image_storage_key || '/assets/templates/single-green-template.svg',
      slots: slots
    };
  } catch (e) {
    return null;
  }
}

/**
 * Ambil seluruh frame/template yang tersedia khusus untuk event ini (terisolasi per event & tenant).
 * Jika event belum memiliki frame khusus sendiri, fallback ke template global milik tenant yang sama.
 */
export function getEventAvailableTemplates(eventId, tenantId = null, extraTemplates = []) {
  try {
    let resolvedTenantId = tenantId;
    if (!resolvedTenantId && eventId) {
      const evRow = db.prepare('SELECT tenant_id FROM events WHERE id = ?').get(eventId);
      if (evRow) resolvedTenantId = evRow.tenant_id;
    }

    let rows = [];
    if (eventId) {
      const tenantSql = resolvedTenantId ? 'AND t.tenant_id = ?' : '';
      const params = resolvedTenantId ? [eventId, resolvedTenantId] : [eventId];
      rows = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.paper_size, t.booth_mode, t.chroma_key,
               tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.event_id = ? ${tenantSql}
          AND t.status != 'archived'
          AND tv.image_storage_key IS NOT NULL
        ORDER BY t.created_at DESC
        LIMIT 40
      `).all(...params);
    }

    // Fallback ke template global milik tenant yang sama hanya jika event belum punya frame sendiri
    if (rows.length === 0 && resolvedTenantId) {
      rows = db.prepare(`
        SELECT t.id, t.name, t.width, t.height, t.orientation, t.paper_size, t.booth_mode, t.chroma_key,
               tv.image_storage_key, tv.slots_json
        FROM templates t
        LEFT JOIN template_versions tv ON t.current_version_id = tv.id
        WHERE t.event_id IS NULL AND t.tenant_id = ?
          AND t.status != 'archived'
          AND tv.image_storage_key IS NOT NULL
        ORDER BY t.created_at DESC
        LIMIT 20
      `).all(resolvedTenantId);
    }

    const mapped = rows.map(r => {
      let slots = [];
      try { slots = JSON.parse(r.slots_json || '[]'); } catch (e) {}
      return {
        id: r.id,
        name: r.name,
        width: r.width || 1200,
        height: r.height || 1800,
        orientation: r.orientation || 'portrait',
        paperSize: r.paper_size || '4R',
        boothMode: r.booth_mode || 'kiosk',
        chromaKey: Boolean(r.chroma_key || /^\/assets\/templates\/.*\.svg$/i.test(r.image_storage_key || '')),
        imageUrl: r.image_storage_key || '/assets/templates/single-green-template.svg',
        slots: Array.isArray(slots) ? slots : []
      };
    });

    // Pastikan template aktif sesi juga ikut terdaftar jika belum ada di list
    const seen = new Set(mapped.map(t => t.id));
    for (const extra of (Array.isArray(extraTemplates) ? extraTemplates : [])) {
      if (extra && extra.id && !seen.has(extra.id) && extra.imageUrl) {
        seen.add(extra.id);
        mapped.unshift({
          id: extra.id,
          name: extra.name || 'Frame Acara',
          width: extra.width || 1200,
          height: extra.height || 1800,
          orientation: extra.orientation || 'portrait',
          paperSize: extra.paperSize || '4R',
          chromaKey: Boolean(extra.chromaKey),
          imageUrl: extra.imageUrl,
          slots: Array.isArray(extra.slots) ? extra.slots : []
        });
      }
    }

    return mapped;
  } catch (e) {
    return [];
  }
}

export function getGuestGalleryData(token) {
  if (!token) return null;
  const cleanToken = token.includes('/gallery/g/') ? token.split('/gallery/g/')[1].split('?')[0] : (token.includes('/gallery/e/') ? token.split('/gallery/e/')[1].split('?')[0] : token);

  // Jika token mengarah ke event (misal event_...) arahkan langsung ke getEventGalleryData
  if (cleanToken.startsWith('event_')) {
    const evGallery = getEventGalleryData(cleanToken);
    if (evGallery) return evGallery;
  }

  let pass = resolveGuestPass(cleanToken);

  if (!pass && cleanToken) {
    const session = db.prepare(`
      SELECT ps.*, e.name as event_name, e.timezone as event_timezone, e.starts_at as event_starts_at, t.name as tenant_name
      FROM photo_sessions ps
      JOIN events e ON ps.event_id = e.id
      JOIN tenants t ON ps.tenant_id = t.id
      WHERE ps.id = ?
    `).get(cleanToken);

    if (session) {
      if (session.guest_pass_id) {
        pass = resolveGuestPass(session.guest_pass_id);
      }
      if (!pass) {
        const media = db.prepare(`
          SELECT m1.* FROM media_assets m1
          WHERE m1.photo_session_id = ? AND m1.type != 'ar_target'
            AND m1.rowid = (
              SELECT MAX(m2.rowid) FROM media_assets m2
              WHERE m2.photo_session_id = m1.photo_session_id
                AND m2.type = m1.type
                AND COALESCE(m2.variant, '') = COALESCE(m1.variant, '')
            )
          ORDER BY CASE 
            WHEN m1.type = 'final_photo' THEN 1 
            WHEN m1.type = 'boomerang' THEN 2 
            WHEN m1.type = 'live_clip' THEN 3
            WHEN m1.type = 'live_photo' THEN 4 
            WHEN m1.type = 'raw_capture' THEN 5 
            ELSE 6 
          END ASC,
          CASE WHEN m1.type = 'final_photo' THEN -m1.rowid ELSE 0 END ASC,
          LENGTH(m1.variant) ASC, m1.variant ASC
        `).all(session.id).map(ma => ({
          id: ma.id,
          type: ma.type,
          variant: ma.variant,
          filePath: ma.file_path,
          createdAt: ma.created_at
        }));
        const arTargetRow = db.prepare(`
          SELECT file_path FROM media_assets
          WHERE photo_session_id = ? AND type = 'ar_target' AND variant = 'mind_v2'
          ORDER BY created_at DESC LIMIT 1
        `).get(session.id);

        const tpl = getEventTemplate(session.event_id, session.mode, session.template_id);
        const eventTemplates = getEventAvailableTemplates(session.event_id, session.tenant_id, [tpl]);

        return {
          guestPass: {
            id: session.id,
            token: session.id,
            eventId: session.event_id,
            eventName: session.event_name,
            tenantName: session.tenant_name,
            timezone: session.event_timezone || 'Asia/Makassar',
            startsAt: session.event_starts_at,
            expiresAt: null,
            template: tpl,
            eventTemplates
          },
          eventTemplates,
          sessions: [{
            ...session,
            template: tpl,
            arTargetUrl: (arTargetRow && arTargetRow.file_path) || null,
            media
          }]
        };
      }
    }
  }

  if (!pass) return null;

  // Retrieve all photo sessions associated with this guest pass (multi-session!)
  const rawSessions = db.prepare(`
    SELECT ps.*,
           (SELECT file_path FROM media_assets WHERE photo_session_id = ps.id AND type = 'ar_target' AND variant = 'mind_v2' ORDER BY created_at DESC LIMIT 1) as ar_target_url,
           (SELECT json_group_array(json_object('id', ma.id, 'type', ma.type, 'variant', ma.variant, 'filePath', ma.file_path, 'createdAt', ma.created_at))
            FROM (
              SELECT m1.* FROM media_assets m1
              WHERE m1.photo_session_id = ps.id AND m1.type != 'ar_target'
                AND m1.rowid = (
                  SELECT MAX(m2.rowid) FROM media_assets m2
                  WHERE m2.photo_session_id = m1.photo_session_id
                    AND m2.type = m1.type
                    AND COALESCE(m2.variant, '') = COALESCE(m1.variant, '')
                )
              ORDER BY CASE 
                WHEN m1.type = 'final_photo' THEN 1 
                WHEN m1.type = 'boomerang' THEN 2 
                WHEN m1.type = 'live_clip' THEN 3
                WHEN m1.type = 'live_photo' THEN 4 
                WHEN m1.type = 'raw_capture' THEN 5 
                ELSE 6 
              END ASC,
              CASE WHEN m1.type = 'final_photo' THEN -m1.rowid ELSE 0 END ASC,
              LENGTH(m1.variant) ASC, m1.variant ASC
            ) ma) as media_json
    FROM photo_sessions ps
    WHERE ps.guest_pass_id = ?
    ORDER BY ps.started_at DESC
  `).all(pass.id);

  const primaryMode = rawSessions.length > 0 ? rawSessions[0].mode : 'portrait';
  const tpl = getEventTemplate(pass.event_id, primaryMode);
  const tplCache = new Map();
  const resolveSessionTpl = (evId, mode, tId) => {
    const k = `${evId || ''}:${mode || ''}:${tId || ''}`;
    if (!tplCache.has(k)) tplCache.set(k, getEventTemplate(evId, mode, tId) || tpl);
    return tplCache.get(k);
  };

  const sessions = rawSessions.map(s => {
    const sTpl = resolveSessionTpl(s.event_id, s.mode, s.template_id);
    return {
      ...s,
      template: sTpl,
      arTargetUrl: s.ar_target_url || null,
      media: safeParseJson(s.media_json || '[]', [])
    };
  });

  const eventTemplates = getEventAvailableTemplates(
    pass.event_id,
    pass.tenant_id,
    [tpl, ...sessions.map(s => s.template).filter(Boolean)]
  );

  // Lampirkan metadata Event Lari & status order/pickup jika event mengaktifkan Mode Event Lari
  let runningConfig = null;
  let runningOrder = null;
  try {
    const evCfgRow = db.prepare('SELECT config_json FROM events WHERE id = ?').get(pass.event_id);
    const parsedEvCfg = evCfgRow && evCfgRow.config_json ? safeParseJson(evCfgRow.config_json, {}) : {};
    const rm = parsedEvCfg && parsedEvCfg.runningMode ? parsedEvCfg.runningMode : null;
    if (rm && rm.enabled) {
      runningConfig = {
        enabled: true,
        disableGalleryZip: rm.disableGalleryZip !== false,
        disableGalleryAutoArPrewarm: rm.disableGalleryAutoArPrewarm !== false,
        pickupBoothNote: rm.pickupBoothNote || 'Booth Mafaza Photobooth',
        stations: Array.isArray(rm.stations) ? rm.stations : []
      };
    }
    const ro = db.prepare('SELECT * FROM running_orders WHERE guest_pass_id = ? ORDER BY created_at DESC LIMIT 1').get(pass.id);
    if (ro) {
      const items = db.prepare(`
        SELECT roi.id, roi.paper_size, roi.copies, roi.magnet_qty, roi.printer_station, roi.pose_label, roi.status,
               pj.state as print_job_state
        FROM running_order_items roi
        LEFT JOIN print_jobs pj ON roi.print_job_id = pj.id
        WHERE roi.order_id = ? AND roi.status != 'cancelled'
        ORDER BY roi.created_at ASC
      `).all(ro.id);
      const stList = (runningConfig && runningConfig.stations) || [];
      const resolveStLbl = (sid) => {
        if (!sid) return '';
        const found = stList.find(s => s.id === sid);
        return found ? found.label : String(sid).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      };
      const stationId = ro.printer_station || (items[0]?.printer_station || '');
      let dispatchedSheets = 0;
      let printedSheets = 0;
      for (const it of items) {
        const c = Number(it.copies) || 0;
        dispatchedSheets += c;
        if (it.status === 'printed' || it.print_job_state === 'completed') printedSheets += c;
      }
      let stravaEntries = [];
      if (ro.strava_enabled) {
        const parsedEntries = ro.strava_entries_json ? safeParseJson(ro.strava_entries_json, []) : [];
        if (Array.isArray(parsedEntries) && parsedEntries.length > 0) {
          stravaEntries = parsedEntries.slice(0, 2).map((item, idx) => ({
            enabled: true,
            runnerName: String(item?.runnerName || (idx === 0 ? (ro.runner_name || '') : '')).trim(),
            bibNumber: String(item?.bibNumber || (idx === 0 ? (ro.bib_number || '') : '')).trim(),
            routeCategory: String(item?.routeCategory || (idx === 0 ? (ro.route_category || '') : '')).trim(),
            routeMapUrl: String(item?.routeMapUrl || (idx === 0 ? (ro.route_map_url || '') : '')).trim(),
            distanceKm: String(item?.distanceKm || '').trim(),
            duration: String(item?.duration || '').trim(),
            pace: String(item?.pace || '').trim()
          }));
        } else {
          stravaEntries = [{
            enabled: true,
            runnerName: ro.runner_name || '',
            bibNumber: ro.bib_number || '',
            routeCategory: ro.route_category || '',
            routeMapUrl: ro.route_map_url || '',
            distanceKm: ro.strava_distance_km || '',
            duration: ro.strava_duration || '',
            pace: ro.strava_pace || ''
          }];
        }
      }
      const primaryStrava = stravaEntries[0] || {
        distanceKm: ro.strava_distance_km || '',
        duration: ro.strava_duration || '',
        pace: ro.strava_pace || '',
        routeCategory: ro.route_category || '',
        routeMapUrl: ro.route_map_url || '',
        runnerName: ro.runner_name || '',
        bibNumber: ro.bib_number || ''
      };

      runningOrder = {
        id: ro.id,
        orderCode: ro.order_code,
        orderNumber: Number(ro.order_number) || 0,
        runnerName: ro.runner_name || '',
        bibNumber: ro.bib_number || '',
        routeCategory: ro.route_category || primaryStrava.routeCategory || '',
        routeMapUrl: ro.route_map_url || primaryStrava.routeMapUrl || '',
        strava: {
          enabled: Boolean(ro.strava_enabled),
          distanceKm: primaryStrava.distanceKm || '',
          duration: primaryStrava.duration || '',
          pace: primaryStrava.pace || '',
          routeCategory: primaryStrava.routeCategory || '',
          routeMapUrl: primaryStrava.routeMapUrl || '',
          runnerName: primaryStrava.runnerName || ro.runner_name || '',
          bibNumber: primaryStrava.bibNumber || ro.bib_number || ''
        },
        stravaEntries,
        qty4R: Number(ro.qty_4r) || 0,
        qty5R: Number(ro.qty_5r) || 0,
        qtyMagnet: Number(ro.qty_magnet) || 0,
        includeSoftcopy: Boolean(ro.include_softcopy),
        totalAmount: Number(ro.total_amount) || 0,
        paymentMethod: ro.payment_method || 'QRIS',
        paymentStatus: ro.payment_status || 'pending_payment',
        paymentLocation: ro.payment_location || 'field',
        pickupStatus: ro.pickup_status || 'waiting_photo',
        printerStation: stationId,
        printerStationLabel: resolveStLbl(stationId),
        pickupBoothNote: (runningConfig && runningConfig.pickupBoothNote) || 'Booth Mafaza Photobooth',
        readyAt: ro.ready_at || null,
        pickedUpAt: ro.picked_up_at || null,
        dispatchedSheets,
        printedSheets,
        items: items.map(it => ({
          id: it.id,
          paperSize: it.paper_size,
          copies: Number(it.copies) || 1,
          magnetQty: Number(it.magnet_qty) || 0,
          poseLabel: it.pose_label || '',
          status: it.status,
          printJobState: it.print_job_state || null
        })),
        ticketQrImageUrl: `/api/running/ticket-qr/${encodeURIComponent(pass.token_plain)}`
      };
    }
  } catch (e) {}

  return {
    guestPass: {
      id: pass.id,
      token: pass.token_plain,
      eventId: pass.event_id,
      eventName: pass.event_name,
      tenantName: pass.tenant_name,
      timezone: pass.event_timezone || 'Asia/Makassar',
      startsAt: pass.event_starts_at,
      expiresAt: pass.expires_at,
      template: tpl,
      eventTemplates
    },
    eventTemplates,
    runningConfig,
    runningOrder,
    sessions
  };
}

/**
 * Mengambil galeri lengkap seluruh foto dalam sebuah Event dengan sistem pagination & lazy loading.
 * Memuat sesi tamu (foto jadi berbingkai, foto asli/raw tanpa bingkai, live video & boomerang) secara bertahap
 * agar server dan HP pengunjung tetap sangat ringan dan cepat.
 * @param {string} eventId
 * @param {object} options - { page: 1, limit: 12 }
 */
export function getEventGalleryData(eventId, options = {}) {
  if (!eventId) return null;

  const ev = db.prepare(`
    SELECT e.*, t.name as tenant_name
    FROM events e
    JOIN tenants t ON e.tenant_id = t.id
    WHERE e.id = ?
  `).get(eventId);

  if (!ev) return null;

  let expiresAt = null;
  let eventCfg = {};
  if (ev.config_json) {
    try {
      const cfg = JSON.parse(ev.config_json);
      eventCfg = cfg || {};
      if (cfg.galleryExpiryMode === 'forever' || cfg.galleryExpiry === 'forever') {
        expiresAt = null;
      } else if (cfg.galleryExpiryDate) {
        expiresAt = `${cfg.galleryExpiryDate} 23:59:59`;
      } else if (cfg.galleryExpiryDays) {
        const days = parseInt(cfg.galleryExpiryDays) || 365;
        const d = new Date(ev.created_at || Date.now());
        d.setDate(d.getDate() + days);
        expiresAt = d.toISOString();
      }
    } catch (e) {}
  }

  // Hitung total sesi yang memiliki foto pada event ini
  const totalCountRow = db.prepare(`
    SELECT COUNT(*) as total
    FROM photo_sessions ps
    WHERE ps.event_id = ?
      AND EXISTS (SELECT 1 FROM media_assets WHERE photo_session_id = ps.id)
  `).get(ev.id);
  const totalSessions = totalCountRow?.total || 0;

  const page = Math.max(1, parseInt(options.page) || 1);
  const limit = options.limit !== undefined ? Math.max(1, parseInt(options.limit)) : 12;
  const offset = (page - 1) * limit;

  // Ambil sesi foto secara bertahap (pagination)
  const rawSessions = db.prepare(`
    SELECT ps.*,
           (SELECT file_path FROM media_assets WHERE photo_session_id = ps.id AND type = 'ar_target' AND variant = 'mind_v2' ORDER BY created_at DESC LIMIT 1) as ar_target_url,
           (SELECT json_group_array(json_object('id', ma.id, 'type', ma.type, 'variant', ma.variant, 'filePath', ma.file_path, 'createdAt', ma.created_at))
            FROM (
              SELECT m1.* FROM media_assets m1
              WHERE m1.photo_session_id = ps.id AND m1.type != 'ar_target'
                AND m1.rowid = (
                  SELECT MAX(m2.rowid) FROM media_assets m2
                  WHERE m2.photo_session_id = m1.photo_session_id
                    AND m2.type = m1.type
                    AND COALESCE(m2.variant, '') = COALESCE(m1.variant, '')
                )
              ORDER BY CASE 
                WHEN m1.type = 'final_photo' THEN 1 
                WHEN m1.type = 'boomerang' THEN 2 
                WHEN m1.type = 'live_clip' THEN 3
                WHEN m1.type = 'live_photo' THEN 4 
                WHEN m1.type = 'raw_capture' THEN 5 
                ELSE 6 
              END ASC,
              CASE WHEN m1.type = 'final_photo' THEN -m1.rowid ELSE 0 END ASC,
              LENGTH(m1.variant) ASC, m1.variant ASC
            ) ma) as media_json
    FROM photo_sessions ps
    WHERE ps.event_id = ?
      AND EXISTS (SELECT 1 FROM media_assets WHERE photo_session_id = ps.id AND type != 'ar_target')
    ORDER BY ps.started_at DESC
    LIMIT ? OFFSET ?
  `).all(ev.id, limit, offset);

  const defaultTpl = getEventTemplate(ev.id, 'portrait');
  const tplCache = new Map();
  const resolveSessionTpl = (evId, mode, tId) => {
    const k = `${evId || ''}:${mode || ''}:${tId || ''}`;
    if (!tplCache.has(k)) tplCache.set(k, getEventTemplate(evId, mode, tId) || defaultTpl);
    return tplCache.get(k);
  };

  const sessions = rawSessions.map(s => {
    const sTpl = resolveSessionTpl(s.event_id, s.mode, s.template_id);
    return {
      ...s,
      template: sTpl,
      arTargetUrl: s.ar_target_url || null,
      media: safeParseJson(s.media_json || '[]', [])
    };
  });

  const eventTemplates = getEventAvailableTemplates(
    ev.id,
    ev.tenant_id,
    [defaultTpl, ...sessions.map(s => s.template).filter(Boolean)]
  );

  const rm = eventCfg && eventCfg.runningMode ? eventCfg.runningMode : null;
  const runningConfig = (rm && rm.enabled) ? {
    enabled: true,
    disableGalleryZip: rm.disableGalleryZip !== false,
    disableGalleryAutoArPrewarm: rm.disableGalleryAutoArPrewarm !== false,
    pickupBoothNote: rm.pickupBoothNote || 'Booth Mafaza Photobooth'
  } : null;

  return {
    isEventGallery: true,
    runningConfig,
    galleryThumbnail: {
      mode: eventCfg.galleryThumbnailMode || 'latest',
      url: eventCfg.galleryThumbnailUrl || ''
    },
    guestPass: {
      id: ev.id,
      token: ev.id,
      eventId: ev.id,
      eventName: ev.name,
      tenantName: ev.tenant_name || 'Mafaza Moments',
      timezone: ev.timezone || 'Asia/Makassar',
      startsAt: ev.starts_at,
      expiresAt: expiresAt,
      template: defaultTpl,
      eventTemplates
    },
    eventTemplates,
    pagination: {
      page,
      limit,
      totalSessions,
      totalPages: Math.ceil(totalSessions / limit),
      hasMore: page * limit < totalSessions
    },
    sessions
  };
}
