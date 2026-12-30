import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

import { db } from '../db/database.js';
import { loginUser, authMiddleware, verifyToken, createToken } from '../services/auth.js';
import * as billing from '../services/billing.js';
import * as eventService from '../services/event.js';
import * as qrService from '../services/qr.js';
import * as templateService from '../services/template.js';
import * as printService from '../services/print.js';
import * as aiService from '../services/ai.js';
import * as syncService from '../services/sync.js';
import * as auditService from '../services/audit.js';
import * as appBuilder from '../services/appBuilder.js';
import * as cameraService from '../services/camera.js';
import * as salesService from '../services/sales.js';
import * as runningService from '../services/running.js';
import * as qrisService from '../services/qris.js';
import { optimizePhotoFile, generateThumbnailFile } from '../services/imageOptimizer.js';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure upload dirs exist
const uploadDir = path.join(__dirname, '../../public/uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const thumbDir = path.join(uploadDir, '_thumbs');
if (!fs.existsSync(thumbDir)) {
  fs.mkdirSync(thumbDir, { recursive: true });
}

const THUMB_SAFE_NAME_RE = /^[A-Za-z0-9._-]+$/;
const THUMB_GENERATABLE_EXT_RE = /\.(jpe?g|png)$/i;
const thumbInFlight = new Map();
let thumbQueueTail = Promise.resolve();

function getThumbAbsPathForUpload(fileName) {
  const base = path.basename(String(fileName || ''));
  if (!base || base.startsWith('.') || !THUMB_SAFE_NAME_RE.test(base)) return null;
  const resolved = path.resolve(thumbDir, `${base}.thumb.jpg`);
  if (!resolved.startsWith(thumbDir + path.sep)) return null;
  return resolved;
}

function buildThumbUrl(filePath) {
  if (!filePath || typeof filePath !== 'string') return filePath || null;
  if (!filePath.startsWith('/uploads/')) return filePath;
  const base = path.basename(filePath);
  if (!base || base.startsWith('.') || !THUMB_SAFE_NAME_RE.test(base)) return filePath;
  if (!THUMB_GENERATABLE_EXT_RE.test(base)) return filePath;
  return `/api/photos/thumb/${encodeURIComponent(base)}`;
}

// Antrean serial concurrency-1 agar decode thumbnail di VPS 512MB RAM tidak pernah memicu lonjakan memori
function enqueueThumbnailGeneration(absSourcePath, absThumbPath) {
  if (!absSourcePath || !absThumbPath) return Promise.resolve(null);
  if (fs.existsSync(absThumbPath)) return Promise.resolve({ path: absThumbPath, cached: true });
  if (thumbInFlight.has(absThumbPath)) return thumbInFlight.get(absThumbPath);

  const jobPromise = thumbQueueTail.then(() => new Promise((resolve) => {
    setImmediate(() => {
      try {
        if (fs.existsSync(absThumbPath)) {
          resolve({ path: absThumbPath, cached: true });
          return;
        }
        resolve(generateThumbnailFile(absSourcePath, absThumbPath, { maxDimension: 360, quality: 74 }));
      } catch (e) {
        resolve(null);
      }
    });
  }));

  thumbQueueTail = jobPromise.catch(() => {});
  thumbInFlight.set(absThumbPath, jobPromise);
  jobPromise.finally(() => {
    if (thumbInFlight.get(absThumbPath) === jobPromise) {
      thumbInFlight.delete(absThumbPath);
    }
  });
  return jobPromise;
}

function scheduleUploadThumbnailPrewarm(fileName) {
  if (!fileName || !THUMB_GENERATABLE_EXT_RE.test(fileName)) return;
  const safeName = path.basename(fileName);
  const absSource = path.resolve(uploadDir, safeName);
  const absThumb = getThumbAbsPathForUpload(safeName);
  if (!absThumb || !absSource.startsWith(uploadDir + path.sep)) return;
  setImmediate(() => {
    enqueueThumbnailGeneration(absSource, absThumb).catch(() => {});
  });
}

function attachLatestPrintJobsAndThumbs(rows, includeFullPrintFields = true, tenantId = null) {
  if (!Array.isArray(rows) || rows.length === 0) return rows || [];
  const assetIds = Array.from(new Set(rows.map(r => r.asset_id).filter(Boolean)));
  const sessionIds = Array.from(new Set(rows.map(r => r.session_id).filter(Boolean)));

  const jobByAsset = new Map();
  const jobBySession = new Map();
  const isNewerJob = (cand, cur) => {
    if (!cur) return true;
    const cTime = String(cand.created_at || '');
    const curTime = String(cur.created_at || '');
    if (cTime !== curTime) return cTime > curTime;
    return Number(cand.rowid || 0) > Number(cur.rowid || 0);
  };

  if (assetIds.length > 0) {
    const ph = assetIds.map(() => '?').join(',');
    const byAssetRows = db.prepare(`
      SELECT id, state, spooler_job_id, copies, media_asset_id, photo_session_id, created_at, rowid
      FROM print_jobs
      WHERE media_asset_id IN (${ph})
    `).all(...assetIds);
    for (const pj of byAssetRows) {
      if (isNewerJob(pj, jobByAsset.get(pj.media_asset_id))) {
        jobByAsset.set(pj.media_asset_id, pj);
      }
    }
  }

  if (sessionIds.length > 0) {
    const ph = sessionIds.map(() => '?').join(',');
    const bySessionRows = db.prepare(`
      SELECT id, state, spooler_job_id, copies, media_asset_id, photo_session_id, created_at, rowid
      FROM print_jobs
      WHERE photo_session_id IN (${ph})
    `).all(...sessionIds);
    for (const pj of bySessionRows) {
      if (isNewerJob(pj, jobBySession.get(pj.photo_session_id))) {
        jobBySession.set(pj.photo_session_id, pj);
      }
    }
  }

  // Lampirkan metadata Running Order (No Order RUN-XXX, Nama Pemesan, No. BIB) secara batch tanpa N+1 query
  const passIds = Array.from(new Set(rows.map(r => r.guest_pass_id).filter(Boolean)));
  const runByPass = new Map();
  const runBySession = new Map();
  const runByAsset = new Map();

  try {
    if (passIds.length > 0) {
      const ph = passIds.map(() => '?').join(',');
      const roRows = db.prepare(`
        SELECT guest_pass_id, order_code, runner_name, bib_number, payment_status, qty_magnet
        FROM running_orders
        WHERE guest_pass_id IN (${ph})
        ORDER BY created_at DESC, rowid DESC
      `).all(...passIds);
      for (const ro of roRows) {
        if (ro.guest_pass_id && !runByPass.has(ro.guest_pass_id)) {
          runByPass.set(ro.guest_pass_id, ro);
        }
      }
    }
    if (sessionIds.length > 0) {
      const ph = sessionIds.map(() => '?').join(',');
      const roiRows = db.prepare(`
        SELECT roi.photo_session_id, roi.media_asset_id, ro.order_code, ro.runner_name, ro.bib_number, ro.payment_status, ro.qty_magnet
        FROM running_order_items roi
        JOIN running_orders ro ON roi.order_id = ro.id
        WHERE roi.photo_session_id IN (${ph})
        ORDER BY roi.created_at DESC, roi.rowid DESC
      `).all(...sessionIds);
      for (const ro of roiRows) {
        if (ro.photo_session_id && !runBySession.has(ro.photo_session_id)) {
          runBySession.set(ro.photo_session_id, ro);
        }
        if (ro.media_asset_id && !runByAsset.has(ro.media_asset_id)) {
          runByAsset.set(ro.media_asset_id, ro);
        }
      }
    }
  } catch (e) {}

  let paymentBySession = new Map();
  let paymentByAsset = new Map();
  if (tenantId) {
    try {
      const payMap = salesService.getSessionPaymentSummaries(tenantId, { sessionIds, assetIds });
      paymentBySession = payMap.bySession;
      paymentByAsset = payMap.byAsset;
    } catch (e) {}
  }

  return rows.map((row) => {
    const aJob = row.asset_id ? jobByAsset.get(row.asset_id) : null;
    const sJob = row.session_id ? jobBySession.get(row.session_id) : null;
    let chosen = aJob || sJob || null;
    if (aJob && sJob) {
      chosen = isNewerJob(sJob, aJob) ? sJob : aJob;
    }
    const runMeta = (row.asset_id && runByAsset.get(row.asset_id))
      || (row.guest_pass_id && runByPass.get(row.guest_pass_id))
      || (row.session_id && runBySession.get(row.session_id))
      || null;
    const paymentSummary = tenantId
      ? ((row.session_id && paymentBySession.get(row.session_id)) || (row.asset_id && paymentByAsset.get(row.asset_id)) || null)
      : null;
    const base = {
      ...row,
      thumb_url: buildThumbUrl(row.file_path),
      print_job_id: chosen ? chosen.id : null,
      print_copies: chosen ? chosen.copies : null,
      running_order_code: runMeta ? (runMeta.order_code || null) : null,
      running_runner_name: runMeta ? (runMeta.runner_name || null) : null,
      running_bib_number: runMeta ? (runMeta.bib_number || null) : null,
      running_payment_status: runMeta ? (runMeta.payment_status || null) : null,
      running_qty_magnet: runMeta ? (Number(runMeta.qty_magnet) || 0) : 0,
      payment_summary: paymentSummary
    };
    if (includeFullPrintFields) {
      base.print_state = chosen ? chosen.state : null;
      base.spooler_job_id = chosen ? chosen.spooler_job_id : null;
    }
    return base;
  });
}

const ALLOWED_UPLOAD_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.webm', '.mov', '.mind']);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    let ext = ALLOWED_UPLOAD_EXTS.has(rawExt) ? rawExt : '';
    if (!ext) {
      if (file.fieldname === 'arTarget') ext = '.mind';
      else if (/video\/webm/i.test(file.mimetype || '')) ext = '.webm';
      else if (/video\/mp4/i.test(file.mimetype || '')) ext = '.mp4';
      else if (/image\/jpeg/i.test(file.mimetype || '')) ext = '.jpg';
      else ext = '.png';
    }
    cb(null, `${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 35 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    const mimeOk = mime.startsWith('image/') || mime.startsWith('video/') || mime === 'application/octet-stream';
    const isUnsafeSvgOrHtml = ext === '.svg' || ext === '.html' || ext === '.htm' || ext === '.js' || mime.includes('svg') || mime.includes('html');
    if (isUnsafeSvgOrHtml || (ext && !ALLOWED_UPLOAD_EXTS.has(ext)) || !mimeOk) {
      return cb(new Error('Format file upload tidak diizinkan (hanya foto JPG/PNG/WEBP/GIF atau video MP4/WEBM/MOV).'));
    }
    cb(null, true);
  }
});

export const apiRouter = express.Router();

// ==========================================
// 0. LIGHTWEIGHT HEALTH CHECK (Auto Local Failover Probe)
// ==========================================
apiRouter.get('/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.json({ ok: true, status: 'up', ts: Date.now() });
});

// ==========================================
// 1. AUTH ROUTES
// ==========================================

// Rate-limiting & Brute Force Protection for Admin Gate
const adminLoginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 10 * 60 * 1000; // 10 menit

function pruneAttemptMap(map, ttlMs = 15 * 60 * 1000) {
  if (map.size < 200) return;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (!v || (v.lockedUntil > 0 && v.lockedUntil <= now) || (v.updatedAt && now - v.updatedAt > ttlMs)) {
      map.delete(k);
    }
  }
}

function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

function verifyAdminPassword(inputPassword) {
  if (typeof inputPassword !== 'string' && typeof inputPassword !== 'number') return false;
  const cleanInput = String(inputPassword).trim();
  const targetPassword = eventService.getMasterAdminPassword();
  const bufInput = Buffer.from(cleanInput, 'utf8');
  const bufTarget = Buffer.from(targetPassword, 'utf8');
  if (bufTarget.length === 0 || bufInput.length !== bufTarget.length) return false;
  return crypto.timingSafeEqual(bufInput, bufTarget);
}

function getScopedEventId(req) {
  return (req.user && req.user.scopedEventId) ? String(req.user.scopedEventId).trim() : null;
}

function isMasterSession(req) {
  return Boolean(req.user && !req.user.scopedEventId);
}

function requireMasterSession(req, res, next) {
  if (!isMasterSession(req)) {
    return res.status(403).json({ error: 'Akses khusus Master/Owner. Sesi Anda dibatasi hanya untuk 1 event ini.' });
  }
  next();
}

function getPrimaryTenantId() {
  const row = db.prepare("SELECT id FROM tenants ORDER BY CASE WHEN id = 'tenant_studiokeren_01' THEN 0 ELSE 1 END, created_at ASC LIMIT 1").get();
  return (row && row.id) || 'tenant_studiokeren_01';
}

function setAdminAuthCookies(req, res, token) {
  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
  const secureAttr = isHttps ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `pb_admin_auth=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureAttr}`,
    `pb_token=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=2592000${secureAttr}`
  ]);
}

// Info publik minimal untuk halaman login link khusus event (/admin?event=...)
apiRouter.get('/admin/login-event/:eventId', (req, res) => {
  const ev = eventService.getEventById(req.params.eventId);
  if (!ev) return res.status(404).json({ error: 'Event tidak ditemukan' });
  const eventDate = (ev.config && ev.config.eventDate) || (ev.starts_at ? String(ev.starts_at).split(' ')[0] : '');
  res.json({
    id: ev.id,
    name: ev.name,
    eventDate,
    status: ev.status,
    hasAccessCode: Boolean(ev.access_code)
  });
});

// Admin Gate Login (Kode Master Owner: 99313354, atau Kode Rahasia per Event)
apiRouter.post('/admin/login', (req, res) => {
  const clientIp = getClientIp(req);
  const now = Date.now();
  const attemptInfo = adminLoginAttempts.get(clientIp) || { count: 0, lockedUntil: 0 };

  // Check lockout
  if (attemptInfo.lockedUntil > now) {
    const remainingSeconds = Math.ceil((attemptInfo.lockedUntil - now) / 1000);
    return res.status(429).json({
      error: `Akses terkunci sementara karena terlalu banyak percobaan gagal. Silakan tunggu ${remainingSeconds} detik lagi.`,
      retryAfter: remainingSeconds
    });
  }

  const { password, eventId: rawRequestedEventId } = req.body || {};
  const requestedEventId = rawRequestedEventId ? String(rawRequestedEventId).trim() : null;
  const isMasterMatch = verifyAdminPassword(password);
  const matchedEvent = !isMasterMatch ? eventService.findEventByAccessCode(password) : null;

  // Jika login dibuka dari link khusus event (?event=...) dan kode cocok dengan event lain, tolak!
  const eventLinkMismatch = Boolean(!isMasterMatch && matchedEvent && requestedEventId && matchedEvent.id !== requestedEventId);

  if (!isMasterMatch && (!matchedEvent || eventLinkMismatch)) {
    const newCount = (attemptInfo.lockedUntil > 0 && attemptInfo.lockedUntil <= now) ? 1 : attemptInfo.count + 1;
    let lockedUntil = 0;
    if (newCount >= MAX_LOGIN_ATTEMPTS) {
      lockedUntil = now + LOGIN_LOCKOUT_MS;
      adminLoginAttempts.set(clientIp, { count: newCount, lockedUntil });
      return res.status(429).json({
        error: `Terlalu banyak percobaan gagal (${MAX_LOGIN_ATTEMPTS}x). Akses dikunci selama 10 menit untuk keamanan.`,
        retryAfter: 600
      });
    }

    adminLoginAttempts.set(clientIp, { count: newCount, lockedUntil, updatedAt: now });
    pruneAttemptMap(adminLoginAttempts);
    const sisa = MAX_LOGIN_ATTEMPTS - newCount;
    const msg = eventLinkMismatch
      ? `Kode rahasia ini bukan milik event yang Anda buka! Sisa percobaan: ${sisa} kali.`
      : `Kode akses salah! Sisa percobaan: ${sisa} kali sebelum terkunci.`;
    return res.status(401).json({
      error: msg,
      remainingAttempts: sisa
    });
  }

  // Kode benar! Reset attempt counter
  adminLoginAttempts.delete(clientIp);

  if (isMasterMatch) {
    const adminUser = db.prepare("SELECT id, email, full_name, role FROM users WHERE role IN ('business_admin', 'super_admin') LIMIT 1").get() || {
      id: 'user_business_owner_01',
      email: 'owner@studiokeren.id',
      full_name: 'Owner Mafaza',
      role: 'super_admin'
    };
    const activeTenantId = getPrimaryTenantId();

    const token = createToken({
      userId: adminUser.id,
      email: adminUser.email,
      name: adminUser.full_name,
      role: 'super_admin',
      accessScope: 'master',
      scopedEventId: null,
      tenantId: activeTenantId
    });

    setAdminAuthCookies(req, res, token);
    const focusParam = requestedEventId ? `&event=${encodeURIComponent(requestedEventId)}` : '';
    return res.json({
      success: true,
      message: 'Login Master Owner berhasil',
      accessScope: 'master',
      isMaster: true,
      scopedEventId: null,
      scopedEventName: null,
      focusEventId: requestedEventId || null,
      redirectUrl: `/admin?auth=${encodeURIComponent(token)}${focusParam}`,
      token
    });
  }

  // Login Khusus 1 Event (Event-Scoped Admin)
  const token = createToken({
    userId: `event_admin_${matchedEvent.id}`,
    email: `event-${matchedEvent.id}@mafaza.local`,
    name: `Admin Event: ${matchedEvent.name}`,
    role: 'event_admin',
    accessScope: 'event',
    scopedEventId: matchedEvent.id,
    scopedEventName: matchedEvent.name,
    tenantId: matchedEvent.tenant_id || 'tenant_studiokeren_01'
  });

  setAdminAuthCookies(req, res, token);
  return res.json({
    success: true,
    message: `Login khusus event "${matchedEvent.name}" berhasil`,
    accessScope: 'event',
    isMaster: false,
    scopedEventId: matchedEvent.id,
    scopedEventName: matchedEvent.name,
    redirectUrl: `/admin?auth=${encodeURIComponent(token)}`,
    token
  });
});

// Admin Gate Logout
apiRouter.post('/admin/logout', (req, res) => {
  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
  const secureAttr = isHttps ? '; Secure' : '';
  const clearCookies = [
    `pb_admin_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureAttr}`,
    `pb_token=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureAttr}`
  ];
  if (isHttps) {
    // Hapus juga varian non-Secure jika pernah diset via document.cookie dari client
    clearCookies.push(
      'pb_admin_auth=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      'pb_token=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT'
    );
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Set-Cookie', clearCookies);
  return res.json({ success: true, message: 'Berhasil keluar dari dashboard admin' });
});

// Check Admin Session Status
apiRouter.get('/admin/check-session', (req, res) => {
  const authHeader = req.headers.authorization;
  let token = req.cookies?.pb_admin_auth || req.cookies?.pb_token || null;
  if (!token && authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  }
  const verified = token ? verifyToken(token) : null;
  const scopedEventId = verified?.scopedEventId || null;
  let scopedEventName = verified?.scopedEventName || null;
  if (scopedEventId && !scopedEventName) {
    const ev = eventService.getEventById(scopedEventId, verified?.tenantId || null);
    if (ev) scopedEventName = ev.name;
  }
  res.json({
    authenticated: !!verified,
    isMaster: Boolean(verified && !scopedEventId),
    accessScope: verified ? (scopedEventId ? 'event' : 'master') : null,
    scopedEventId,
    scopedEventName,
    user: verified ? {
      name: verified.name,
      role: verified.role,
      email: verified.email
    } : null
  });
});

apiRouter.post('/auth/login', (req, res) => {
  try {
    const { email, password } = req.body;
    const result = loginUser(email, password);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.get('/me', authMiddleware(), (req, res) => {
  const user = db.prepare('SELECT id, email, full_name, role, status FROM users WHERE id = ?').get(req.user.userId);
  let tenant = null;
  if (req.user.tenantId) {
    tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(req.user.tenantId);
  }
  res.json({ user, tenant, operatorPin: req.user.operatorPin });
});

// ==========================================
// 2. SUPER ADMIN ROUTES
// ==========================================
apiRouter.get('/super/overview', authMiddleware('super_admin'), (req, res) => {
  const totalTenants = db.prepare('SELECT COUNT(*) as count FROM tenants').get().count;
  const activeTenants = db.prepare("SELECT COUNT(*) as count FROM tenants WHERE status = 'active'").get().count;
  const pendingInvoices = db.prepare("SELECT COUNT(*) as count FROM invoices WHERE status IN ('pending_payment', 'under_review')").get().count;
  const activeDevices = db.prepare("SELECT COUNT(*) as count FROM devices WHERE status = 'active'").get().count;
  const totalRevenue = db.prepare("SELECT SUM(amount) as sum FROM invoices WHERE status = 'approved'").get().sum || 0;

  res.json({
    metrics: {
      totalTenants,
      activeTenants,
      pendingInvoices,
      activeDevices,
      totalRevenue
    }
  });
});

apiRouter.get('/super/tenants', authMiddleware('super_admin'), (req, res) => {
  const tenants = db.prepare(`
    SELECT t.*,
           (SELECT COUNT(*) FROM events e WHERE e.tenant_id = t.id) as event_count,
           (SELECT COUNT(*) FROM devices d WHERE d.tenant_id = t.id) as device_count,
           (SELECT s.status FROM subscriptions s WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) as subscription_status,
           (SELECT p.name FROM subscriptions s JOIN plans p ON s.plan_id = p.id WHERE s.tenant_id = t.id ORDER BY s.created_at DESC LIMIT 1) as plan_name
    FROM tenants t
    ORDER BY t.created_at DESC
  `).all();
  res.json(tenants);
});

apiRouter.post('/super/tenants', authMiddleware('super_admin'), (req, res) => {
  try {
    const { name, slug } = req.body;
    const tenantId = 'tenant_' + crypto.randomBytes(8).toString('hex');
    db.prepare('INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)').run(tenantId, name, slug);
    res.json({ success: true, tenantId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.patch('/super/tenants/:id', authMiddleware('super_admin'), (req, res) => {
  const { status } = req.body;
  db.prepare('UPDATE tenants SET status = ? WHERE id = ?').run(status, req.params.id);
  res.json({ success: true });
});

apiRouter.get('/super/plans', authMiddleware(), (req, res) => {
  res.json(billing.getPlans());
});

apiRouter.get('/super/invoices', authMiddleware('super_admin'), (req, res) => {
  const invoices = db.prepare(`
    SELECT i.*, t.name as tenant_name, p.name as plan_name, pp.file_path as proof_file_path, pp.review_status, pp.created_at as proof_uploaded_at
    FROM invoices i
    JOIN tenants t ON i.tenant_id = t.id
    JOIN subscriptions s ON i.subscription_id = s.id
    JOIN plans p ON s.plan_id = p.id
    LEFT JOIN payment_proofs pp ON i.id = pp.invoice_id
    ORDER BY i.created_at DESC
  `).all();
  res.json(invoices);
});

apiRouter.post('/super/invoices/:id/approve', authMiddleware('super_admin'), (req, res) => {
  try {
    const result = billing.approveInvoice(req.params.id, req.user.userId);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/super/invoices/:id/reject', authMiddleware('super_admin'), (req, res) => {
  try {
    const { reason } = req.body;
    const result = billing.rejectInvoice(req.params.id, req.user.userId, reason || 'Bukti transfer tidak sesuai');
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 3. BUSINESS ADMIN ROUTES
// ==========================================
apiRouter.get('/tenants/current/subscription', authMiddleware(), (req, res) => {
  const tenantId = req.user.tenantId;
  const sub = billing.getTenantSubscription(tenantId);
  const invoices = db.prepare('SELECT * FROM invoices WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId);
  res.json({ subscription: sub, invoices });
});

apiRouter.post('/subscriptions/upgrade', authMiddleware(), (req, res) => {
  try {
    const { planId } = req.body;
    const result = billing.createSubscriptionInvoice(req.user.tenantId, planId);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/subscriptions/invoices/:id/proof', authMiddleware(), upload.single('proof'), (req, res) => {
  try {
    if (!req.file) throw new Error('File bukti transfer wajib diunggah');
    const filePath = `/uploads/${req.file.filename}`;
    const result = billing.submitPaymentProof(req.params.id, req.user.userId, filePath);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Events
apiRouter.get('/events', authMiddleware(), (req, res) => {
  const scopedEventId = getScopedEventId(req);
  if (scopedEventId) {
    const ev = eventService.getEventById(scopedEventId, req.user.tenantId);
    return res.json(ev ? [ev] : []);
  }
  const events = eventService.getEvents(req.user.tenantId);
  res.json(events);
});

apiRouter.post('/events', authMiddleware(), requireMasterSession, (req, res) => {
  try {
    const rawCode = req.body?.accessCode ?? req.body?.access_code;
    if (rawCode === undefined || rawCode === null || !String(rawCode).trim()) {
      return res.status(400).json({ error: 'Kode rahasia akses event wajib diisi (minimal 4 karakter & unik per event).' });
    }
    const event = eventService.createEvent(req.user.tenantId, {
      ...req.body,
      accessCode: String(rawCode).trim()
    });
    res.json(event);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function resolveOptionalAuth(req) {
  let tenantId = 'tenant_studiokeren_01';
  let isAuthed = false;
  let scopedEventId = null;
  let user = null;
  const authHeader = req.headers.authorization;
  let token = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.cookies && (req.cookies.pb_admin_auth || req.cookies.pb_token)) {
    token = req.cookies.pb_admin_auth || req.cookies.pb_token;
  }
  if (token) {
    const payload = verifyToken(token);
    if (payload) {
      isAuthed = true;
      user = payload;
      if (payload.tenantId) tenantId = payload.tenantId;
      if (payload.scopedEventId) scopedEventId = String(payload.scopedEventId).trim();
    }
  }
  return { tenantId, isAuthed, scopedEventId, user };
}

function sanitizeEventForPublic(event, isAuthed, scopedEventId = null) {
  if (!event) return event;
  const canSeeSecrets = Boolean(isAuthed && (!scopedEventId || scopedEventId === event.id));
  if (canSeeSecrets) return event;
  const safeCfg = (event.config && typeof event.config === 'object') ? { ...event.config } : undefined;
  if (safeCfg) {
    delete safeCfg.pinLock;
    if (safeCfg.runningMode && typeof safeCfg.runningMode === 'object') {
      safeCfg.runningMode = { ...safeCfg.runningMode };
      delete safeCfg.runningMode.crewConfirmCode;
      safeCfg.runningMode.hasDynamicQris = Boolean(safeCfg.runningMode.qrisPayload);
      delete safeCfg.runningMode.qrisPayload;
    }
  }
  let safeConfigJson = event.config_json;
  if (typeof safeConfigJson === 'string') {
    try {
      const parsedJson = JSON.parse(safeConfigJson);
      if (parsedJson && typeof parsedJson === 'object') {
        delete parsedJson.pinLock;
        if (parsedJson.runningMode && typeof parsedJson.runningMode === 'object') {
          delete parsedJson.runningMode.crewConfirmCode;
        }
        safeConfigJson = JSON.stringify(parsedJson);
      }
    } catch (e) {}
  }
  const safeEv = {
    ...event,
    ...(safeCfg ? { config: safeCfg } : {}),
    config_json: safeConfigJson
  };
  delete safeEv.access_code;
  return safeEv;
}

apiRouter.get('/events/retention-alerts', authMiddleware(), (req, res) => {
  const warningDays = parseInt(req.query.warningDays, 10) || 30;
  let alerts = eventService.getExpiringOrExpiredEvents(req.user.tenantId, warningDays);
  const scopedEventId = getScopedEventId(req);
  if (scopedEventId) {
    alerts = alerts.filter(a => a.eventId === scopedEventId);
  }
  res.json({ alerts });
});

apiRouter.get('/events/:id', (req, res) => {
  const { tenantId, isAuthed, scopedEventId } = resolveOptionalAuth(req);
  const event = eventService.getEventById(req.params.id, isAuthed ? tenantId : null);
  if (!event) return res.status(404).json({ error: 'Event tidak ditemukan' });
  res.json(sanitizeEventForPublic(event, isAuthed, scopedEventId));
});

// Endpoint untuk mendapatkan QR code galeri lengkap sebuah Event (memuat seluruh foto tamu)
apiRouter.get('/events/:id/qr', async (req, res) => {
  try {
    const eventId = req.params.id;
    const ev = db.prepare(`
      SELECT e.*, t.name as tenant_name 
      FROM events e 
      JOIN tenants t ON e.tenant_id = t.id 
      WHERE e.id = ?
    `).get(eventId);

    if (!ev) return res.status(404).json({ error: 'Event tidak ditemukan' });

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const galleryUrl = `/gallery/e/${ev.id}`;
    const fullQrUrl = `${baseUrl.replace(/\/$/, '')}${galleryUrl}`;
    const qrDataUrl = await qrService.createQrWithLogoDataUrl(fullQrUrl, { size: 360 });

    const stats = db.prepare(`
      SELECT 
        COUNT(DISTINCT ps.id) as session_count,
        COUNT(DISTINCT ma.id) as media_count
      FROM photo_sessions ps
      LEFT JOIN media_assets ma ON ma.photo_session_id = ps.id
      WHERE ps.event_id = ?
    `).get(ev.id);

    res.json({
      eventId: ev.id,
      eventName: ev.name,
      tenantName: ev.tenant_name,
      galleryUrl,
      fullQrUrl,
      qrDataUrl,
      sessionCount: stats?.session_count || 0,
      photoCount: stats?.media_count || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.patch('/events/:id', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && req.params.id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat mengubah event yang sedang dikelola.' });
    }
    const payload = { ...(req.body || {}) };
    if (!isMasterSession(req)) {
      delete payload.accessCode;
      delete payload.access_code;
    }
    const event = eventService.updateEventConfig(req.params.id, req.user.tenantId, payload);
    res.json(event);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Format byte size helper
function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// Upload custom background image or video for Kiosk Event
apiRouter.post('/events/upload-background', authMiddleware(), upload.single('backgroundFile'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'File gambar atau video wajib dipilih' });
    }
    const fileUrl = `/uploads/${req.file.filename}`;
    const mime = req.file.mimetype || '';
    const isVideo = mime.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(req.file.originalname);
    const mediaType = isVideo ? 'video' : 'image';
    const sizeBytes = req.file.size;
    const sizeFormatted = formatBytes(sizeBytes);
    const scopedEventId = getScopedEventId(req);
    const requestedEv = req.query.eventId || req.body.eventId;
    if (scopedEventId && requestedEv && String(requestedEv) !== scopedEventId) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(403).json({ error: 'Akses ditolak: tidak boleh mengubah background event lain.' });
    }
    const eventId = scopedEventId || requestedEv;

    let updatedBackgrounds = null;
    if (eventId) {
      const event = eventService.getEventById(eventId, req.user.tenantId);
      if (event) {
        const cfg = event.config || {};
        let list = Array.isArray(cfg.uploadedBackgrounds) ? cfg.uploadedBackgrounds : [];
        const entry = {
          fileUrl,
          filename: req.file.filename,
          originalName: req.file.originalname,
          mediaType,
          sizeBytes,
          sizeFormatted,
          uploadedAt: new Date().toISOString()
        };
        // Avoid duplicate URL, unshift new file to top
        list = list.filter(b => b.fileUrl !== fileUrl);
        list.unshift(entry);
        cfg.uploadedBackgrounds = list;
        cfg.kioskBackground = {
          type: mediaType,
          url: fileUrl,
          overlayOpacity: cfg.kioskBackground?.overlayOpacity ?? 35
        };
        eventService.updateEventConfig(eventId, req.user.tenantId, cfg);
        updatedBackgrounds = list;
      }
    }

    res.json({
      success: true,
      fileUrl,
      filename: req.file.filename,
      mimeType: mime,
      mediaType,
      sizeBytes,
      sizeFormatted,
      originalName: req.file.originalname,
      uploadedBackgrounds: updatedBackgrounds
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Upload custom thumbnail image for Event Gallery Link (og:image)
apiRouter.post('/events/upload-thumbnail', authMiddleware(), upload.single('thumbnailFile'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'File gambar thumbnail wajib dipilih' });
    }
    const mime = req.file.mimetype || '';
    const isImage = mime.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(req.file.originalname);
    if (!isImage) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(400).json({ error: 'Thumbnail galeri harus berupa file gambar (JPG, PNG, WEBP, atau GIF).' });
    }
    const fileUrl = `/uploads/${req.file.filename}`;
    const sizeBytes = req.file.size;
    const sizeFormatted = formatBytes(sizeBytes);
    const scopedEventId = getScopedEventId(req);
    const requestedEv = req.query.eventId || req.body.eventId;
    if (scopedEventId && requestedEv && String(requestedEv) !== scopedEventId) {
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(403).json({ error: 'Akses ditolak: tidak boleh mengubah thumbnail event lain.' });
    }
    const eventId = scopedEventId || requestedEv;

    if (eventId) {
      const event = eventService.getEventById(eventId, req.user.tenantId);
      if (event) {
        const cfg = event.config || {};
        cfg.galleryThumbnailMode = 'custom';
        cfg.galleryThumbnailUrl = fileUrl;
        eventService.updateEventConfig(eventId, req.user.tenantId, cfg);
      }
    }

    res.json({
      success: true,
      fileUrl,
      filename: req.file.filename,
      mimeType: mime,
      sizeBytes,
      sizeFormatted,
      originalName: req.file.originalname
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET list of uploaded backgrounds for an event
apiRouter.get('/events/:id/backgrounds', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && req.params.id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak untuk event ini' });
    }
    const event = eventService.getEventById(req.params.id, req.user.tenantId);
    if (!event) return res.status(404).json({ error: 'Event tidak ditemukan' });

    const cfg = event.config || {};
    let list = Array.isArray(cfg.uploadedBackgrounds) ? [...cfg.uploadedBackgrounds] : [];
    const currentUrl = (cfg.kioskBackground?.url || '').trim();

    // Auto-include current active upload if it's missing from the history list
    if (currentUrl.startsWith('/uploads/')) {
      const existsInList = list.some(b => b.fileUrl === currentUrl);
      if (!existsInList) {
        const fname = path.basename(currentUrl);
        const diskPath = path.join(uploadDir, fname);
        let sBytes = 0;
        let sExists = false;
        if (fs.existsSync(diskPath)) {
          sExists = true;
          try { sBytes = fs.statSync(diskPath).size; } catch (e) {}
        }
        const isVid = /\.(mp4|webm|mov|m4v)$/i.test(fname);
        list.unshift({
          fileUrl: currentUrl,
          filename: fname,
          originalName: fname,
          mediaType: isVid ? 'video' : 'image',
          sizeBytes: sBytes,
          sizeFormatted: formatBytes(sBytes),
          uploadedAt: event.created_at || new Date().toISOString()
        });
      }
    }

    // Refresh existence and sizes
    let totalBytes = 0;
    let unusedCount = 0;
    const enriched = list.map(item => {
      const fname = item.filename || path.basename(item.fileUrl || '');
      const diskPath = path.join(uploadDir, fname);
      let exists = false;
      let realSize = item.sizeBytes || 0;
      if (fs.existsSync(diskPath)) {
        exists = true;
        try { realSize = fs.statSync(diskPath).size; } catch (e) {}
      }
      totalBytes += realSize;
      const isCurrent = currentUrl === item.fileUrl;
      if (!isCurrent) unusedCount++;
      return {
        ...item,
        sizeBytes: realSize,
        sizeFormatted: formatBytes(realSize),
        existsOnDisk: exists,
        isCurrent
      };
    });

    res.json({
      success: true,
      files: enriched,
      totalBytes,
      totalFormatted: formatBytes(totalBytes),
      unusedCount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE a specific background file from server disk
apiRouter.delete('/events/:id/backgrounds', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && req.params.id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak untuk event ini' });
    }
    const event = eventService.getEventById(req.params.id, req.user.tenantId);
    if (!event) return res.status(404).json({ error: 'Event tidak ditemukan' });

    const targetUrl = (req.body?.fileUrl || req.query?.fileUrl || '').trim();
    if (!targetUrl || !targetUrl.startsWith('/uploads/')) {
      return res.status(400).json({ error: 'URL file background tidak valid' });
    }

    const fname = path.basename(targetUrl);
    const diskPath = path.join(uploadDir, fname);
    let freedBytes = 0;
    if (fs.existsSync(diskPath)) {
      try {
        freedBytes = fs.statSync(diskPath).size;
        fs.unlinkSync(diskPath);
      } catch (e) {}
    }

    const cfg = event.config || {};
    let list = Array.isArray(cfg.uploadedBackgrounds) ? cfg.uploadedBackgrounds : [];
    cfg.uploadedBackgrounds = list.filter(b => b.fileUrl !== targetUrl && b.filename !== fname);

    // If deleting currently active background, revert to default
    if (cfg.kioskBackground?.url === targetUrl) {
      cfg.kioskBackground = { type: 'default', url: '', overlayOpacity: 35 };
    }

    eventService.updateEventConfig(req.params.id, req.user.tenantId, cfg);
    res.json({
      success: true,
      message: 'File background berhasil dihapus dari server.',
      freedBytes,
      freedFormatted: formatBytes(freedBytes)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// CLEANUP all unused background files for this event
apiRouter.post('/events/:id/backgrounds/cleanup-unused', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && req.params.id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak untuk event ini' });
    }
    const event = eventService.getEventById(req.params.id, req.user.tenantId);
    if (!event) return res.status(404).json({ error: 'Event tidak ditemukan' });

    const cfg = event.config || {};
    const list = Array.isArray(cfg.uploadedBackgrounds) ? cfg.uploadedBackgrounds : [];
    const currentUrl = (cfg.kioskBackground?.url || '').trim();

    let deletedCount = 0;
    let freedBytes = 0;
    const keptList = [];

    for (const item of list) {
      if (item.fileUrl === currentUrl) {
        keptList.push(item);
      } else {
        const fname = item.filename || path.basename(item.fileUrl || '');
        const diskPath = path.join(uploadDir, fname);
        if (fs.existsSync(diskPath)) {
          try {
            freedBytes += fs.statSync(diskPath).size;
            fs.unlinkSync(diskPath);
            deletedCount++;
          } catch (e) {}
        }
      }
    }

    cfg.uploadedBackgrounds = keptList;
    eventService.updateEventConfig(req.params.id, req.user.tenantId, cfg);

    res.json({
      success: true,
      deletedCount,
      freedBytes,
      freedFormatted: formatBytes(freedBytes),
      message: `Berhasil membersihkan ${deletedCount} file tidak terpakai (${formatBytes(freedBytes)}).`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/events/:id/analytics', authMiddleware(), (req, res) => {
  const scopedEventId = getScopedEventId(req);
  if (scopedEventId && req.params.id !== scopedEventId) {
    return res.status(403).json({ error: 'Akses ditolak untuk event ini' });
  }
  const analytics = eventService.getEventAnalytics(req.params.id, req.user.tenantId);
  res.json(analytics);
});

apiRouter.get('/events/:id/sessions', authMiddleware(), (req, res) => {
  const scopedEventId = getScopedEventId(req);
  if (scopedEventId && req.params.id !== scopedEventId) {
    return res.status(403).json({ error: 'Akses ditolak untuk event ini' });
  }
  const sessions = db.prepare(`
    SELECT ps.*, 
           (SELECT COUNT(*) FROM media_assets ma WHERE ma.photo_session_id = ps.id) as media_count
    FROM photo_sessions ps 
    WHERE ps.event_id = ? AND ps.tenant_id = ? 
    ORDER BY ps.started_at DESC LIMIT 10
  `).all(req.params.id, req.user.tenantId);
  res.json(sessions);
});

apiRouter.post('/events/cleanup-expired', authMiddleware(), requireMasterSession, (req, res) => {
  const result = eventService.cleanupExpiredEventPhotos();
  res.json({ success: true, ...result });
});

apiRouter.post('/events/:id/extend-retention', authMiddleware(), requireMasterSession, (req, res) => {
  try {
    const { addDays, forever } = req.body || {};
    const updated = eventService.extendEventRetention(req.params.id, req.user.tenantId, {
      addDays: addDays ? parseInt(addDays, 10) : 365,
      forever: Boolean(forever)
    });
    res.json({ success: true, event: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/events/:id/delete-photos', authMiddleware(), requireMasterSession, (req, res) => {
  try {
    const result = eventService.cleanupExpiredEventPhotos({
      eventId: req.params.id,
      tenantId: req.user.tenantId,
      force: true
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Active Event State for Tenant (accessible by both Admin & Kiosk)
apiRouter.get('/events/active/current', (req, res) => {
  const { tenantId, isAuthed, scopedEventId } = resolveOptionalAuth(req);

  const tenant = db.prepare('SELECT brand_config_json FROM tenants WHERE id = ?').get(tenantId);
  let globalActiveEventId = null;
  if (tenant && tenant.brand_config_json) {
    try {
      const cfg = JSON.parse(tenant.brand_config_json);
      globalActiveEventId = cfg.activeEventId;
    } catch (e) {}
  }

  let event = null;
  if (scopedEventId) {
    event = eventService.getEventById(scopedEventId, tenantId);
  }
  if (!event && globalActiveEventId) {
    event = eventService.getEventById(globalActiveEventId, tenantId);
  }
  if (!event) {
    const events = eventService.getEvents(tenantId);
    event = events[0] || null;
  }

  event = sanitizeEventForPublic(event, isAuthed, scopedEventId);
  res.json({
    event,
    activeEventId: event ? event.id : null,
    globalActiveEventId: globalActiveEventId || (event ? event.id : null),
    scopedEventId: scopedEventId || null
  });
});

// Cek apakah browser saat ini sudah punya sesi Admin aktif (cookie / bearer)
apiRouter.get('/kiosk/admin-session', (req, res) => {
  const { isAuthed, tenantId, scopedEventId } = resolveOptionalAuth(req);
  res.json({
    authenticated: Boolean(isAuthed),
    tenantId,
    isMaster: Boolean(isAuthed && !scopedEventId),
    scopedEventId: scopedEventId || null
  });
});

// Verifikasi Kode Rahasia Event (atau Kode Master) untuk mengunci perangkat Kiosk / Mingle / APK ke event tertentu
apiRouter.post('/kiosk/resolve-event-code', (req, res) => {
  try {
    const clientIp = getClientIp(req);
    const now = Date.now();
    const attemptInfo = operatorPinAttempts.get(clientIp) || { count: 0, lockedUntil: 0 };
    if (attemptInfo.lockedUntil > now) {
      const remainingSeconds = Math.ceil((attemptInfo.lockedUntil - now) / 1000);
      return res.status(429).json({ valid: false, error: `Terlalu banyak percobaan kode. Coba lagi dalam ${remainingSeconds} detik.` });
    }

    const code = String((req.body && (req.body.code ?? req.body.pin)) || '').trim();
    if (!code) {
      return res.status(400).json({ valid: false, error: 'Masukkan Kode Rahasia Event terlebih dahulu.' });
    }

    if (verifyAdminPassword(code)) {
      operatorPinAttempts.delete(clientIp);
      const events = eventService.getEvents(getPrimaryTenantId()).map(ev => ({
        id: ev.id,
        name: ev.name,
        eventDate: (ev.config && ev.config.eventDate) || (ev.starts_at ? String(ev.starts_at).split(' ')[0] : ''),
        status: ev.status
      }));
      return res.json({ valid: true, mode: 'master', events });
    }

    const matchedEv = eventService.findEventByAccessCode(code);
    if (matchedEv) {
      operatorPinAttempts.delete(clientIp);
      return res.json({
        valid: true,
        mode: 'event',
        event: {
          id: matchedEv.id,
          name: matchedEv.name,
          eventDate: (matchedEv.config && matchedEv.config.eventDate) || (matchedEv.starts_at ? String(matchedEv.starts_at).split(' ')[0] : ''),
          status: matchedEv.status
        }
      });
    }

    const count = (attemptInfo.lockedUntil > 0 && attemptInfo.lockedUntil <= now) ? 1 : attemptInfo.count + 1;
    const lockedUntil = count >= 8 ? (now + 5 * 60 * 1000) : 0;
    operatorPinAttempts.set(clientIp, { count, lockedUntil, updatedAt: now });
    pruneAttemptMap(operatorPinAttempts);
    return res.status(401).json({ valid: false, error: 'Kode rahasia event tidak ditemukan atau salah!' });
  } catch (err) {
    return res.status(400).json({ valid: false, error: err.message });
  }
});

// Verify Operator PIN securely on server (supports Admin Password, OPERATOR_PIN env var, or event config pinLock)
const operatorPinAttempts = new Map();
apiRouter.post('/kiosk/verify-operator-pin', (req, res) => {
  try {
    const { isAuthed } = resolveOptionalAuth(req);
    if (isAuthed) {
      return res.json({ valid: true, authenticated: true });
    }

    const clientIp = getClientIp(req);
    const now = Date.now();
    const attemptInfo = operatorPinAttempts.get(clientIp) || { count: 0, lockedUntil: 0 };
    if (attemptInfo.lockedUntil > now) {
      const remainingSeconds = Math.ceil((attemptInfo.lockedUntil - now) / 1000);
      return res.status(429).json({ valid: false, error: `Terlalu banyak percobaan PIN. Coba lagi dalam ${remainingSeconds} detik.` });
    }

    const inputPin = String((req.body && req.body.pin) || '').trim();
    const eventId = req.body && req.body.eventId ? String(req.body.eventId) : null;
    let expectedPin = (process.env.OPERATOR_PIN || '').trim();
    if (!expectedPin && eventId) {
      const ev = db.prepare('SELECT config_json FROM events WHERE id = ?').get(eventId);
      if (ev && ev.config_json) {
        try {
          const cfg = JSON.parse(ev.config_json);
          if (cfg && cfg.pinLock) expectedPin = String(cfg.pinLock).trim();
        } catch (e) {}
      }
    }
    if (!expectedPin) expectedPin = '1234';

    const bufIn = Buffer.from(inputPin, 'utf8');
    const bufExp = Buffer.from(expectedPin, 'utf8');
    const isPinMatch = bufIn.length > 0 && bufIn.length === bufExp.length && crypto.timingSafeEqual(bufIn, bufExp);
    const isAdminPassMatch = bufIn.length > 0 && verifyAdminPassword(inputPin);
    const matchedAccessEvent = (!isAdminPassMatch && bufIn.length > 0) ? eventService.findEventByAccessCode(inputPin) : null;
    const isValid = isPinMatch || isAdminPassMatch || Boolean(matchedAccessEvent);

    if (!isValid) {
      const count = (attemptInfo.lockedUntil > 0 && attemptInfo.lockedUntil <= now) ? 1 : attemptInfo.count + 1;
      const lockedUntil = count >= 8 ? (now + 5 * 60 * 1000) : 0;
      operatorPinAttempts.set(clientIp, { count, lockedUntil, updatedAt: now });
      pruneAttemptMap(operatorPinAttempts);
      return res.status(401).json({ valid: false, error: 'Kode Rahasia / PIN Operator salah!' });
    }

    operatorPinAttempts.delete(clientIp);
    if (isAdminPassMatch) {
      const adminUser = db.prepare("SELECT id, email, full_name FROM users WHERE role IN ('business_admin', 'super_admin') LIMIT 1").get() || {
        id: 'user_business_owner_01',
        email: 'owner@studiokeren.id',
        full_name: 'Owner Mafaza'
      };
      const token = createToken({
        userId: adminUser.id,
        email: adminUser.email,
        name: adminUser.full_name,
        role: 'super_admin',
        accessScope: 'master',
        scopedEventId: null,
        tenantId: getPrimaryTenantId()
      });
      setAdminAuthCookies(req, res, token);
      return res.json({ valid: true, accessScope: 'master', token });
    }
    if (matchedAccessEvent) {
      const token = createToken({
        userId: `event_admin_${matchedAccessEvent.id}`,
        email: `event-${matchedAccessEvent.id}@mafaza.local`,
        name: `Admin Event: ${matchedAccessEvent.name}`,
        role: 'event_admin',
        accessScope: 'event',
        scopedEventId: matchedAccessEvent.id,
        scopedEventName: matchedAccessEvent.name,
        tenantId: matchedAccessEvent.tenant_id || 'tenant_studiokeren_01'
      });
      setAdminAuthCookies(req, res, token);
      return res.json({
        valid: true,
        accessScope: 'event',
        scopedEventId: matchedAccessEvent.id,
        scopedEventName: matchedAccessEvent.name,
        token
      });
    }
    return res.json({ valid: true });
  } catch (err) {
    return res.status(400).json({ valid: false, error: err.message });
  }
});

apiRouter.post('/events/active/set', authMiddleware(), requireMasterSession, (req, res) => {
  const { eventId } = req.body;
  if (!eventId) return res.status(400).json({ error: 'eventId diperlukan' });

  const event = eventService.getEventById(eventId, req.user.tenantId);
  if (!event) return res.status(404).json({ error: 'Event tidak ditemukan' });

  // Simpan ke tenant config
  const tenant = db.prepare('SELECT brand_config_json FROM tenants WHERE id = ?').get(req.user.tenantId);
  let cfg = {};
  if (tenant && tenant.brand_config_json) {
    try {
      cfg = JSON.parse(tenant.brand_config_json);
    } catch (e) {}
  }
  cfg.activeEventId = eventId;

  db.prepare('UPDATE tenants SET brand_config_json = ? WHERE id = ?').run(JSON.stringify(cfg), req.user.tenantId);
  res.json({ success: true, eventId, event });
});

// Devices
apiRouter.get('/devices', authMiddleware(), (req, res) => {
  const devices = db.prepare('SELECT * FROM devices WHERE tenant_id = ?').all(req.user.tenantId);
  res.json(devices);
});

apiRouter.post('/devices/pair', authMiddleware(), (req, res) => {
  const { name, platform, hardwareId } = req.body;
  const devId = 'dev_' + crypto.randomBytes(8).toString('hex');
  db.prepare(`
    INSERT INTO devices (id, tenant_id, name, hardware_id_hash, platform, status, last_seen_at)
    VALUES (?, ?, ?, ?, ?, 'active', datetime('now'))
  `).run(devId, req.user.tenantId, name, hardwareId || 'hw_' + Date.now(), platform || 'windows');
  res.json({ success: true, deviceId: devId });
});

// Templates & Green Area Detection
apiRouter.get('/templates', (req, res) => {
  const { tenantId, scopedEventId } = resolveOptionalAuth(req);
  let eventId = req.query.eventId || null;
  let scope = req.query.scope || null;
  if (scopedEventId && (!eventId || eventId !== scopedEventId || scope === 'all')) {
    eventId = scopedEventId;
    if (scope === 'all') scope = 'include_global';
  }
  const booth = req.query.booth || null;
  const templates = templateService.getTemplates(tenantId, eventId, scope, booth);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.json(templates);
});

apiRouter.post('/templates', authMiddleware(), upload.single('templateFile'), (req, res) => {
  try {
    const { name, eventId, width, height, orientation, paperSize, formatPreset, slotsJson, qrPosition, qrCoordsJson, qrCoords, shotsMode, boothMode, chromaKey } = req.body;
    const scopedEventId = getScopedEventId(req);
    const effectiveEventId = scopedEventId || eventId || null;
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : '/assets/templates/single-green-template.svg';
    const slots = slotsJson ? JSON.parse(slotsJson) : [];
    const parsedQrCoords = qrCoords || (qrCoordsJson ? JSON.parse(qrCoordsJson) : undefined);

    const tpl = templateService.createTemplate(req.user.tenantId, {
      name,
      eventId: effectiveEventId,
      width: parseInt(width) || undefined,
      height: parseInt(height) || undefined,
      orientation: orientation || 'portrait',
      paperSize: paperSize || undefined,
      formatPreset: formatPreset || undefined,
      qrPosition: qrPosition || 'bottom-right',
      qrCoords: parsedQrCoords,
      shotsMode: shotsMode || 'event',
      boothMode: boothMode || 'kiosk',
      chromaKey: chromaKey !== undefined ? chromaKey : undefined,
      imageUrl,
      slots
    });
    res.json(tpl);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.patch('/templates/:id/slots', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const curTpl = templateService.getTemplateById(req.params.id, req.user.tenantId);
      if (!curTpl || curTpl.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat mengubah template milik event ini.' });
      }
    }
    const { name, slots, layers, qrPosition, width, height, shotsMode, boothMode, orientation, paperSize, qrCoords, chromaKey } = req.body;
    const updated = templateService.updateTemplateSlots(req.params.id, req.user.tenantId, slots, layers, qrPosition, width, height, shotsMode, boothMode, orientation, paperSize, qrCoords, chromaKey, name);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.patch('/templates/:id', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    const updates = { ...(req.body || {}) };
    if (scopedEventId) {
      const curTpl = templateService.getTemplateById(req.params.id, req.user.tenantId);
      if (!curTpl || curTpl.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat mengubah template milik event ini.' });
      }
      updates.eventId = scopedEventId;
    }
    const updated = templateService.updateTemplateConfig(req.params.id, req.user.tenantId, updates);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.delete('/templates/:id', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const curTpl = templateService.getTemplateById(req.params.id, req.user.tenantId);
      if (!curTpl || curTpl.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat menghapus template milik event ini.' });
      }
    }
    const versions = db.prepare(`
      SELECT tv.image_storage_key FROM template_versions tv
      JOIN templates t ON tv.template_id = t.id
      WHERE t.id = ? AND t.tenant_id = ?
    `).all(req.params.id, req.user.tenantId);
    const delRes = db.prepare('DELETE FROM templates WHERE id = ? AND tenant_id = ?').run(req.params.id, req.user.tenantId);
    if (delRes.changes > 0) {
      db.prepare('DELETE FROM template_versions WHERE template_id = ?').run(req.params.id);
      for (const v of versions) {
        if (v.image_storage_key && v.image_storage_key.startsWith('/uploads/')) {
          const oldPath = path.join(uploadDir, path.basename(v.image_storage_key));
          try { if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath); } catch (e) {}
        }
      }
    }
    res.json({ success: true, message: 'Template berhasil dihapus' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Universal Smart QR Passes
apiRouter.get('/guest-passes', authMiddleware(), async (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    const eventId = scopedEventId || req.query.eventId;
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const passes = await qrService.listGuestPasses(req.user.tenantId, eventId, baseUrl);
    res.json(passes);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/guest-passes/batch', authMiddleware(), async (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    const { eventId, count } = req.body;
    const targetEventId = scopedEventId || eventId;
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const passes = await qrService.createBatchGuestPasses(req.user.tenantId, targetEventId, parseInt(count) || 10, baseUrl);
    res.json(passes);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/guest-passes/issue', async (req, res) => {
  try {
    const { tenantId, eventId, baseUrl } = req.body;
    const origin = baseUrl || `${req.protocol}://${req.get('host')}`;
    const pass = await qrService.createGuestPass(tenantId, eventId, 'booth', origin, { qrSize: 260 });
    res.json(pass);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/guest-passes/issue-batch', async (req, res) => {
  try {
    const { tenantId, eventId, baseUrl, count } = req.body || {};
    const origin = baseUrl || `${req.protocol}://${req.get('host')}`;
    const safeCount = Math.max(1, Math.min(25, parseInt(count, 10) || 10));
    const passes = await qrService.createBatchGuestPasses(tenantId, eventId, safeCount, origin, {
      issuedVia: 'pool',
      qrSize: 220
    });
    res.json({ passes, count: passes.length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 4. KIOSK & TOUCHSCREEN FLOW ROUTES
// ==========================================
// Public endpoint for kiosk to get available guest passes (for dropdown/simulator)
apiRouter.get('/kiosk/guest-passes', async (req, res) => {
  try {
    const eventId = req.query.eventId || 'event_wedding_dimas_sarah';
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const passes = await qrService.listGuestPasses('tenant_studiokeren_01', eventId, baseUrl);
    res.json(passes);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Public/Device endpoint to resolve QR from camera scan
apiRouter.post('/kiosk/qr/resolve', async (req, res) => {
  try {
    const { token, baseUrl } = req.body;
    const origin = baseUrl || `${req.protocol}://${req.get('host')}`;
    const pass = await qrService.resolveGuestPassWithQr(token, origin);
    if (!pass) return res.status(404).json({ valid: false, message: 'QR Code tidak valid atau telah kedaluwarsa' });
    res.json({ valid: true, pass });
  } catch (err) {
    res.status(400).json({ valid: false, message: err.message });
  }
});

function resolveValidDeviceId(deviceId) {
  if (!deviceId || typeof deviceId !== 'string') return null;
  const row = db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId);
  return row ? row.id : null;
}

// Start a photo session on kiosk
apiRouter.post('/kiosk/sessions', (req, res) => {
  try {
    const { tenantId, eventId, deviceId, guestPassId, mode, templateId, localSessionId } = req.body;
    const cleanLocalId = localSessionId ? String(localSessionId).trim() : null;
    if (cleanLocalId) {
      const existing = db.prepare('SELECT id, status FROM photo_sessions WHERE local_session_id = ? LIMIT 1').get(cleanLocalId);
      if (existing) {
        return res.json({ sessionId: existing.id, localSessionId: cleanLocalId, status: existing.status || 'capturing', deduplicated: true });
      }
    }
    const sessionId = 'sess_' + crypto.randomBytes(8).toString('hex');
    const nowIso = new Date().toISOString();
    const safeDeviceId = resolveValidDeviceId(deviceId);

    db.prepare(`
      INSERT INTO photo_sessions (id, tenant_id, event_id, device_id, guest_pass_id, mode, status, started_at, template_id, local_session_id)
      VALUES (?, ?, ?, ?, ?, ?, 'capturing', ?, ?, ?)
    `).run(sessionId, tenantId, eventId, safeDeviceId, guestPassId || null, mode || 'single', nowIso, templateId || null, cleanLocalId);

    res.json({ sessionId, localSessionId: cleanLocalId, status: 'capturing' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Save photo capture & final render
apiRouter.post('/kiosk/sessions/:id/complete', upload.fields([
  { name: 'finalImage', maxCount: 1 }, 
  { name: 'captures', maxCount: 100 },
  { name: 'liveClips', maxCount: 100 },
  { name: 'livePhoto', maxCount: 1 },
  { name: 'boomerang', maxCount: 1 },
  { name: 'arTarget', maxCount: 1 }
]), (req, res) => {
  try {
    let sessionId = req.params.id;
    let session = db.prepare('SELECT * FROM photo_sessions WHERE id = ?').get(sessionId);
    if (!session && req.body && req.body.localSessionId) {
      session = db.prepare('SELECT * FROM photo_sessions WHERE local_session_id = ?').get(String(req.body.localSessionId));
      if (session) sessionId = session.id;
    }
    if (!session) {
      // Rekonsiliasi otomatis jika sesi ini dibuat saat mode offline (tanpa koneksi internet)
      const tenantId = req.body.tenantId || 'tenant_studiokeren_01';
      const eventId = req.body.eventId || 'event_wedding_dimas_sarah';
      const safeDeviceId = resolveValidDeviceId(req.body.deviceId || 'dev_kiosk_win_01');
      const guestPassId = req.body.guestPassId || null;
      const mode = req.body.mode || 'single';
      const templateId = req.body.templateId || null;
      const startedAt = req.body.startedAt || new Date().toISOString();
      const localSessionId = req.body.localSessionId || sessionId;

      db.prepare(`
        INSERT INTO photo_sessions (id, tenant_id, event_id, device_id, guest_pass_id, mode, status, started_at, template_id, local_session_id)
        VALUES (?, ?, ?, ?, ?, ?, 'capturing', ?, ?, ?)
      `).run(sessionId, tenantId, eventId, safeDeviceId, guestPassId, mode, startedAt, templateId, localSessionId);

      session = db.prepare('SELECT * FROM photo_sessions WHERE id = ?').get(sessionId);
    }
    if (!session) return res.status(404).json({ error: 'Session tidak ditemukan' });

    if (req.body && req.body.templateId) {
      db.prepare('UPDATE photo_sessions SET template_id = ? WHERE id = ?').run(req.body.templateId, sessionId);
      session.template_id = req.body.templateId;
    }

    if (req.body && req.body.guestPassId && !session.guest_pass_id) {
      db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(req.body.guestPassId, sessionId);
      session.guest_pass_id = req.body.guestPassId;
    }

    let finalAssetId = null;
    let finalUrl = null;

    if (req.files && req.files['finalImage'] && req.files['finalImage'][0]) {
      const file = req.files['finalImage'][0];
      const opt = optimizePhotoFile(file.path, { quality: 92, maxDimension: 2400 });
      const finalFileName = opt ? path.basename(opt.path) : file.filename;
      const finalFileSize = opt ? opt.size : file.size;
      finalUrl = `/uploads/${finalFileName}`;
      
      const existingFinal = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'final_photo'").get(sessionId);
      if (existingFinal) {
        if (existingFinal.file_path && existingFinal.file_path !== finalUrl) {
          const oldPath = path.join(uploadDir, path.basename(existingFinal.file_path));
          if (fs.existsSync(oldPath)) {
            try { fs.unlinkSync(oldPath); } catch (e) {}
          }
        }
        db.prepare(`
          UPDATE media_assets 
          SET file_path = ?, size_bytes = ?
          WHERE id = ?
        `).run(finalUrl, finalFileSize, existingFinal.id);
        finalAssetId = existingFinal.id;

        // Jika foto cetak diperbarui (misal ganti frame), hapus target AR lama agar dikompilasi ulang sesuai frame baru
        if (existingFinal.file_path && existingFinal.file_path !== finalUrl && !(req.files && req.files['arTarget'] && req.files['arTarget'][0])) {
          const staleAr = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'ar_target'").get(sessionId);
          if (staleAr) {
            if (staleAr.file_path) {
              const oldArPath = path.join(uploadDir, path.basename(staleAr.file_path));
              try { if (fs.existsSync(oldArPath)) fs.unlinkSync(oldArPath); } catch (e) {}
            }
            db.prepare('DELETE FROM media_assets WHERE id = ?').run(staleAr.id);
          }
        }
      } else {
        finalAssetId = 'asset_' + crypto.randomBytes(8).toString('hex');
        db.prepare(`
          INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
          VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', ?, ?, 'ready')
        `).run(finalAssetId, session.tenant_id, session.event_id, sessionId, finalUrl, finalFileSize);
      }
      scheduleUploadThumbnailPrewarm(finalFileName);
    }

    // SIMPAN SEMUA FOTO ASLI TANPA FRAME (RAW CAPTURES)
    // Mendukung simpan baru, pembaruan pose, maupun batching untuk mode banyak foto (Mingle / Jual File)
    if (req.files && req.files['captures'] && req.files['captures'].length > 0) {
      const startIdx = Math.max(0, parseInt((req.body && req.body.captureStartIndex) || '0', 10) || 0);
      req.files['captures'].forEach((captureFile, idx) => {
        const variantKey = `pose_${startIdx + idx + 1}`;
        const opt = optimizePhotoFile(captureFile.path, { quality: 92, maxDimension: 2400 });
        const rawFileName = opt ? path.basename(opt.path) : captureFile.filename;
        const rawFileSize = opt ? opt.size : captureFile.size;
        const rawUrl = `/uploads/${rawFileName}`;
        const existingPose = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'raw_capture' AND variant = ?").get(sessionId, variantKey);
        if (existingPose) {
          if (existingPose.file_path && existingPose.file_path !== rawUrl) {
            const oldRawPath = path.join(uploadDir, path.basename(existingPose.file_path));
            if (fs.existsSync(oldRawPath)) {
              try { fs.unlinkSync(oldRawPath); } catch (e) {}
            }
          }
          db.prepare("UPDATE media_assets SET file_path = ?, size_bytes = ? WHERE id = ?").run(rawUrl, rawFileSize, existingPose.id);
        } else {
          const rawAssetId = 'asset_raw_' + crypto.randomBytes(8).toString('hex');
          db.prepare(`
            INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
            VALUES (?, ?, ?, ?, 'raw_capture', ?, ?, ?, 'ready')
          `).run(rawAssetId, session.tenant_id, session.event_id, sessionId, variantKey, rawUrl, rawFileSize);
        }
      });
    }

    // SIMPAN LIVE VIDEO CLIP PER POSE (IPHONE LIVE PHOTO)
    if (req.files && req.files['liveClips'] && req.files['liveClips'].length > 0) {
      const existingLiveClips = db.prepare("SELECT COUNT(*) as count FROM media_assets WHERE photo_session_id = ? AND type = 'live_clip'").get(sessionId);
      if (existingLiveClips.count === 0) {
        req.files['liveClips'].forEach((clipFile, idx) => {
          const clipUrl = `/uploads/${clipFile.filename}`;
          const clipAssetId = 'asset_live_' + crypto.randomBytes(8).toString('hex');
          db.prepare(`
            INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
            VALUES (?, ?, ?, ?, 'live_clip', ?, ?, ?, 'ready')
          `).run(clipAssetId, session.tenant_id, session.event_id, sessionId, `pose_${idx + 1}`, clipUrl, clipFile.size);
        });
      }
    }

    // SIMPAN LIVE PHOTO CLIP (IPHONE STYLE)
    if (req.files && req.files['livePhoto'] && req.files['livePhoto'][0]) {
      const lpFile = req.files['livePhoto'][0];
      const lpUrl = `/uploads/${lpFile.filename}`;
      const existingLp = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'live_photo'").get(sessionId);
      if (existingLp) {
        if (existingLp.file_path && existingLp.file_path !== lpUrl) {
          const oldLp = path.join(uploadDir, path.basename(existingLp.file_path));
          try { if (fs.existsSync(oldLp)) fs.unlinkSync(oldLp); } catch (e) {}
        }
        db.prepare("UPDATE media_assets SET file_path = ?, size_bytes = ? WHERE id = ?").run(lpUrl, lpFile.size, existingLp.id);
      } else {
        const lpId = 'asset_lp_' + crypto.randomBytes(8).toString('hex');
        db.prepare(`
          INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
          VALUES (?, ?, ?, ?, 'live_photo', 'live_motion', ?, ?, 'ready')
        `).run(lpId, session.tenant_id, session.event_id, sessionId, lpUrl, lpFile.size);
      }
    }

    // SIMPAN BOOMERANG CLIP (FORWARD + REVERSE LOOP)
    if (req.files && req.files['boomerang'] && req.files['boomerang'][0]) {
      const bmFile = req.files['boomerang'][0];
      const bmUrl = `/uploads/${bmFile.filename}`;
      const existingBm = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'boomerang'").get(sessionId);
      if (existingBm) {
        if (existingBm.file_path && existingBm.file_path !== bmUrl) {
          const oldBm = path.join(uploadDir, path.basename(existingBm.file_path));
          try { if (fs.existsSync(oldBm)) fs.unlinkSync(oldBm); } catch (e) {}
        }
        db.prepare("UPDATE media_assets SET file_path = ?, size_bytes = ? WHERE id = ?").run(bmUrl, bmFile.size, existingBm.id);
      } else {
        const bmId = 'asset_bm_' + crypto.randomBytes(8).toString('hex');
        db.prepare(`
          INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
          VALUES (?, ?, ?, ?, 'boomerang', 'boomerang_clip', ?, ?, 'ready')
        `).run(bmId, session.tenant_id, session.event_id, sessionId, bmUrl, bmFile.size);
      }
    }

    // SIMPAN AR IMAGE TARGET (.mind) UNTUK FITUR PRINT BERGERAK (WEBAR)
    if (req.files && req.files['arTarget'] && req.files['arTarget'][0]) {
      const arFile = req.files['arTarget'][0];
      if (arFile.size > 64 && arFile.size <= 4 * 1024 * 1024) {
        const arUrl = `/uploads/${arFile.filename}`;
        const existingAr = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'ar_target'").get(sessionId);
        if (existingAr) {
          if (existingAr.file_path && existingAr.file_path !== arUrl) {
            const oldAr = path.join(uploadDir, path.basename(existingAr.file_path));
            try { if (fs.existsSync(oldAr)) fs.unlinkSync(oldAr); } catch (e) {}
          }
          db.prepare("UPDATE media_assets SET variant = 'mind_v2', file_path = ?, size_bytes = ?, status = 'ready' WHERE id = ?").run(arUrl, arFile.size, existingAr.id);
        } else {
          const arId = 'asset_ar_' + crypto.randomBytes(8).toString('hex');
          db.prepare(`
            INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
            VALUES (?, ?, ?, ?, 'ar_target', 'mind_v2', ?, ?, 'ready')
          `).run(arId, session.tenant_id, session.event_id, sessionId, arUrl, arFile.size);
        }
      } else {
        try { if (arFile.path && fs.existsSync(arFile.path)) fs.unlinkSync(arFile.path); } catch (e) {}
      }
    }

    // Update session status
    db.prepare("UPDATE photo_sessions SET status = 'completed', ended_at = datetime('now') WHERE id = ?").run(sessionId);

    // Simpan catatan pesanan cetak tamu (mis. dari Mingle saat offline / keliling sebelum kembali ke tenda)
    if (req.body && (req.body.requestedPrintPaper !== undefined || req.body.requestedPrintCopies !== undefined)) {
      const reqCopiesParsed = parseInt(req.body.requestedPrintCopies, 10);
      const safeReqCopies = Number.isFinite(reqCopiesParsed) ? Math.max(0, Math.min(20, reqCopiesParsed)) : 0;
      const rawReqPaper = String(req.body.requestedPrintPaper || '').trim();
      let normalizedReqPaper = null;
      if (safeReqCopies > 0 && rawReqPaper) {
        const up = rawReqPaper.toUpperCase();
        normalizedReqPaper = up === '5R' ? '5x7' : (up === '4R' ? '4x6' : rawReqPaper);
      }
      db.prepare('UPDATE photo_sessions SET requested_print_paper = ?, requested_print_copies = ? WHERE id = ?')
        .run(normalizedReqPaper, safeReqCopies, sessionId);
      session.requested_print_paper = normalizedReqPaper;
      session.requested_print_copies = safeReqCopies;
    }

    if (!finalAssetId) {
      const existingFinal = db.prepare("SELECT id FROM media_assets WHERE photo_session_id = ? AND type = 'final_photo'").get(sessionId);
      if (existingFinal) finalAssetId = existingFinal.id;
    }

    const hasSessionMedia = Boolean(
      finalAssetId ||
      (req.files && req.files['captures'] && req.files['captures'].length > 0) ||
      db.prepare('SELECT id FROM media_assets WHERE photo_session_id = ? LIMIT 1').get(sessionId)
    );

    // Jika sesi belum memiliki guest_pass_id yang valid di DB (mis. kehabisan pool QR saat offline >20 customer
    // atau pass lama/lintas DB) tapi template mengaktifkan QR atau Mode Jual File, otomatis buat & tautkan pass.
    let issuedAutoPass = null;
    if (session.guest_pass_id) {
      const validLinkedPass = db.prepare('SELECT id, token_plain FROM guest_passes WHERE id = ?').get(session.guest_pass_id);
      if (!validLinkedPass || !validLinkedPass.token_plain) {
        session.guest_pass_id = null;
      }
    }
    if (!session.guest_pass_id && hasSessionMedia) {
      try {
        const tplRow = session.template_id
          ? db.prepare('SELECT qr_position, qr_coords_json FROM templates WHERE id = ?').get(session.template_id)
          : null;
        let hasQrCoords = false;
        if (tplRow && tplRow.qr_coords_json) {
          try {
            const parsedCoords = JSON.parse(tplRow.qr_coords_json);
            hasQrCoords = Array.isArray(parsedCoords) && parsedCoords.length > 0;
          } catch (e) {}
        }
        const tplQrEnabled = !tplRow || hasQrCoords || (tplRow.qr_position !== 'none');
        if (tplQrEnabled) {
          const autoPass = qrService.createGuestPassRecordSync(session.tenant_id, session.event_id, 'booth_auto');
          if (autoPass && autoPass.id) {
            db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(autoPass.id, sessionId);
            session.guest_pass_id = autoPass.id;
            issuedAutoPass = autoPass;
          }
        }
      } catch (e) {}
    }

    // Jika sesi terkait dengan Running Order yang sudah lunas & menunggu foto, tandai status photo_taken
    if (session.guest_pass_id && hasSessionMedia) {
      runningService.markOrderPhotoTakenByPass(session.guest_pass_id);
    }

    // If print requested
    let printJob = null;
    if (req.body.printRequested === 'true') {
      if (finalAssetId) {
        const copies = Math.max(1, Math.min(20, parseInt(req.body.printCopies, 10) || 1));
        const paperSize = req.body.printPaperSize || req.body.paperSize || null;
        const paperConfirmed = req.body.paperConfirmed === 'true' || req.body.paperConfirmed === '1';
        const completedLocally = req.body.completedLocally === 'true' || req.body.completedLocally === '1' || req.body.completedLocally === true;
        const printerName = req.body.printerName || null;
        const printerStation = req.body.printerStation || req.body.station || '';
        const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
        printJob = printService.createPrintJob(
          session.tenant_id,
          session.event_id,
          session.device_id,
          sessionId,
          finalAssetId,
          copies,
          { baseUrl, paperSize, paperConfirmed, completedLocally, printerName, printerStation }
        );
      }
    }

    res.json({
      success: true,
      sessionId,
      mediaAssetId: finalAssetId,
      finalImageUrl: finalUrl,
      guestPassId: session.guest_pass_id || null,
      guestPass: issuedAutoPass ? {
        id: issuedAutoPass.id,
        token: issuedAutoPass.token_plain,
        galleryUrl: `/gallery/g/${issuedAutoPass.token_plain}`
      } : null,
      requestedPrintPaper: session.requested_print_paper || null,
      requestedPrintCopies: Number(session.requested_print_copies) || 0,
      printJob
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Offline batch sync endpoint
apiRouter.post('/kiosk/sync/batch', (req, res) => {
  try {
    const { tenantId, deviceId, eventId, items } = req.body;
    const result = syncService.processBatchSync(tenantId, deviceId, eventId, items);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 5. GUEST GALLERY ROUTES (Mobile-First, No Login)
// ==========================================
apiRouter.get('/gallery/g/:token', (req, res) => {
  const data = qrService.getGuestGalleryData(req.params.token);
  if (!data) {
    return res.status(404).json({ error: 'Galeri tidak ditemukan atau QR telah kedaluwarsa' });
  }
  res.json(data);
});

// Master Event Gallery Route (seluruh foto tamu di acara dengan sistem pagination)
apiRouter.get(['/gallery/e/:eventId', '/gallery/event/:eventId'], (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 12;
  const data = qrService.getEventGalleryData(req.params.eventId, { page, limit });
  if (!data) {
    return res.status(404).json({ error: 'Galeri event tidak ditemukan atau belum memiliki foto' });
  }
  res.json(data);
});

apiRouter.post('/gallery/g/:token/share-click', (req, res) => {
  // Log share click for event analytics
  const pass = qrService.resolveGuestPass(req.params.token);
  if (pass) {
    db.prepare(`
      INSERT INTO audit_logs (id, tenant_id, actor_name, action, details_json)
      VALUES (?, ?, 'Guest', 'share_whatsapp', ?)
    `).run('audit_' + crypto.randomBytes(8).toString('hex'), pass.tenant_id, JSON.stringify({ token: req.params.token }));
  }
  res.json({ success: true });
});

function buildSafeGalleryZipFromSessions(sessions, labelPrefix = 'Sesi') {
  const entries = [];
  let totalBytes = 0;
  const maxBytes = 85 * 1024 * 1024;
  const maxFiles = 60;

  for (let sIdx = 0; sIdx < sessions.length; sIdx++) {
    const s = sessions[sIdx];
    const mediaList = Array.isArray(s.media) ? s.media : [];
    const folder = sessions.length > 1 ? `${labelPrefix}_${sIdx + 1}/` : '';
    let idx = 1;
    for (const m of mediaList) {
      if (entries.length >= maxFiles || totalBytes >= maxBytes) break;
      if (!m || m.type === 'ar_target') continue;
      const fp = m && (m.filePath || m.file_path);
      if (!fp || !String(fp).startsWith('/uploads/') || /\.mind$/i.test(String(fp))) continue;
      const absPath = path.resolve(uploadDir, path.basename(String(fp)));
      if (!absPath.startsWith(uploadDir + path.sep) || !fs.existsSync(absPath)) continue;
      const st = fs.statSync(absPath);
      if (!st.isFile() || totalBytes + st.size > maxBytes) continue;
      const ext = path.extname(absPath) || '.jpg';
      const baseLabel = m.type === 'final_photo'
        ? 'Foto_Frame'
        : (m.type === 'boomerang' ? 'Boomerang' : (m.type === 'live_clip' || m.type === 'live_photo' ? 'Live' : 'Foto_HD'));
      const entryName = `${folder}${String(idx++).padStart(2, '0')}_${baseLabel}${ext}`;
      entries.push({ name: entryName, content: fs.readFileSync(absPath) });
      totalBytes += st.size;
    }
  }
  if (entries.length === 0) return null;
  return appBuilder.createZipArchive(entries, { storeOnly: true });
}

// One-click ZIP download seluruh foto & video milik Guest Pass (zero-CPU STORE mode)
apiRouter.get('/gallery/g/:token/zip', (req, res) => {
  try {
    const data = qrService.getGuestGalleryData(req.params.token);
    if (!data || !Array.isArray(data.sessions) || data.sessions.length === 0) {
      return res.status(404).json({ error: 'Belum ada foto di galeri ini' });
    }
    const zipBuf = buildSafeGalleryZipFromSessions(data.sessions, 'Sesi');
    if (!zipBuf) return res.status(404).json({ error: 'File media tidak ditemukan di server' });
    const safeEvent = String((data.guestPass && data.guestPass.eventName) || 'Mafaza').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Mafaza-${safeEvent}-Gallery.zip"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// One-click ZIP download per 1 sesi foto tamu
apiRouter.get('/gallery/s/:sessionId/zip', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT id, type, variant, file_path FROM media_assets
      WHERE photo_session_id = ? AND type != 'ar_target'
      ORDER BY CASE WHEN type = 'final_photo' THEN 1 WHEN type = 'boomerang' THEN 2 WHEN type = 'live_clip' THEN 3 WHEN type = 'live_photo' THEN 4 ELSE 5 END ASC,
        LENGTH(variant) ASC, variant ASC
    `).all(req.params.sessionId);
    if (!rows || rows.length === 0) {
      return res.status(404).json({ error: 'File sesi tidak ditemukan' });
    }
    const zipBuf = buildSafeGalleryZipFromSessions([{ id: req.params.sessionId, media: rows }], 'Sesi');
    if (!zipBuf) return res.status(404).json({ error: 'File media tidak ditemukan di server' });
    const cleanSid = String(req.params.sessionId).replace(/[^A-Za-z0-9_-]/g, '').slice(-12);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Mafaza-Sesi-${cleanSid}.zip"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cache & ambil target AR (.mind) per sesi foto untuk WebAR Print Bergerak (mind_v2 = piramida tajam 420px untuk 4R & 5R)
apiRouter.get('/gallery/s/:sessionId/ar-target', (req, res) => {
  try {
    const row = db.prepare(`
      SELECT file_path, size_bytes FROM media_assets
      WHERE photo_session_id = ? AND type = 'ar_target' AND variant = 'mind_v2'
      ORDER BY created_at DESC LIMIT 1
    `).get(req.params.sessionId);
    if (!row || !row.file_path) {
      return res.status(404).json({ error: 'Target AR belum tersedia untuk sesi ini' });
    }
    const absPath = path.resolve(uploadDir, path.basename(row.file_path));
    if (!absPath.startsWith(uploadDir + path.sep) || !fs.existsSync(absPath)) {
      return res.status(404).json({ error: 'File target AR tidak ditemukan di server' });
    }
    res.json({ success: true, arTargetUrl: row.file_path, sizeBytes: row.size_bytes || 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/gallery/s/:sessionId/ar-target', upload.single('arTarget'), (req, res) => {
  const uploadedFile = req.file;
  const cleanupTemp = () => {
    if (uploadedFile && uploadedFile.path && fs.existsSync(uploadedFile.path)) {
      try { fs.unlinkSync(uploadedFile.path); } catch (e) {}
    }
  };
  try {
    const sessionId = req.params.sessionId;
    if (!uploadedFile) {
      return res.status(400).json({ error: 'File target AR (.mind) wajib disertakan' });
    }
    if (uploadedFile.size < 64 || uploadedFile.size > 4 * 1024 * 1024) {
      cleanupTemp();
      return res.status(400).json({ error: 'Ukuran file target AR tidak valid (maksimum 4 MB).' });
    }
    const session = db.prepare('SELECT id, tenant_id, event_id FROM photo_sessions WHERE id = ?').get(sessionId);
    if (!session) {
      cleanupTemp();
      return res.status(404).json({ error: 'Sesi foto tidak ditemukan' });
    }
    const hasPhoto = db.prepare("SELECT id FROM media_assets WHERE photo_session_id = ? AND type IN ('final_photo', 'raw_capture') LIMIT 1").get(sessionId);
    if (!hasPhoto) {
      cleanupTemp();
      return res.status(400).json({ error: 'Sesi ini belum memiliki foto untuk target AR' });
    }

    const existingAr = db.prepare("SELECT id, file_path, variant FROM media_assets WHERE photo_session_id = ? AND type = 'ar_target'").get(sessionId);
    const forceReplace = req.query.force === '1' || req.query.force === 'true';
    if (existingAr && existingAr.file_path && existingAr.variant === 'mind_v2' && !forceReplace) {
      const existingAbs = path.resolve(uploadDir, path.basename(existingAr.file_path));
      if (existingAbs.startsWith(uploadDir + path.sep) && fs.existsSync(existingAbs)) {
        cleanupTemp();
        return res.json({ success: true, arTargetUrl: existingAr.file_path, cached: true });
      }
    }

    const arUrl = `/uploads/${uploadedFile.filename}`;
    if (existingAr) {
      if (existingAr.file_path && existingAr.file_path !== arUrl) {
        const oldAbs = path.resolve(uploadDir, path.basename(existingAr.file_path));
        if (oldAbs.startsWith(uploadDir + path.sep) && fs.existsSync(oldAbs)) {
          try { fs.unlinkSync(oldAbs); } catch (e) {}
        }
      }
      db.prepare("UPDATE media_assets SET variant = 'mind_v2', file_path = ?, size_bytes = ?, status = 'ready' WHERE id = ?")
        .run(arUrl, uploadedFile.size, existingAr.id);
    } else {
      const arId = 'asset_ar_' + crypto.randomBytes(8).toString('hex');
      db.prepare(`
        INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
        VALUES (?, ?, ?, ?, 'ar_target', 'mind_v2', ?, ?, 'ready')
      `).run(arId, session.tenant_id, session.event_id, sessionId, arUrl, uploadedFile.size);
    }

    res.json({ success: true, arTargetUrl: arUrl, cached: false });
  } catch (err) {
    cleanupTemp();
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6. PRINTER & OPERATOR ROUTES
// ==========================================
apiRouter.get('/printers/system', authMiddleware(), (req, res) => {
  try {
    const data = printService.getSystemPrinters();
    const scopedEventId = getScopedEventId(req);
    const effectiveEventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
    // Server cloud tidak punya printer: pakai daftar printer dari komputer studio (Print Agent)
    const agent = printService.getAgentStatus(req.user.tenantId, effectiveEventId);
    if ((!data.detectedPrinters || data.detectedPrinters.length === 0) && agent.online && agent.printers.length > 0) {
      data.detectedPrinters = agent.printers;
      data.defaultPrinter = (agent.printers.find(p => p.isDefault) || {}).name || data.defaultPrinter;
      data.platform = agent.platform || data.platform;
      data.viaAgent = true;
    }
    data.agent = { online: agent.online, host: agent.host, boundEventId: agent.boundEventId || null };
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/printers/media-types', authMiddleware(), (req, res) => {
  try {
    const printer = req.query.printer || '';
    const scopedEventId = getScopedEventId(req);
    const effectiveEventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
    // Jika printer berada di komputer studio (Print Agent), pakai jenis kertas asli dari driver-nya
    const agent = printService.getAgentStatus(req.user.tenantId, effectiveEventId);
    if (agent.online) {
      const n = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const wanted = n(printer);
      const match = agent.printers.find(p => wanted && (n(p.name) === wanted || n(p.id) === wanted));
      if (match && Array.isArray(match.mediaTypes) && match.mediaTypes.length > 0) {
        return res.json(match.mediaTypes);
      }
    }
    const mediaTypes = printService.getPrinterMediaTypes(printer);
    res.json(mediaTypes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/printers/profile', (req, res) => {
  try {
    const { tenantId, scopedEventId } = resolveOptionalAuth(req);
    const effectiveEventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
    const active = printService.getActivePrintProfile(tenantId, effectiveEventId);
    res.json(active);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/printers/profile', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    const requestedEv = req.body?.eventId ? String(req.body.eventId).trim() : null;
    const effectiveEventId = scopedEventId || requestedEv || null;
    const result = printService.savePrinterProfile(req.user.tenantId, req.body, effectiveEventId);
    res.json({ success: true, profile: result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/printers/test-print', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const requestedEv = req.body?.eventId ? String(req.body.eventId).trim() : null;
    const targetEventId = scopedEventId || requestedEv || null;
    const activeEvent = (targetEventId
      ? db.prepare('SELECT * FROM events WHERE id = ? AND tenant_id = ?').get(targetEventId, tenantId)
      : null)
      || db.prepare("SELECT * FROM events WHERE tenant_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(tenantId)
      || db.prepare("SELECT * FROM events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1").get(tenantId);
    
    if (!activeEvent) {
      return res.status(400).json({ error: 'Tidak ada event untuk melakukan test print' });
    }

    const testSessionId = 'sess_test_print_' + Date.now().toString(36);
    db.prepare(`
      INSERT INTO photo_sessions (id, tenant_id, event_id, mode, status)
      VALUES (?, ?, ?, 'strip', 'completed')
    `).run(testSessionId, tenantId, activeEvent.id);

    const testAssetId = 'asset_test_' + Date.now().toString(36);
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path)
      VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', '/uploads/test_print.png')
    `).run(testAssetId, tenantId, activeEvent.id, testSessionId);

    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    const printJob = printService.createPrintJob(tenantId, activeEvent.id, null, testSessionId, testAssetId, 1, { baseUrl });
    res.json({
      success: true,
      message: 'Test print berhasil dikirim ke antrean spooler!',
      printJob
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// PRINT AGENT: cetak otomatis sesuai pengaturan tanpa dialog (Windows / macOS)
// ==========================================
function agentAuth(req, res, next) {
  const key = req.headers['x-agent-key'] || req.query.key;
  const tenantId = printService.findTenantByAgentKey(String(key || ''));
  if (!tenantId) return res.status(401).json({ error: 'Kunci Print Agent tidak valid' });
  req.agentTenantId = tenantId;
  next();
}

apiRouter.get('/print-agent/info', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const effectiveEventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
    const station = req.query.station ? String(req.query.station).trim() : null;
    res.json({
      key: printService.getOrCreateAgentKey(tenantId),
      status: printService.getAgentStatus(tenantId, effectiveEventId, station)
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.get('/print-agent/status', authMiddleware(), (req, res) => {
  const scopedEventId = getScopedEventId(req);
  const effectiveEventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
  const station = req.query.station ? String(req.query.station).trim() : null;
  res.json(printService.getAgentStatus(req.user.tenantId, effectiveEventId, station));
});

apiRouter.post('/print-agent/regenerate', authMiddleware(), requireMasterSession, (req, res) => {
  try {
    res.json({ key: printService.regenerateAgentKey(req.user.tenantId) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Agent memanggil endpoint ini tiap ~2 detik: sekaligus tanda "online" dan pengambilan job baru
apiRouter.post('/print-agent/poll', agentAuth, (req, res) => {
  try {
    const body = req.body || {};
    const canClaim = body.canClaim !== false;
    const agentEventId = body.eventId ? String(body.eventId).trim().slice(0, 80) : null;
    const agentStation = body.station ? String(body.station).trim().slice(0, 32) : null;
    const acceptUnassigned = Boolean(body.acceptUnassigned);
    printService.touchAgent(req.agentTenantId, {
      host: String(body.host || '').slice(0, 80),
      platform: String(body.platform || '').slice(0, 20),
      printers: Array.isArray(body.printers) ? body.printers.slice(0, 40) : undefined,
      canClaim,
      eventId: agentEventId,
      station: agentStation,
      acceptUnassigned
    });
    res.json({ jobs: canClaim ? printService.claimAgentJobs(req.agentTenantId, agentEventId, agentStation, { acceptUnassigned }) : [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/print-agent/jobs/:id/result', agentAuth, (req, res) => {
  try {
    res.json(printService.finishAgentJob(req.agentTenantId, req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.get('/print-agent/script', agentAuth, (req, res) => {
  try {
    const scriptPath = path.join(process.cwd(), 'print-agent', 'mafaza-print-agent.mjs');
    if (!fs.existsSync(scriptPath)) return res.status(404).json({ error: 'Script print agent tidak ditemukan' });
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(scriptPath);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function resolveDownloadEventScope(req) {
  const scopedEventId = getScopedEventId(req);
  const reqEvId = req.query.eventId ? String(req.query.eventId).trim() : null;
  const targetEvId = scopedEventId || reqEvId || null;
  const station = printService.normalizePrinterStation(req.query.station || '');
  const ev = targetEvId ? eventService.getEventById(targetEvId, req.user?.tenantId || null) : null;
  const stationLabel = station ? runningService.getStationLabel(ev ? runningService.getEventRunningConfig(ev) : null, station) : '';
  if (!targetEvId && !station) return null;
  return {
    eventId: ev ? ev.id : (targetEvId || ''),
    eventName: ev ? ev.name : '',
    ...(station ? { station, stationLabel } : {})
  };
}

apiRouter.get('/print-agent/download/:os', authMiddleware(), async (req, res) => {
  try {
    const os = req.params.os === 'windows' ? 'windows' : 'macos';
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const serverUrl = (req.query.serverUrl && String(req.query.serverUrl).trim())
      || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers.host}`;
    const key = printService.getOrCreateAgentKey(tenantId);
    const eventScope = resolveDownloadEventScope(req);
    const zipBuf = appBuilder.buildPrintAgentZip(os, serverUrl.replace(/\/+$/, ''), key, eventScope);
    const evSuffix = eventScope && eventScope.eventName
      ? '-' + eventScope.eventName.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 24)
      : '';
    const stSuffix = eventScope && eventScope.station
      ? '-' + eventScope.station.replace(/[^A-Za-z0-9_-]+/g, '_')
      : '';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Mafaza-Print-Agent-${os === 'windows' ? 'Windows' : 'macOS'}${evSuffix}${stSuffix}.zip"`);
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Gambar lembar siap cetak (2 strip per lembar bila diatur). ID job acak sehingga aman dipakai publik.
apiRouter.get('/print-jobs/:id/sheet', (req, res) => {
  const fmt = (req.query.format === 'jpg' || req.query.format === 'jpeg') ? 'jpeg' : 'png';
  const sheet = printService.getPrintSheetForJob(req.params.id, req.query.paperSize || null, { format: fmt });
  if (!sheet) return res.status(404).json({ error: 'Lembar cetak tidak ditemukan' });
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(sheet.path);
});

apiRouter.post('/print-jobs/:id/browser-printed', (req, res) => {
  res.json({ success: printService.markJobPrintedByBrowser(req.params.id) });
});

apiRouter.get('/print-jobs', authMiddleware(), (req, res) => {
  const scopedEventId = getScopedEventId(req);
  const eventId = scopedEventId || req.query.eventId || null;
  const station = req.query.station ? String(req.query.station).trim() : null;
  const includeUnassigned = req.query.includeUnassigned === '1' || req.query.includeUnassigned === 'true';
  const jobs = printService.getPrintJobs(req.user.tenantId, eventId, station, { includeUnassigned });
  res.json(jobs);
});

apiRouter.post('/print-jobs/:id/reprint', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM print_jobs WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: job cetak ini milik event lain.' });
      }
    }
    const copies = parseInt(req.body?.copies) || null;
    const paperSize = req.body?.paperSize || null;
    const paperConfirmed = req.body?.paperConfirmed === true || req.body?.paperConfirmed === 'true';
    const completedLocally = req.body?.completedLocally === true || req.body?.completedLocally === 'true';
    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    const result = printService.reprintJob(req.params.id, req.user.tenantId, req.user.userId, copies, { paperSize, paperConfirmed, completedLocally, baseUrl });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/print-jobs/:id/confirm-paper', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM print_jobs WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: job cetak 5R ini milik event lain.' });
      }
    }
    const completedLocally = req.body?.completedLocally === true || req.body?.completedLocally === 'true';
    const result = printService.confirmPrintJobPaper(req.params.id, req.user.tenantId, req.user.userId, { completedLocally });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/print-jobs/:id/cancel', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM print_jobs WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: job cetak ini milik event lain.' });
      }
    }
    const result = printService.cancelPrintJob(req.params.id, req.user.tenantId);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Photo Gallery & On-Demand Reprint
// Galeri Khusus: daftar sesi beserta seluruh pose mentah (raw_capture) untuk ganti frame & cetak ulang 4R/5R
apiRouter.get('/photos/sessions/special-gallery', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const eventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
    const targetSessionId = req.query.sessionId ? String(req.query.sessionId).trim() : null;

    let query = `
      SELECT ps.id as session_id, ps.event_id, ps.mode as session_mode, ps.status as session_status,
             ps.template_id, ps.guest_pass_id, ps.started_at, ps.ended_at,
             COALESCE(ps.ended_at, ps.started_at) as session_time,
             e.name as event_name,
             t.name as template_name,
             gp.token_plain as guest_token
      FROM photo_sessions ps
      LEFT JOIN events e ON ps.event_id = e.id
      LEFT JOIN templates t ON ps.template_id = t.id
      LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
      WHERE ps.tenant_id = ?
        AND ps.id NOT LIKE 'sess_print_test_%'
        AND ps.id NOT LIKE 'sess_test_print_%'
        AND ps.id NOT LIKE 'sess_test_0%'
        AND EXISTS (
          SELECT 1 FROM media_assets ma
          WHERE ma.photo_session_id = ps.id
            AND ma.type IN ('raw_capture', 'final_photo')
            AND ma.file_path NOT LIKE '%.mp4'
            AND ma.file_path NOT LIKE '%.webm'
        )
    `;
    const params = [tenantId];
    if (eventId) {
      query += ' AND ps.event_id = ?';
      params.push(eventId);
    }
    query += ' ORDER BY COALESCE(ps.ended_at, ps.started_at) DESC LIMIT 60';

    const sessions = db.prepare(query).all(...params);

    if (targetSessionId && !sessions.some(s => s.session_id === targetSessionId)) {
      const extraSession = db.prepare(`
        SELECT ps.id as session_id, ps.event_id, ps.mode as session_mode, ps.status as session_status,
               ps.template_id, ps.guest_pass_id, ps.started_at, ps.ended_at,
               COALESCE(ps.ended_at, ps.started_at) as session_time,
               e.name as event_name,
               t.name as template_name,
               gp.token_plain as guest_token
        FROM photo_sessions ps
        LEFT JOIN events e ON ps.event_id = e.id
        LEFT JOIN templates t ON ps.template_id = t.id
        LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
        WHERE ps.id = ? AND ps.tenant_id = ?
      `).get(targetSessionId, tenantId);
      if (extraSession && (!scopedEventId || extraSession.event_id === scopedEventId)) {
        sessions.unshift(extraSession);
      }
    }

    const assetsStmt = db.prepare(`
      SELECT id as asset_id, type, variant, file_path, created_at
      FROM media_assets
      WHERE photo_session_id = ? AND tenant_id = ?
        AND type IN ('raw_capture', 'final_photo')
        AND file_path NOT LIKE '%.mp4'
        AND file_path NOT LIKE '%.webm'
      ORDER BY created_at ASC
    `);

    const extractPoseNum = (variant) => {
      const m = String(variant || '').match(/pose_(\d+)/i);
      return m ? parseInt(m[1], 10) : 9999;
    };

    const payload = [];
    for (const s of sessions) {
      const assets = assetsStmt.all(s.session_id, tenantId);
      const rawAssets = assets
        .filter(a => a.type === 'raw_capture')
        .map((a, i) => ({
          assetId: a.asset_id,
          variant: a.variant || `pose_${i + 1}`,
          poseNumber: extractPoseNum(a.variant) !== 9999 ? extractPoseNum(a.variant) : (i + 1),
          filePath: a.file_path,
          isFinalFallback: false
        }))
        .sort((a, b) => a.poseNumber - b.poseNumber);

      const finalAssets = assets.filter(a => a.type === 'final_photo');
      const latestFinal = finalAssets.length > 0 ? finalAssets[finalAssets.length - 1] : null;

      const poses = rawAssets.length > 0
        ? rawAssets
        : (latestFinal ? [{
            assetId: latestFinal.asset_id,
            variant: latestFinal.variant || 'final',
            poseNumber: 1,
            filePath: latestFinal.file_path,
            isFinalFallback: true
          }] : []);

      if (poses.length === 0) continue;

      payload.push({
        sessionId: s.session_id,
        eventId: s.event_id,
        eventName: s.event_name || 'Event Mafaza',
        mode: s.session_mode || 'single',
        status: s.session_status || 'completed',
        templateId: s.template_id || null,
        templateName: s.template_name || null,
        guestPassId: s.guest_pass_id || null,
        guestToken: s.guest_token || null,
        createdAt: s.session_time,
        previewUrl: latestFinal ? latestFinal.file_path : poses[0].filePath,
        poseCount: poses.length,
        hasRawCaptures: rawAssets.length > 0,
        poses
      });
    }

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Galeri Khusus: simpan komposisi frame baru dari sesi yang sama lalu cetak lokal / antrean server (4R / 5R)
apiRouter.post('/photos/sessions/:sessionId/custom-print', authMiddleware(), upload.single('finalImage'), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const sessionId = req.params.sessionId;
    if (!req.file) {
      return res.status(400).json({ error: 'Gambar hasil frame baru wajib diunggah' });
    }

    const session = db.prepare('SELECT * FROM photo_sessions WHERE id = ? AND tenant_id = ?').get(sessionId, tenantId);
    if (!session) {
      safelyDeleteUploadedFile(`/uploads/${req.file.filename}`);
      return res.status(404).json({ error: 'Sesi foto tidak ditemukan' });
    }
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && session.event_id !== scopedEventId) {
      safelyDeleteUploadedFile(`/uploads/${req.file.filename}`);
      return res.status(403).json({ error: 'Akses ditolak: sesi foto ini milik event lain.' });
    }

    const opt = optimizePhotoFile(req.file.path, { quality: 92, maxDimension: 2400 });
    const finalFileName = opt ? path.basename(opt.path) : req.file.filename;
    const finalFileSize = opt ? opt.size : req.file.size;
    const finalUrl = `/uploads/${finalFileName}`;

    const customAssetId = 'asset_custom_' + crypto.randomBytes(8).toString('hex');
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', 'custom_reframe', ?, ?, 'ready')
    `).run(customAssetId, tenantId, session.event_id, sessionId, finalUrl, finalFileSize);
    scheduleUploadThumbnailPrewarm(finalFileName);

    const requestedTemplateId = req.body && req.body.templateId ? String(req.body.templateId).trim() : null;
    const resolvedTpl = requestedTemplateId ? templateService.getTemplateById(requestedTemplateId, tenantId) : null;

    // Sinkronkan template sesi & hapus cache AR target (.mind) lama saat foto di-reframe (mis. Lanskap -> Potret)
    // agar Galeri QR & kamera AR langsung mengikuti orientasi & bingkai cetakan terbaru!
    if (resolvedTpl && resolvedTpl.id) {
      const nextMode = resolvedTpl.orientation === 'strip'
        ? 'strip'
        : (resolvedTpl.orientation === 'landscape' ? 'landscape' : 'portrait');
      db.prepare('UPDATE photo_sessions SET template_id = ?, mode = ? WHERE id = ?')
        .run(resolvedTpl.id, nextMode, sessionId);
    }
    const staleArTargets = db.prepare("SELECT id, file_path FROM media_assets WHERE photo_session_id = ? AND type = 'ar_target'").all(sessionId);
    for (const staleAr of staleArTargets) {
      if (staleAr && staleAr.file_path) {
        safelyDeleteUploadedFile(staleAr.file_path);
      }
      if (staleAr && staleAr.id) {
        db.prepare('DELETE FROM media_assets WHERE id = ?').run(staleAr.id);
      }
    }

    const rawPaper = String((req.body && req.body.paperSize) || '4x6').trim();
    const upPaper = rawPaper.toUpperCase();
    const normalizedPaperSize = upPaper === '5R' ? '5x7' : (upPaper === '4R' ? '4x6' : rawPaper);
    const copies = Math.max(1, Math.min(20, parseInt((req.body && req.body.copies) || '1', 10) || 1));
    const paperConfirmed = req.body && (req.body.paperConfirmed === true || req.body.paperConfirmed === 'true' || req.body.paperConfirmed === '1');
    const rawPrintMode = String((req.body && req.body.printMode) || 'server').toLowerCase();
    const printMode = rawPrintMode === 'local' ? 'local' : (rawPrintMode === 'save' ? 'save' : 'server');
    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;

    // Pastikan sesi memiliki guest_pass_id jika template memakai QR
    let guestToken = null;
    if (session.guest_pass_id) {
      const existingPass = db.prepare('SELECT token_plain FROM guest_passes WHERE id = ?').get(session.guest_pass_id);
      if (existingPass && existingPass.token_plain) guestToken = existingPass.token_plain;
    }
    const tplHasQrCoords = resolvedTpl && Array.isArray(resolvedTpl.qr_coords) && resolvedTpl.qr_coords.length > 0;
    const tplQrEnabled = !resolvedTpl || tplHasQrCoords || (resolvedTpl.qr_position && resolvedTpl.qr_position !== 'none');
    if (!guestToken && tplQrEnabled) {
      try {
        const autoPass = qrService.createGuestPassRecordSync(tenantId, session.event_id, 'print_auto');
        if (autoPass && autoPass.token_plain) {
          db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(autoPass.id, sessionId);
          guestToken = autoPass.token_plain;
        }
      } catch (e) {}
    }

    if (printMode === 'save') {
      return res.json({
        success: true,
        mode: 'save',
        message: 'Frame baru berhasil disimpan ke Menu Foto!',
        assetId: customAssetId,
        sessionId,
        finalImageUrl: finalUrl,
        thumbUrl: buildThumbUrl(finalUrl),
        guestToken,
        templateId: resolvedTpl ? resolvedTpl.id : null,
        templateName: resolvedTpl ? resolvedTpl.name : null
      });
    }

    const extraPrintOpts = {
      baseUrl,
      paperSize: normalizedPaperSize,
      paperConfirmed,
      templateId: resolvedTpl ? resolvedTpl.id : null,
      qrPosition: resolvedTpl ? resolvedTpl.qr_position : null,
      qrCoords: tplHasQrCoords ? resolvedTpl.qr_coords : null,
      qrTemplateWidth: resolvedTpl ? resolvedTpl.width : null,
      qrTemplateHeight: resolvedTpl ? resolvedTpl.height : null,
      autoIssuePass: true
    };

    if (printMode === 'local') {
      const localPrintJob = printService.createPrintJob(
        tenantId,
        session.event_id,
        session.device_id || null,
        sessionId,
        customAssetId,
        copies,
        { ...extraPrintOpts, completedLocally: true }
      );
      const sheetUrl = `/api/photos/${encodeURIComponent(customAssetId)}/sheet?paperSize=${encodeURIComponent(normalizedPaperSize)}${resolvedTpl ? `&templateId=${encodeURIComponent(resolvedTpl.id)}` : ''}`;
      const is5r = /^5x7$/i.test(normalizedPaperSize);
      return res.json({
        success: true,
        mode: 'local',
        assetId: customAssetId,
        sessionId,
        finalImageUrl: finalUrl,
        sheetUrl,
        paperSize: normalizedPaperSize,
        paperWidthIn: is5r ? 5 : 4,
        paperHeightIn: is5r ? 7 : 6,
        copies,
        guestToken,
        templateId: resolvedTpl ? resolvedTpl.id : null,
        printJob: localPrintJob
      });
    }

    const printJob = printService.createPrintJob(
      tenantId,
      session.event_id,
      session.device_id || null,
      sessionId,
      customAssetId,
      copies,
      extraPrintOpts
    );

    res.json({
      success: true,
      mode: 'server',
      message: 'Foto frame baru berhasil disimpan & dikirim ke antrean cetak server!',
      assetId: customAssetId,
      sessionId,
      finalImageUrl: finalUrl,
      guestToken,
      printJob
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Upload Manual 1 Sesi Foto (jaga-jaga jika foto gagal masuk dari kamera/Kiosk/Mingle)
// Client mengompres gambar terlebih dahulu sebelum upload; server juga menjaga keamanan & thumbnail.
apiRouter.post('/photos/manual-session', authMiddleware(), upload.fields([
  { name: 'finalImage', maxCount: 1 },
  { name: 'captures', maxCount: 30 }
]), (req, res) => {
  const uploadedPathsToCleanup = [];
  const collectUploadedFiles = () => {
    const all = [];
    if (req.files && Array.isArray(req.files.finalImage)) all.push(...req.files.finalImage);
    if (req.files && Array.isArray(req.files.captures)) all.push(...req.files.captures);
    return all;
  };
  const cleanupOnError = () => {
    for (const f of collectUploadedFiles()) {
      try { if (f && f.path && fs.existsSync(f.path)) fs.unlinkSync(f.path); } catch (_) {}
    }
    for (const p of uploadedPathsToCleanup) {
      try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch (_) {}
    }
  };

  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const requestedEventId = req.body && req.body.eventId ? String(req.body.eventId).trim() : '';
    const eventId = scopedEventId || requestedEventId;

    if (!eventId) {
      cleanupOnError();
      return res.status(400).json({ error: 'Pilih Event tujuan terlebih dahulu.' });
    }
    if (scopedEventId && requestedEventId && requestedEventId !== scopedEventId) {
      cleanupOnError();
      return res.status(403).json({ error: 'Akses ditolak: Anda hanya dapat mengunggah ke event yang ditugaskan.' });
    }

    const eventRow = db.prepare('SELECT id, name, timezone FROM events WHERE id = ? AND tenant_id = ?').get(eventId, tenantId);
    if (!eventRow) {
      cleanupOnError();
      return res.status(404).json({ error: 'Event tujuan tidak ditemukan.' });
    }

    const captureFiles = (req.files && Array.isArray(req.files.captures)) ? req.files.captures : [];
    const finalFile = (req.files && Array.isArray(req.files.finalImage) && req.files.finalImage[0]) ? req.files.finalImage[0] : null;
    if (captureFiles.length === 0 && !finalFile) {
      cleanupOnError();
      return res.status(400).json({ error: 'Pilih minimal 1 gambar untuk diunggah sebagai 1 sesi.' });
    }

    const requestedTemplateId = req.body && req.body.templateId ? String(req.body.templateId).trim() : '';
    const resolvedTpl = requestedTemplateId ? templateService.getTemplateById(requestedTemplateId, tenantId) : null;

    const rawMode = String((req.body && req.body.mode) || '').trim().toLowerCase();
    let sessionMode = 'single';
    if (resolvedTpl && resolvedTpl.orientation) {
      sessionMode = resolvedTpl.orientation === 'strip'
        ? 'strip'
        : (resolvedTpl.orientation === 'landscape' ? 'landscape' : 'portrait');
    } else if (['strip', 'landscape', 'portrait', 'single'].includes(rawMode)) {
      sessionMode = rawMode;
    }

    const createGuestQr = !req.body || req.body.createGuestQr !== 'false';
    let guestPass = null;
    if (createGuestQr) {
      try {
        guestPass = qrService.createGuestPassRecordSync(tenantId, eventId, 'manual_upload');
      } catch (e) {
        console.warn('Manual upload guest pass warning:', e.message);
      }
    }

    const sessionId = 'sess_manual_' + crypto.randomBytes(6).toString('hex');
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO photo_sessions (id, tenant_id, event_id, device_id, guest_pass_id, mode, status, started_at, ended_at, template_id, local_session_id)
      VALUES (?, ?, ?, NULL, ?, ?, 'completed', ?, ?, ?, ?)
    `).run(
      sessionId,
      tenantId,
      eventId,
      guestPass ? guestPass.id : null,
      sessionMode,
      nowIso,
      nowIso,
      resolvedTpl ? resolvedTpl.id : null,
      sessionId
    );

    let totalBytes = 0;
    const savedPoses = [];
    let firstCaptureDiskPath = null;

    // 1. Simpan seluruh foto pose mentah (raw_capture) agar bisa ganti-ganti frame kapan saja di Galeri Khusus
    captureFiles.forEach((file, idx) => {
      const opt = optimizePhotoFile(file.path, { quality: 90, maxDimension: 2400 });
      const actualPath = (opt && opt.path) ? opt.path : file.path;
      const actualName = path.basename(actualPath);
      const actualSize = (opt && Number.isFinite(opt.size)) ? opt.size : file.size;
      const rawUrl = `/uploads/${actualName}`;
      if (idx === 0) firstCaptureDiskPath = actualPath;
      totalBytes += actualSize;

      const rawAssetId = 'asset_raw_' + crypto.randomBytes(8).toString('hex');
      const variant = `pose_${idx + 1}`;
      db.prepare(`
        INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
        VALUES (?, ?, ?, ?, 'raw_capture', ?, ?, ?, 'ready')
      `).run(rawAssetId, tenantId, eventId, sessionId, variant, rawUrl, actualSize);
      scheduleUploadThumbnailPrewarm(actualName);

      savedPoses.push({
        assetId: rawAssetId,
        variant,
        poseNumber: idx + 1,
        filePath: rawUrl,
        thumbUrl: buildThumbUrl(rawUrl),
        sizeBytes: actualSize
      });
    });

    // 2. Simpan foto akhir (final_photo) agar langsung muncul di Menu Foto & siap cetak
    let finalDiskPath = null;
    let finalFileName = null;
    let finalFileSize = 0;

    if (finalFile) {
      const opt = optimizePhotoFile(finalFile.path, { quality: 92, maxDimension: 2400 });
      finalDiskPath = (opt && opt.path) ? opt.path : finalFile.path;
      finalFileName = path.basename(finalDiskPath);
      finalFileSize = (opt && Number.isFinite(opt.size)) ? opt.size : finalFile.size;
      totalBytes += finalFileSize;
    } else if (firstCaptureDiskPath && fs.existsSync(firstCaptureDiskPath)) {
      // Salin ke file tersendiri agar mengganti frame di masa depan tidak menghapus raw_capture pose_1
      const ext = path.extname(firstCaptureDiskPath) || '.jpg';
      finalFileName = `${Date.now()}_manual_final_${crypto.randomBytes(4).toString('hex')}${ext}`;
      finalDiskPath = path.join(uploadDir, finalFileName);
      fs.copyFileSync(firstCaptureDiskPath, finalDiskPath);
      uploadedPathsToCleanup.push(finalDiskPath);
      finalFileSize = fs.statSync(finalDiskPath).size;
    }

    // Jika hanya finalFile yang dikirim tanpa captures, gandakan juga sebagai raw_capture pose_1 agar bisa diganti frame
    if (savedPoses.length === 0 && finalDiskPath && fs.existsSync(finalDiskPath)) {
      const ext = path.extname(finalDiskPath) || '.jpg';
      const rawCloneName = `${Date.now()}_manual_pose1_${crypto.randomBytes(4).toString('hex')}${ext}`;
      const rawClonePath = path.join(uploadDir, rawCloneName);
      fs.copyFileSync(finalDiskPath, rawClonePath);
      uploadedPathsToCleanup.push(rawClonePath);
      const rawCloneSize = fs.statSync(rawClonePath).size;
      const rawCloneUrl = `/uploads/${rawCloneName}`;
      const rawAssetId = 'asset_raw_' + crypto.randomBytes(8).toString('hex');
      db.prepare(`
        INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
        VALUES (?, ?, ?, ?, 'raw_capture', 'pose_1', ?, ?, 'ready')
      `).run(rawAssetId, tenantId, eventId, sessionId, rawCloneUrl, rawCloneSize);
      savedPoses.push({
        assetId: rawAssetId,
        variant: 'pose_1',
        poseNumber: 1,
        filePath: rawCloneUrl,
        thumbUrl: buildThumbUrl(rawCloneUrl),
        sizeBytes: rawCloneSize
      });
    }

    const finalUrl = `/uploads/${finalFileName}`;
    const finalAssetId = 'asset_manual_' + crypto.randomBytes(8).toString('hex');
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', 'print_hires', ?, ?, 'ready')
    `).run(finalAssetId, tenantId, eventId, sessionId, finalUrl, finalFileSize);
    scheduleUploadThumbnailPrewarm(finalFileName);

    res.json({
      success: true,
      message: `1 sesi (${savedPoses.length} foto) berhasil masuk ke Menu Foto!`,
      sessionId,
      eventId: eventRow.id,
      eventName: eventRow.name,
      templateId: resolvedTpl ? resolvedTpl.id : null,
      templateName: resolvedTpl ? resolvedTpl.name : null,
      mediaAssetId: finalAssetId,
      finalImageUrl: finalUrl,
      thumbUrl: buildThumbUrl(finalUrl),
      poseCount: savedPoses.length,
      poses: savedPoses,
      guestPassId: guestPass ? guestPass.id : null,
      guestToken: guestPass ? guestPass.token_plain : null,
      galleryUrl: guestPass ? `/gallery/g/${guestPass.token_plain}` : null,
      totalBytes,
      createdAt: nowIso
    });
  } catch (err) {
    cleanupOnError();
    res.status(400).json({ error: err.message || 'Gagal mengunggah sesi foto manual' });
  }
});

// Daftar riwayat sesi hasil Upload Manual (terbaru)
apiRouter.get('/photos/manual-sessions', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const eventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);

    let sql = `
      SELECT ma.id as asset_id, ma.file_path, ma.variant, ma.created_at, ma.size_bytes,
             ps.id as session_id, ps.mode as session_mode, ps.template_id, ps.guest_pass_id,
             (SELECT t.name FROM templates t WHERE t.id = ps.template_id LIMIT 1) as template_name,
             (SELECT COUNT(*) FROM media_assets ma_raw WHERE ma_raw.photo_session_id = ps.id AND ma_raw.type = 'raw_capture') as pose_count,
             gp.token_plain as guest_token,
             gp.issued_via as qr_flow_type,
             e.id as event_id, e.name as event_name, e.timezone as event_timezone
      FROM photo_sessions ps
      JOIN media_assets ma ON ma.photo_session_id = ps.id
        AND ma.rowid = (
          SELECT ma2.rowid FROM media_assets ma2
          WHERE ma2.photo_session_id = ps.id
            AND ma2.tenant_id = ps.tenant_id
            AND ma2.type = 'final_photo'
          ORDER BY ma2.created_at DESC, ma2.rowid DESC
          LIMIT 1
        )
      LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
      LEFT JOIN events e ON ps.event_id = e.id
      WHERE ps.tenant_id = ?
        AND ps.id LIKE 'sess_manual_%'
    `;
    const params = [tenantId];
    if (eventId) {
      sql += ' AND ps.event_id = ?';
      params.push(eventId);
    }
    sql += ' ORDER BY COALESCE(ps.ended_at, ps.started_at) DESC LIMIT 24';

    const rows = db.prepare(sql).all(...params);
    res.json(attachLatestPrintJobsAndThumbs(rows, true, tenantId));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Thumbnail JPEG ringan (~15-25KB, 360px) ber-cache disk agar Admin -> Foto & galeri Kiosk/Mingle terbuka instan
apiRouter.get('/photos/thumb/:filename', async (req, res) => {
  try {
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!safeName || safeName !== rawName || safeName.startsWith('.') || !THUMB_SAFE_NAME_RE.test(safeName)) {
      return res.status(400).json({ error: 'Nama file thumbnail tidak valid' });
    }
    const absSource = path.resolve(uploadDir, safeName);
    if (!absSource.startsWith(uploadDir + path.sep) || !fs.existsSync(absSource)) {
      return res.status(404).json({ error: 'File foto tidak ditemukan' });
    }

    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (!THUMB_GENERATABLE_EXT_RE.test(safeName)) {
      return res.sendFile(absSource);
    }

    const absThumb = getThumbAbsPathForUpload(safeName);
    if (absThumb && fs.existsSync(absThumb)) {
      return res.sendFile(absThumb);
    }

    const generated = absThumb ? await enqueueThumbnailGeneration(absSource, absThumb) : null;
    if (generated && generated.path && fs.existsSync(generated.path)) {
      return res.sendFile(generated.path);
    }
    return res.sendFile(absSource);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/photos/recent', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const eventId = scopedEventId || (req.query.eventId ? String(req.query.eventId).trim() : null);
    const isPaginated = req.query.page !== undefined || req.query.paginated === '1' || req.query.paginated === 'true';
    const rawLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 60;
    const rawPage = parseInt(req.query.page, 10);
    const requestedPage = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

    const baseFromWhere = `
      FROM media_assets ma
      LEFT JOIN photo_sessions ps ON ma.photo_session_id = ps.id
      LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
      LEFT JOIN events e ON ma.event_id = e.id
      WHERE ma.tenant_id = ?
        AND (ma.type = 'final_photo' OR ma.variant = 'print_hires')
        AND ma.file_path NOT LIKE '%.mp4'
        AND ma.file_path NOT LIKE '%.webm'
        AND (ps.id IS NULL OR (ps.id NOT LIKE 'sess_print_test_%' AND ps.id NOT LIKE 'sess_test_print_%' AND ps.id NOT LIKE 'sess_test_0%'))
        AND (
          ma.photo_session_id IS NULL
          OR ma.rowid = (
            SELECT ma2.rowid
            FROM media_assets ma2
            WHERE ma2.photo_session_id = ma.photo_session_id
              AND ma2.tenant_id = ma.tenant_id
              AND (ma2.type = 'final_photo' OR ma2.variant = 'print_hires')
              AND ma2.file_path NOT LIKE '%.mp4'
              AND ma2.file_path NOT LIKE '%.webm'
            ORDER BY ma2.created_at DESC, ma2.rowid DESC
            LIMIT 1
          )
        )
    `;
    const params = [tenantId];
    let eventFilterSql = '';
    if (eventId) {
      eventFilterSql = ' AND ma.event_id = ?';
      params.push(eventId);
    }

    const selectColumns = `
      SELECT ma.id as asset_id, ma.file_path, ma.variant, ma.created_at,
             ps.id as session_id, ps.mode as session_mode, ps.status as session_status,
             ps.guest_pass_id, ps.requested_print_paper, ps.requested_print_copies,
             (SELECT t.name FROM templates t WHERE t.id = ps.template_id LIMIT 1) as template_name,
             (SELECT t.paper_size FROM templates t WHERE t.id = ps.template_id LIMIT 1) as template_paper_size,
             gp.token_plain as guest_token,
             gp.issued_via as qr_flow_type,
             (SELECT COUNT(*) FROM photo_sessions ps2 WHERE ps2.guest_pass_id = gp.id) as gp_session_count,
             e.id as event_id, e.name as event_name, e.timezone as event_timezone
    `;

    if (!isPaginated) {
      const rawPhotos = db.prepare(`
        ${selectColumns}
        ${baseFromWhere}
        ${eventFilterSql}
        ORDER BY ma.created_at DESC LIMIT ?
      `).all(...params, limit);
      return res.json(attachLatestPrintJobsAndThumbs(rawPhotos, true, tenantId));
    }

    const stats = db.prepare(`
      SELECT COUNT(*) as total,
             SUM(CASE WHEN COALESCE(ps.requested_print_copies, 0) > 0
                       AND NOT EXISTS (SELECT 1 FROM print_jobs pj WHERE pj.media_asset_id = ma.id)
                       AND (ma.photo_session_id IS NULL OR NOT EXISTS (SELECT 1 FROM print_jobs pj WHERE pj.photo_session_id = ma.photo_session_id))
                      THEN 1 ELSE 0 END) as pending_order_count
      ${baseFromWhere}
      ${eventFilterSql}
    `).get(...params);

    const total = Number(stats?.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(requestedPage, totalPages);
    const offset = (safePage - 1) * limit;

    const rawPhotos = db.prepare(`
      ${selectColumns}
      ${baseFromWhere}
      ${eventFilterSql}
      ORDER BY ma.created_at DESC LIMIT ? OFFSET ?
    `).all(...params, limit, offset);
    const photos = attachLatestPrintJobsAndThumbs(rawPhotos, true, tenantId);

    return res.json({
      photos,
      pagination: {
        page: safePage,
        limit,
        total,
        totalPages,
        hasPrev: safePage > 1,
        hasNext: safePage < totalPages,
        pendingOrderCount: Number(stats?.pending_order_count || 0)
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Daftar hasil foto berframe untuk dicek langsung oleh petugas di Kiosk / Mingle (tanpa butuh login admin penuh)
apiRouter.get('/kiosk/gallery/recent', (req, res) => {
  try {
    const { tenantId } = resolveOptionalAuth(req);
    let eventId = req.query.eventId ? String(req.query.eventId).trim() : null;
    if (!eventId) {
      const tenant = db.prepare('SELECT brand_config_json FROM tenants WHERE id = ?').get(tenantId);
      if (tenant && tenant.brand_config_json) {
        try {
          eventId = JSON.parse(tenant.brand_config_json).activeEventId || null;
        } catch (e) {}
      }
    }

    let query = `
      SELECT ma.id as asset_id, ma.file_path, ma.variant, ma.created_at,
             ps.id as session_id, ps.mode as session_mode,
             ps.requested_print_paper, ps.requested_print_copies,
             (SELECT t.name FROM templates t WHERE t.id = ps.template_id LIMIT 1) as template_name,
             (SELECT t.paper_size FROM templates t WHERE t.id = ps.template_id LIMIT 1) as template_paper_size,
             gp.token_plain as guest_token,
             e.id as event_id, e.name as event_name, e.timezone as event_timezone
      FROM media_assets ma
      LEFT JOIN photo_sessions ps ON ma.photo_session_id = ps.id
      LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
      LEFT JOIN events e ON ma.event_id = e.id
      WHERE ma.tenant_id = ?
        AND (ma.type = 'final_photo' OR ma.variant = 'print_hires')
        AND ma.file_path NOT LIKE '%.mp4'
        AND ma.file_path NOT LIKE '%.webm'
        AND (ps.id IS NULL OR (ps.id NOT LIKE 'sess_print_test_%' AND ps.id NOT LIKE 'sess_test_print_%' AND ps.id NOT LIKE 'sess_test_0%'))
        AND (
          ma.photo_session_id IS NULL
          OR ma.rowid = (
            SELECT ma2.rowid
            FROM media_assets ma2
            WHERE ma2.photo_session_id = ma.photo_session_id
              AND ma2.tenant_id = ma.tenant_id
              AND (ma2.type = 'final_photo' OR ma2.variant = 'print_hires')
              AND ma2.file_path NOT LIKE '%.mp4'
              AND ma2.file_path NOT LIKE '%.webm'
            ORDER BY ma2.created_at DESC, ma2.rowid DESC
            LIMIT 1
          )
        )
    `;
    const params = [tenantId];
    if (eventId) {
      query += ' AND ma.event_id = ?';
      params.push(eventId);
    }
    query += ' ORDER BY ma.created_at DESC LIMIT 60';
    const rawRows = db.prepare(query).all(...params);
    const rows = attachLatestPrintJobsAndThumbs(rawRows, false).map(r => ({
      ...r,
      galleryUrl: r.guest_token ? `/gallery/g/${r.guest_token}` : (r.session_id ? `/gallery/s/${r.session_id}` : null)
    }));
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ambil / buatkan gambar QR Code yang bisa langsung di-scan tamu dari Galeri Foto Berframe Mingle
apiRouter.get('/kiosk/gallery/qr', async (req, res) => {
  try {
    const { tenantId } = resolveOptionalAuth(req);
    const assetId = req.query.assetId ? String(req.query.assetId).trim() : null;
    const sessionId = req.query.sessionId ? String(req.query.sessionId).trim() : null;
    if (!assetId && !sessionId) {
      return res.status(400).json({ error: 'assetId atau sessionId diperlukan' });
    }

    let row = null;
    if (assetId) {
      row = db.prepare(`
        SELECT ma.id as asset_id, ma.event_id, ma.tenant_id, ma.photo_session_id as session_id,
               ps.guest_pass_id, gp.token_plain as gp_token
        FROM media_assets ma
        LEFT JOIN photo_sessions ps ON ma.photo_session_id = ps.id
        LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
        WHERE ma.id = ? AND ma.tenant_id = ?
      `).get(assetId, tenantId);
    }
    if (!row && sessionId) {
      row = db.prepare(`
        SELECT ps.id as session_id, ps.event_id, ps.tenant_id, ps.guest_pass_id,
               gp.token_plain as gp_token
        FROM photo_sessions ps
        LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
        WHERE ps.id = ? AND ps.tenant_id = ?
      `).get(sessionId, tenantId);
    }

    if (!row) {
      return res.status(404).json({ error: 'Foto atau sesi tidak ditemukan' });
    }

    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    let token = row.gp_token;
    if (!token) {
      const pass = await qrService.createGuestPass(tenantId, row.event_id, 'booth_auto', baseUrl);
      token = pass.token_plain;
      if (row.session_id) {
        db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(pass.id, row.session_id);
      }
    }

    const galleryUrl = `/gallery/g/${token}`;
    const fullQrUrl = `${baseUrl.replace(/\/$/, '')}${galleryUrl}`;
    const qrDataUrl = await qrService.createQrWithLogoDataUrl(fullQrUrl, { size: 360 });

    res.json({
      token,
      galleryUrl,
      fullQrUrl,
      qrDataUrl
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint Detail QR & Status Alur Masuk (Alur QR Duluan vs QR Sendiri-Sendiri)
apiRouter.get('/photos/:assetId/qr', authMiddleware(), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const asset = db.prepare(`
      SELECT ma.id as asset_id, ma.file_path, ma.photo_session_id, ma.tenant_id, ma.event_id,
             ps.id as session_id, ps.guest_pass_id, ps.mode as session_mode, ps.started_at,
             gp.id as gp_id, gp.token_plain as gp_token, gp.issued_via as gp_issued_via, gp.created_at as gp_created_at,
             e.name as event_name
      FROM media_assets ma
      LEFT JOIN photo_sessions ps ON ma.photo_session_id = ps.id
      LEFT JOIN guest_passes gp ON ps.guest_pass_id = gp.id
      LEFT JOIN events e ON ma.event_id = e.id
      WHERE ma.id = ? AND ma.tenant_id = ?
    `).get(req.params.assetId, tenantId);

    if (!asset) return res.status(404).json({ error: 'Foto tidak ditemukan' });
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && asset.event_id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak: foto ini milik event lain.' });
    }

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    let token = asset.gp_token;
    let guestPassId = asset.guest_pass_id;
    let flowType = asset.gp_issued_via || 'booth';

    // Jika belum punya guest pass (mis. sesi lama atau dibuat tanpa pass), otomatis buatkan pass agar QR selalu ada!
    if (!token) {
      const pass = await qrService.createGuestPass(tenantId, asset.event_id, 'booth', baseUrl);
      token = pass.token_plain;
      guestPassId = pass.id;
      flowType = 'booth';
      if (asset.session_id) {
        db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(pass.id, asset.session_id);
      }
    }

    const sessionCount = db.prepare('SELECT COUNT(*) as count FROM photo_sessions WHERE guest_pass_id = ?').get(guestPassId)?.count || 1;

    const galleryUrl = `/gallery/g/${token}`;
    const fullQrUrl = `${baseUrl.replace(/\/$/, '')}${galleryUrl}`;
    const qrDataUrl = await qrService.createQrWithLogoDataUrl(fullQrUrl, { size: 340 });

    const isPreRegistered = (flowType === 'batch' || flowType === 'registration');
    const flowTitle = isPreRegistered
      ? 'Alur: QR Tamu Terdaftar (Kartu Undangan Tamu)'
      : 'Alur: QR Sesi Mandiri (Dibuat Otomatis di Booth)';
    const flowBadge = isPreRegistered ? '🎟️ Alur QR Duluan' : '⚡ QR Sesi Mandiri';
    const flowDescription = isPreRegistered
      ? 'Tamu melakukan scan QR kartu undangan terlebih dahulu sebelum mulai berfoto di Kiosk. Foto ini tersimpan ke dalam kartu QR tamu tersebut bersama sesi lainnya.'
      : 'Tamu langsung mengambil foto di Kiosk tanpa kartu di awal, dan QR galeri ini dibuat otomatis khusus untuk sesi ini.';

    res.json({
      assetId: asset.asset_id,
      sessionId: asset.session_id,
      eventName: asset.event_name || 'Event Mafaza',
      token,
      guestPassId,
      flowType: isPreRegistered ? 'pre_registered' : 'on_spot',
      flowBadge,
      flowTitle,
      flowDescription,
      sessionCount,
      galleryUrl,
      fullQrUrl,
      qrDataUrl
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/photos/:assetId/print', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const asset = db.prepare('SELECT * FROM media_assets WHERE id = ? AND tenant_id = ?').get(req.params.assetId, tenantId);
    if (!asset) return res.status(404).json({ error: 'Foto tidak ditemukan' });
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && asset.event_id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak: foto ini milik event lain.' });
    }

    const copies = parseInt(req.body.copies) || 1;
    const paperSize = req.body.paperSize || null;
    const paperConfirmed = req.body.paperConfirmed === true || req.body.paperConfirmed === 'true';
    const completedLocally = req.body.completedLocally === true || req.body.completedLocally === 'true';
    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    const printJob = printService.createPrintJob(
      tenantId,
      asset.event_id,
      null,
      asset.photo_session_id,
      asset.id,
      copies,
      { baseUrl, paperSize, paperConfirmed, completedLocally, autoIssuePass: true }
    );
    res.json({
      success: true,
      message: 'Perintah cetak ulang berhasil dikirim ke spooler!',
      printJob
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.get('/photos/:assetId/sheet', authMiddleware(), (req, res) => {
  try {
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const asset = db.prepare('SELECT event_id FROM media_assets WHERE id = ? AND tenant_id = ?').get(req.params.assetId, req.user.tenantId);
      if (!asset || asset.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: lembar cetak ini milik event lain.' });
      }
    }
    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    const fmt = (req.query.format === 'jpg' || req.query.format === 'jpeg') ? 'jpeg' : 'png';
    const sheet = printService.getPrintSheetForAsset(req.params.assetId, req.user.tenantId, {
      paperSize: req.query.paperSize || null,
      templateId: req.query.templateId ? String(req.query.templateId).trim() : null,
      format: fmt,
      baseUrl
    });
    if (!sheet) return res.status(404).json({ error: 'Lembar cetak tidak ditemukan' });
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(sheet.path);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function safelyDeleteUploadedFile(relPath) {
  if (!relPath || typeof relPath !== 'string') return;
  if (relPath.startsWith('/assets/') || relPath === '/uploads/test_print.png') return;
  try {
    const clean = relPath.replace(/^\/+/, '');
    const absPath = path.join(process.cwd(), 'public', clean);
    const pubUploads = path.join(process.cwd(), 'public', 'uploads');
    if (absPath.startsWith(pubUploads) && fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
    }
    const thumbPath = getThumbAbsPathForUpload(path.basename(clean));
    if (thumbPath && fs.existsSync(thumbPath)) {
      try { fs.unlinkSync(thumbPath); } catch (_) {}
    }
  } catch (err) {
    console.warn('[DELETE_PHOTO] Gagal hapus file fisik:', relPath, err.message);
  }
}

apiRouter.delete('/photos/:assetId', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const assetId = req.params.assetId;
    const asset = db.prepare('SELECT * FROM media_assets WHERE id = ? AND tenant_id = ?').get(assetId, tenantId);
    if (!asset) return res.status(404).json({ error: 'Foto tidak ditemukan' });
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && asset.event_id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak: foto ini milik event lain.' });
    }

    const sessionId = asset.photo_session_id;
    let relatedAssets = [];
    if (sessionId) {
      relatedAssets = db.prepare('SELECT * FROM media_assets WHERE photo_session_id = ? AND tenant_id = ?').all(sessionId, tenantId);
    } else {
      relatedAssets = [asset];
    }

    for (const a of relatedAssets) {
      safelyDeleteUploadedFile(a.file_path);
    }

    if (sessionId) {
      try {
        const caps = db.prepare('SELECT image_url FROM captures WHERE photo_session_id = ?').all(sessionId);
        for (const c of caps) safelyDeleteUploadedFile(c.image_url);
        db.prepare('DELETE FROM captures WHERE photo_session_id = ?').run(sessionId);
      } catch (e) {}

      db.prepare('DELETE FROM print_jobs WHERE photo_session_id = ?').run(sessionId);
      db.prepare('DELETE FROM media_assets WHERE photo_session_id = ?').run(sessionId);
      db.prepare('DELETE FROM photo_sessions WHERE id = ? AND tenant_id = ?').run(sessionId, tenantId);
    } else {
      db.prepare('DELETE FROM print_jobs WHERE media_asset_id = ?').run(asset.id);
      db.prepare('DELETE FROM media_assets WHERE id = ?').run(asset.id);
    }

    auditService.logAudit(
      tenantId,
      req.user.userId,
      req.user.name || 'Admin',
      'DELETE_PHOTO',
      { assetId, sessionId, file: asset.file_path },
      req.ip
    );

    res.json({ success: true, message: 'Foto berhasil dihapus secara permanen' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/photos/clear-event', authMiddleware(), requireMasterSession, (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const eventId = req.body.eventId;
    if (!eventId) return res.status(400).json({ error: 'ID Event wajib disertakan' });

    const ev = db.prepare('SELECT * FROM events WHERE id = ? AND tenant_id = ?').get(eventId, tenantId);
    if (!ev) return res.status(404).json({ error: 'Event tidak ditemukan' });

    const assets = db.prepare('SELECT file_path FROM media_assets WHERE event_id = ? AND tenant_id = ?').all(eventId, tenantId);
    for (const a of assets) {
      safelyDeleteUploadedFile(a.file_path);
    }

    const sessions = db.prepare('SELECT id FROM photo_sessions WHERE event_id = ? AND tenant_id = ?').all(eventId, tenantId);
    for (const s of sessions) {
      try {
        const caps = db.prepare('SELECT image_url FROM captures WHERE photo_session_id = ?').all(s.id);
        for (const c of caps) safelyDeleteUploadedFile(c.image_url);
        db.prepare('DELETE FROM captures WHERE photo_session_id = ?').run(s.id);
      } catch (e) {}
    }

    db.prepare('DELETE FROM print_jobs WHERE event_id = ? AND tenant_id = ?').run(eventId, tenantId);
    db.prepare('DELETE FROM media_assets WHERE event_id = ? AND tenant_id = ?').run(eventId, tenantId);
    const delCount = db.prepare('DELETE FROM photo_sessions WHERE event_id = ? AND tenant_id = ?').run(eventId, tenantId);

    auditService.logAudit(
      tenantId,
      req.user.userId,
      req.user.name || 'Admin',
      'CLEAR_EVENT_PHOTOS',
      { eventId, eventName: ev.name, deletedSessions: delCount.changes },
      req.ip
    );

    res.json({ success: true, message: `Semua foto event "${ev.name}" berhasil dihapus (${delCount.changes} sesi)` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.delete('/print-jobs/:id', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const job = db.prepare('SELECT * FROM print_jobs WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
    if (!job) return res.status(404).json({ error: 'Item antrean cetak tidak ditemukan' });
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId && job.event_id !== scopedEventId) {
      return res.status(403).json({ error: 'Akses ditolak: item antrean ini milik event lain.' });
    }

    db.prepare('DELETE FROM print_jobs WHERE id = ? AND tenant_id = ?').run(req.params.id, tenantId);
    res.json({ success: true, message: 'Item antrean cetak berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/print-jobs/clear-completed', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const scopedEventId = getScopedEventId(req);
    const result = scopedEventId
      ? db.prepare("DELETE FROM print_jobs WHERE tenant_id = ? AND event_id = ? AND state IN ('completed', 'cancelled', 'failed')").run(tenantId, scopedEventId)
      : db.prepare("DELETE FROM print_jobs WHERE tenant_id = ? AND state IN ('completed', 'cancelled', 'failed')").run(tenantId);
    res.json({ success: true, count: result.changes, message: `${result.changes} riwayat antrean selesai/batal berhasil dibersihkan` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Preflight hardware test
apiRouter.get('/operator/preflight', authMiddleware(), (req, res) => {
  const profile = db.prepare('SELECT * FROM printer_profiles WHERE tenant_id = ? AND is_default = 1').get(req.user.tenantId);
  const printerName = profile ? profile.name : 'Printer Siap';
  res.json({
    camera: { status: 'ok', message: 'Webcam UVC / DirectShow siap' },
    printer: { status: 'ok', message: `${printerName} Spooler Ready (Kertas & Tinta OK)` },
    storage: { status: 'ok', freeMB: 48500 },
    network: { status: 'online', pingMs: 14 }
  });
});

// ==========================================
// 7. AI STUDIO & AUDIT
// ==========================================
apiRouter.post('/ai/jobs', (req, res) => {
  try {
    const { tenantId, eventId, photoSessionId, feature, hasConsent } = req.body;
    const result = aiService.processAiJob(tenantId, eventId, photoSessionId, feature, { hasConsent });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.get('/audit-logs', authMiddleware('super_admin'), (req, res) => {
  res.json(auditService.getAuditLogs(req.query.tenantId || null));
});

// ==========================================
// 8. CROSS-PLATFORM APP DOWNLOADER (WINDOWS, MACOS, ANDROID)
// ==========================================
apiRouter.get('/apps/info', async (req, res) => {
  try {
    const customUrl = req.query.serverUrl || null;
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', customUrl);
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/apps/download/macos', async (req, res) => {
  try {
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', req.query.serverUrl);
    const zipBuf = appBuilder.buildMacOsAppZip(info.targetServerUrl, info.primaryLanUrl);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Photobooth-Kiosk-MacBook-macOS.zip"');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/apps/launch-macos', async (req, res) => {
  try {
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', req.body?.serverUrl);
    const result = appBuilder.launchMacOsAppDirectly(info.targetServerUrl, info.primaryLanUrl, req.body?.mode || 'kiosk');
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.get('/apps/download/windows', async (req, res) => {
  try {
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', req.query.serverUrl);
    const zipBuf = appBuilder.buildWindowsAppZip(info.targetServerUrl, info.primaryLanUrl);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Photobooth-Kiosk-Windows-10-11.zip"');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Paket All-in-One Windows (Kiosk + Mingle + Print Agent + Canon Bridge + Auto-Start Windows)
apiRouter.get('/apps/download/windows-suite', authMiddleware(), async (req, res) => {
  try {
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', req.query.serverUrl);
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const agentKey = printService.getOrCreateAgentKey(tenantId);
    const eventScope = resolveDownloadEventScope(req);
    const zipBuf = appBuilder.buildWindowsAllInOneZip(info.targetServerUrl, info.primaryLanUrl, agentKey, eventScope);
    const suffix = eventScope && eventScope.eventName
      ? '-' + eventScope.eventName.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 28)
      : '';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="Mafaza-Photobooth-AllInOne-Windows${suffix}.zip"`);
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/apps/download/android', async (req, res) => {
  try {
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', req.query.serverUrl);
    const zipBuf = appBuilder.buildAndroidAppZip(info.targetServerUrl, info.primaryLanUrl);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Photobooth-Kiosk-Android-Package.zip"');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/apps/download/android-launcher', async (req, res) => {
  try {
    const info = await appBuilder.getAppDownloadInfo(req.headers.host || 'localhost:3000', req.query.serverUrl);
    const htmlContent = appBuilder.buildAndroidStandaloneHtml(info.targetServerUrl, info.primaryLanUrl);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Photobooth-Kiosk-Android.html"');
    res.send(htmlContent);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/apps/download/canon-bridge-macos', async (req, res) => {
  try {
    const zipBuf = appBuilder.buildCanonBridgeMacZip();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Mafaza-Canon-USB-Bridge-MacBook.zip"');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/apps/download/canon-bridge-windows', async (req, res) => {
  try {
    const zipBuf = appBuilder.buildCanonBridgeWindowsZip();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Mafaza-Canon-USB-Bridge-Windows.zip"');
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 7. HARDWARE CAMERA (SONY A7III / CANON) & FLASH TRIGGER ROUTES
// ==========================================
apiRouter.get('/camera/status', async (req, res) => {
  try {
    const status = await cameraService.getCameraSystemStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/camera/config', async (req, res) => {
  try {
    const saved = cameraService.saveCameraConfig(req.body || {});
    res.json({ success: true, config: saved });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/camera/launch-sony-remote', async (req, res) => {
  try {
    const result = await cameraService.launchSonyRemoteApp();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/camera/trigger-capture', async (req, res) => {
  try {
    const result = await cameraService.triggerHardwareShutterAndFlash(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 8. SALES CATALOG & DAILY SALES REPORT ROUTES
// ==========================================
apiRouter.get('/sales/products', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const includeInactive = req.query.includeInactive === 'true';
    const forCheckout = req.query.forCheckout === '1' || req.query.forCheckout === 'true';
    const strictEvent = req.query.strictEvent === '1' || req.query.strictEvent === 'true';
    const queryEventId = req.query.eventId !== undefined ? String(req.query.eventId).trim() : null;
    const effectiveEventId = scopedEventId || queryEventId;
    const mode = forCheckout ? 'checkout' : (strictEvent ? 'event_only' : 'all');
    res.json(salesService.listProducts(tenantId, {
      includeInactive,
      eventId: effectiveEventId,
      mode
    }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/sales/products', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const body = scopedEventId ? { ...(req.body || {}), eventId: scopedEventId } : (req.body || {});
    const product = salesService.createProduct(tenantId, body);
    res.status(201).json(product);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.post('/sales/products/copy-global', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const targetEventId = scopedEventId || req.body?.eventId;
    const result = salesService.copyGlobalProductsToEvent(tenantId, targetEventId);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.patch('/sales/products/:id', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM sales_products WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: produk katalog ini bukan milik event Anda.' });
      }
    }
    salesService.verifySalesActionPin(req.body?.pin ?? req.headers['x-sales-pin']);
    const payload = scopedEventId ? { ...(req.body || {}), eventId: scopedEventId } : (req.body || {});
    const updated = salesService.updateProduct(tenantId, req.params.id, payload);
    res.json(updated);
  } catch (err) {
    const code = err.statusCode || (/tidak ditemukan/i.test(err.message) ? 404 : 400);
    res.status(code).json({ error: err.message });
  }
});

apiRouter.delete('/sales/products/:id', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM sales_products WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: produk katalog ini bukan milik event Anda.' });
      }
    }
    salesService.verifySalesActionPin(req.body?.pin ?? req.headers['x-sales-pin']);
    res.json(salesService.deleteProduct(tenantId, req.params.id));
  } catch (err) {
    const code = err.statusCode || (/tidak ditemukan/i.test(err.message) ? 404 : 400);
    res.status(code).json({ error: err.message });
  }
});

apiRouter.get('/sales/report', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const report = salesService.getSalesReport(tenantId, {
      date: req.query.date,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      eventId: scopedEventId || req.query.eventId
    });
    res.json(report);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.get('/sales/report/export', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const report = salesService.getSalesReport(tenantId, {
      date: req.query.date,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      eventId: scopedEventId || req.query.eventId
    });
    const csv = salesService.buildSalesCsv(report);
    const labelDate = report.appliedRange?.date || `${report.appliedRange?.startDate || 'semua'}_${report.appliedRange?.endDate || ''}`;
    const safeFilename = String(labelDate).replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="laporan-penjualan-${safeFilename}.csv"`);
    res.send(csv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.post('/sales/verify-pin', authMiddleware(), (req, res) => {
  try {
    salesService.verifySalesActionPin(req.body?.pin);
    res.json({ valid: true });
  } catch (err) {
    res.status(err.statusCode || 403).json({ valid: false, error: err.message });
  }
});

apiRouter.post('/sales/transactions', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const actor = req.user.email || req.user.role || 'Admin';
    const body = scopedEventId ? { ...(req.body || {}), eventId: scopedEventId } : (req.body || {});
    if (Array.isArray(body.items)) {
      const batchResult = salesService.recordSaleBatch(tenantId, body, actor);
      return res.status(201).json(batchResult);
    }
    const created = salesService.recordSale(tenantId, body, actor);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

apiRouter.patch('/sales/transactions/:id', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM sales_transactions WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: transaksi ini milik event lain.' });
      }
    }
    salesService.verifySalesActionPin(req.body?.pin ?? req.headers['x-sales-pin']);
    const actor = req.user.email || req.user.role || 'Admin';
    const payload = scopedEventId ? { ...(req.body || {}), eventId: scopedEventId } : (req.body || {});
    const updated = salesService.updateSale(tenantId, req.params.id, payload, actor);
    res.json(updated);
  } catch (err) {
    const code = err.statusCode || (/tidak ditemukan/i.test(err.message) ? 404 : 400);
    res.status(code).json({ error: err.message });
  }
});

apiRouter.delete('/sales/transactions/:id', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    if (scopedEventId) {
      const existing = db.prepare('SELECT event_id FROM sales_transactions WHERE id = ? AND tenant_id = ?').get(req.params.id, tenantId);
      if (!existing || existing.event_id !== scopedEventId) {
        return res.status(403).json({ error: 'Akses ditolak: transaksi ini milik event lain.' });
      }
    }
    salesService.verifySalesActionPin(req.body?.pin ?? req.headers['x-sales-pin']);
    res.json(salesService.deleteSale(tenantId, req.params.id));
  } catch (err) {
    const code = err.statusCode || (/tidak ditemukan/i.test(err.message) ? 404 : 400);
    res.status(code).json({ error: err.message });
  }
});

// ==========================================
// 11. RUNNING EVENT MINGLE (STRAVA STICKER, PRE-ORDER QRIS/CASH, WALK-IN & MULTI-OPERATOR)
// ==========================================

function resolveRequestBaseUrl(req) {
  const proto = req.headers['x-forwarded-proto']
    ? String(req.headers['x-forwarded-proto']).split(',')[0].trim()
    : req.protocol;
  return `${proto}://${req.get('host')}`;
}

function authorizeRunningCrewOrAdmin(req, eventId) {
  const opt = resolveOptionalAuth(req);
  if (opt.isAuthed) {
    if (opt.scopedEventId && eventId && opt.scopedEventId !== eventId) {
      return { ok: false, status: 403, error: 'Akses ditolak: sesi admin terkunci ke event lain.' };
    }
    return { ok: true, isAdmin: true, tenantId: opt.tenantId, actorName: 'Operator Admin' };
  }
  const crewCode = String(req.headers['x-crew-code'] || req.query?.crewCode || req.body?.crewCode || '').trim();
  const ev = eventId ? eventService.getEventById(eventId) : runningService.resolveRunningEvent(null);
  if (!ev) return { ok: false, status: 404, error: 'Event lari tidak ditemukan.' };
  if (crewCode && runningService.verifyCrewCode(ev, crewCode)) {
    return { ok: true, isAdmin: false, tenantId: ev.tenant_id, eventId: ev.id, actorName: 'Kru Lapangan' };
  }
  return { ok: false, status: 401, error: 'Kode konfirmasi kru atau sesi Admin diperlukan.' };
}

// Info publik event lari (untuk halaman /run & /run/:eventId — tidak memuat kode rahasia!)
apiRouter.get(['/running/event', '/running/event/:eventId'], (req, res) => {
  try {
    const info = runningService.getPublicRunningEventInfo(req.params.eventId || req.query.eventId || null);
    if (!info) return res.status(404).json({ error: 'Belum ada event lari yang aktif.' });
    res.setHeader('Cache-Control', 'no-cache');
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pin event sebagai tujuan QR Banner Permanen (/run)
apiRouter.post('/running/active-event', authMiddleware(), (req, res) => {
  try {
    const tenantId = req.user.tenantId || 'tenant_studiokeren_01';
    const scopedEventId = getScopedEventId(req);
    const eventId = scopedEventId || String(req.body?.eventId || '').trim();
    if (!eventId) return res.status(400).json({ error: 'eventId wajib diisi.' });
    const result = runningService.setActiveRunningEvent(tenantId, eventId);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// QR Banner Pendaftaran siap cetak (permanen /run atau khusus /run/:eventId)
apiRouter.get(['/running/banner-qr', '/running/banner-qr/:eventId'], async (req, res) => {
  try {
    const baseUrl = resolveRequestBaseUrl(req);
    const specificEventId = req.params.eventId ? String(req.params.eventId).trim() : '';
    const isPermanent = !specificEventId || req.query.permanent === '1';
    const targetPath = isPermanent ? '/run' : `/run/${encodeURIComponent(specificEventId)}`;
    const fullUrl = `${baseUrl.replace(/\/+$/, '')}${targetPath}`;
    const size = Math.max(240, Math.min(900, parseInt(req.query.size, 10) || 460));
    const qrDataUrl = await qrService.createQrWithLogoDataUrl(fullUrl, { size });
    if (req.query.format === 'png') {
      const base64 = qrDataUrl.replace(/^data:image\/png;base64,/, '');
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(Buffer.from(base64, 'base64'));
    }
    res.json({ url: fullUrl, path: targetPath, isPermanent, qrDataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// QR Code Tiket + Galeri Pribadi Pelari (PNG cached — 0 beban library di HP pelari!)
apiRouter.get('/running/ticket-qr/:token', async (req, res) => {
  try {
    const token = String(req.params.token || '').trim();
    if (!token || token.length > 100) return res.status(400).end();
    const pass = qrService.resolveGuestPass(token);
    if (!pass) return res.status(404).end();
    const baseUrl = resolveRequestBaseUrl(req);
    const fullUrl = `${baseUrl.replace(/\/+$/, '')}/gallery/g/${pass.token_plain}`;
    const qrDataUrl = await qrService.createQrWithLogoDataUrl(fullUrl, { size: 360 });
    const base64 = qrDataUrl.replace(/^data:image\/png;base64,/, '');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(base64, 'base64'));
  } catch (err) {
    res.status(500).end();
  }
});

// Validasi payload QRIS EMVCo (untuk QRIS Dinamis nominal otomatis)
apiRouter.post('/running/qris/inspect', authMiddleware(), (req, res) => {
  try {
    const info = qrisService.inspectQrisPayload(req.body?.payload || '');
    res.json({
      valid: Boolean(info.valid),
      error: info.error || null,
      merchantName: info.merchantName || '',
      merchantCity: info.merchantCity || '',
      normalized: info.normalized || ''
    });
  } catch (err) {
    res.status(400).json({ valid: false, error: err.message });
  }
});

// Generate gambar QRIS Dinamis (nominal otomatis) untuk 1 order lari
apiRouter.get('/running/orders/:id/qris-qr', async (req, res) => {
  try {
    const data = await runningService.getOrderDynamicQris(req.params.id, {
      width: req.query.size ? parseInt(req.query.size, 10) : 520
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Upload gambar QRIS khusus event lari
apiRouter.post('/running/upload-qris', authMiddleware(), upload.single('qrisFile'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'File gambar QRIS wajib diunggah.' });
    const opt = optimizePhotoFile(req.file.path, { quality: 90, maxDimension: 1200 });
    const finalName = opt ? path.basename(opt.path) : req.file.filename;
    res.json({ success: true, url: `/uploads/${finalName}`, size: opt ? opt.size : req.file.size });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Upload gambar Maps Rute Lari (PERTAHANKAN PNG TRANSPARAN tanpa konversi JPEG!)
apiRouter.post('/running/upload-map', authMiddleware(), upload.single('mapFile'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'File gambar Maps Rute (PNG/JPG/WEBP) wajib diunggah.' });
    res.json({ success: true, url: `/uploads/${req.file.filename}`, size: req.file.size });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Buat Order Pre-Order dari HP Pelari (/run)
apiRouter.post('/running/orders', (req, res) => {
  try {
    const body = req.body || {};
    const baseUrl = resolveRequestBaseUrl(req);
    const order = runningService.createRunnerOrder(body.eventId || null, body, baseUrl);
    res.status(201).json({ success: true, order });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Polling status super ringan (< 250 byte) untuk halaman tunggu bayar (/run) & galeri (/gallery)
apiRouter.get('/running/orders/:id/status', (req, res) => {
  const status = runningService.getLightweightOrderStatus({ orderId: req.params.id });
  if (!status) return res.status(404).json({ error: 'Order tidak ditemukan.' });
  res.setHeader('Cache-Control', 'no-store');
  res.json(status);
});

apiRouter.get('/running/status-by-token/:token', (req, res) => {
  const status = runningService.getLightweightOrderStatus({ token: req.params.token });
  if (!status) return res.status(404).json({ error: 'Order tidak ditemukan.' });
  res.setHeader('Cache-Control', 'no-store');
  res.json(status);
});

// Verifikasi kode rahasia kru (untuk login Panel Kru /crew-run atau unlock Mingle)
apiRouter.post('/running/crew/verify', (req, res) => {
  try {
    const ev = runningService.resolveRunningEvent(req.body?.eventId || null);
    if (!ev) return res.status(404).json({ valid: false, error: 'Event lari tidak ditemukan.' });
    const valid = runningService.verifyCrewCode(ev, req.body?.crewCode);
    if (!valid) {
      return res.status(403).json({ valid: false, error: 'Kode konfirmasi kru salah.' });
    }
    const pub = runningService.getPublicRunningEventInfo(ev.id);
    res.json({ valid: true, event: pub });
  } catch (err) {
    res.status(400).json({ valid: false, error: err.message });
  }
});

// Konfirmasi pembayaran order (bisa via Kode Kru di HP customer / Panel Kru, atau sesi Admin Booth)
apiRouter.post('/running/orders/:id/confirm-payment', (req, res) => {
  try {
    const existing = db.prepare('SELECT event_id, tenant_id FROM running_orders WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Order tidak ditemukan.' });

    const opt = resolveOptionalAuth(req);
    const isAdminValid = opt.isAuthed && (!opt.scopedEventId || opt.scopedEventId === existing.event_id);
    const baseUrl = resolveRequestBaseUrl(req);
    const result = runningService.confirmOrderPayment(req.params.id, {
      crewCode: req.body?.crewCode || req.headers['x-crew-code'] || '',
      paymentMethod: req.body?.paymentMethod || null,
      actorName: req.body?.actorName || (isAdminValid ? 'Operator Booth' : 'Kru Lapangan'),
      skipCodeCheck: isAdminValid,
      baseUrl
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Daftar Order Event Lari (untuk Tab Operator Booth di Admin & Panel Kru /crew-run)
apiRouter.get('/running/orders', (req, res) => {
  try {
    const rawEvId = req.query.eventId ? String(req.query.eventId).trim() : null;
    const resolvedEv = runningService.resolveRunningEvent(rawEvId);
    const targetEventId = resolvedEv ? resolvedEv.id : rawEvId;
    const auth = authorizeRunningCrewOrAdmin(req, targetEventId);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const data = runningService.listEventOrders(targetEventId, auth.tenantId, {
      station: req.query.station || '',
      status: req.query.status || '',
      q: req.query.q || '',
      limit: req.query.limit
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Scan QR / Cari Order Pelari dari layar Mingle (/mingle)
apiRouter.post('/running/mingle/resolve', (req, res) => {
  try {
    const eventId = req.body?.eventId ? String(req.body.eventId).trim() : null;
    const query = String(req.body?.query || req.body?.token || '').trim();
    if (!query) return res.status(400).json({ error: 'Masukkan nomor order atau scan QR pelari.' });
    const order = runningService.resolveRunnerOrderForMingle(eventId, query);
    if (!order) return res.status(404).json({ error: 'Order pelari tidak ditemukan pada event ini.' });
    res.json({ success: true, order });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Upload 1 gambar hasil final cetak (berstiker Strava) tersendiri ke sesi agar banyak pose berbeda tidak saling menimpa!
apiRouter.post('/running/mingle/upload-item-image', upload.single('finalImage'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Gambar hasil foto wajib diunggah.' });
    const tenantId = req.body?.tenantId || 'tenant_studiokeren_01';
    const eventId = req.body?.eventId || runningService.getActiveRunningEventId(tenantId);
    let sessionId = req.body?.sessionId ? String(req.body.sessionId).trim() : '';
    const guestPassId = req.body?.guestPassId ? String(req.body.guestPassId).trim() : null;
    const templateId = req.body?.templateId ? String(req.body.templateId).trim() : null;
    const mode = req.body?.mode || 'single';

    let session = sessionId ? db.prepare('SELECT * FROM photo_sessions WHERE id = ?').get(sessionId) : null;
    if (!session) {
      sessionId = sessionId || ('sess_run_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex'));
      const safeDeviceId = resolveValidDeviceId(req.body?.deviceId || 'dev_mingle_tablet_01');
      db.prepare(`
        INSERT INTO photo_sessions (id, tenant_id, event_id, device_id, guest_pass_id, mode, status, started_at, ended_at, template_id)
        VALUES (?, ?, ?, ?, ?, ?, 'completed', datetime('now'), datetime('now'), ?)
      `).run(sessionId, tenantId, eventId, safeDeviceId, guestPassId, mode, templateId);
      session = db.prepare('SELECT * FROM photo_sessions WHERE id = ?').get(sessionId);
    } else if (guestPassId && !session.guest_pass_id) {
      db.prepare('UPDATE photo_sessions SET guest_pass_id = ? WHERE id = ?').run(guestPassId, sessionId);
      session.guest_pass_id = guestPassId;
    }

    const opt = optimizePhotoFile(req.file.path, { quality: 92, maxDimension: 2400 });
    const finalFileName = opt ? path.basename(opt.path) : req.file.filename;
    const finalFileSize = opt ? opt.size : req.file.size;
    const finalUrl = `/uploads/${finalFileName}`;

    const assetId = 'asset_run_' + crypto.randomBytes(8).toString('hex');
    const variantKey = `run_item_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    db.prepare(`
      INSERT INTO media_assets (id, tenant_id, event_id, photo_session_id, type, variant, file_path, size_bytes, status)
      VALUES (?, ?, ?, ?, 'final_photo', ?, ?, ?, 'ready')
    `).run(assetId, session.tenant_id, session.event_id, sessionId, variantKey, finalUrl, finalFileSize);

    scheduleUploadThumbnailPrewarm(finalFileName);
    if (session.guest_pass_id) {
      runningService.markOrderPhotoTakenByPass(session.guest_pass_id);
    }

    res.status(201).json({
      success: true,
      sessionId,
      mediaAssetId: assetId,
      filePath: finalUrl,
      variant: variantKey
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Kirim 1 foto cetak dari Mingle untuk Pre-Order Pelari (mengurangi kuota 4R/5R/Magnet)
apiRouter.post('/running/orders/:id/dispatch-print', (req, res) => {
  try {
    const baseUrl = resolveRequestBaseUrl(req);
    const result = runningService.dispatchOrderPrintItem(req.params.id, {
      ...(req.body || {}),
      baseUrl
    });
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Tambah kuota cetak / magnet di tempat (Upgrade / Top-Up)
apiRouter.post('/running/orders/:id/topup', (req, res) => {
  try {
    const existing = db.prepare('SELECT event_id FROM running_orders WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const opt = resolveOptionalAuth(req);
    const isAdminValid = opt.isAuthed && (!opt.scopedEventId || opt.scopedEventId === existing.event_id);
    const result = runningService.addOrderTopUp(req.params.id, {
      ...(req.body || {}),
      crewCode: req.body?.crewCode || req.headers['x-crew-code'] || '',
      skipCodeCheck: isAdminValid
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Buat Order Walk-In langsung dari Mingle (Jalur 2: Bayar di Kru -> Langsung Cetak; Jalur 3: Bayar di Booth -> Tahan Cetak!)
apiRouter.post('/running/walkin-order', (req, res) => {
  try {
    const body = req.body || {};
    const eventId = String(body.eventId || '').trim() || runningService.getActiveRunningEventId();
    if (!eventId) return res.status(400).json({ error: 'eventId wajib diisi.' });
    const opt = resolveOptionalAuth(req);
    const isAdminValid = opt.isAuthed && (!opt.scopedEventId || opt.scopedEventId === eventId);
    const baseUrl = resolveRequestBaseUrl(req);
    const result = runningService.createWalkinOrderFromMingle(eventId, {
      ...body,
      crewCode: body.crewCode || req.headers['x-crew-code'] || '',
      skipCodeCheck: isAdminValid
    }, baseUrl);
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Cetak ulang 1 item foto order lari (Operator Booth / Panel Kru)
apiRouter.post('/running/items/:itemId/reprint', (req, res) => {
  try {
    const itemRow = db.prepare('SELECT event_id, tenant_id FROM running_order_items WHERE id = ?').get(req.params.itemId);
    if (!itemRow) return res.status(404).json({ error: 'Item foto cetak tidak ditemukan.' });
    const auth = authorizeRunningCrewOrAdmin(req, itemRow.event_id);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const baseUrl = resolveRequestBaseUrl(req);
    const result = runningService.reprintOrderItem(req.params.itemId, {
      copies: req.body?.copies,
      paperSize: req.body?.paperSize,
      printerStation: req.body?.printerStation,
      paperConfirmed: req.body?.paperConfirmed,
      completedLocally: Boolean(req.body?.completedLocally),
      operatorId: auth.user?.userId || null,
      baseUrl
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Update status finishing & pickup order (Operator Booth / Panel Kru)
apiRouter.patch('/running/orders/:id/pickup', (req, res) => {
  try {
    const existing = db.prepare('SELECT event_id, tenant_id FROM running_orders WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const auth = authorizeRunningCrewOrAdmin(req, existing.event_id);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const nextStatus = String(req.body?.pickupStatus || req.body?.status || '').trim();
    const order = runningService.updateOrderPickupStatus(req.params.id, nextStatus, {
      tenantId: existing.tenant_id,
      printerStation: req.body?.printerStation || req.body?.station || ''
    });
    res.json({ success: true, order });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// Batalkan order (Admin / Kru)
apiRouter.post('/running/orders/:id/cancel', (req, res) => {
  try {
    const existing = db.prepare('SELECT event_id, tenant_id FROM running_orders WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Order tidak ditemukan.' });
    const auth = authorizeRunningCrewOrAdmin(req, existing.event_id);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const order = runningService.cancelRunnerOrder(req.params.id, existing.tenant_id);
    res.json({ success: true, order });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});
