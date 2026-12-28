import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import dotenv from 'dotenv';

import { initDatabase, db } from './db/database.js';
import { apiRouter } from './routes/api.js';
import { appDownloadRouter } from './routes/app-downloads.js';
import { cleanupOldPrintSheets } from './services/sheet.js';
import { verifyToken, createToken } from './services/auth.js';
import { getGuestGalleryData, getEventGalleryData } from './services/qr.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize DB schema & seeds
initDatabase();

// Kebijakan retensi foto event: TIDAK ada auto-hapus otomatis.
// Admin menerima notifikasi masa aktif habis untuk diperpanjang (add-on) atau dihapus manual.

// Bersihkan file temp hasil sheet cetak lama (> 1 jam) saat boot & setiap 1 jam
try {
  cleanupOldPrintSheets(3600 * 1000, true);
} catch (e) {}
const sheetCleanupTimer = setInterval(() => cleanupOldPrintSheets(3600 * 1000, true), 3600 * 1000);
if (sheetCleanupTimer.unref) sheetCleanupTimer.unref();

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Zero-dependency cookie parser
app.use((req, res, next) => {
  req.cookies = {};
  const header = req.headers.cookie;
  if (header) {
    header.split(';').forEach(c => {
      const idx = c.indexOf('=');
      if (idx !== -1) {
        const key = c.substring(0, idx).trim();
        const val = c.substring(idx + 1).trim();
        try { req.cookies[key] = decodeURIComponent(val); } catch (e) { req.cookies[key] = val; }
      }
    });
  }
  next();
});

const publicDir = path.join(__dirname, '../public');

// Protected Admin Dashboard Route (Kode Master Owner default: 99313354, atau Kode Rahasia per Event)
// Ditempatkan SEBELUM express.static agar /admin.html tidak bisa diakses langsung tanpa autentikasi
app.get(['/admin', '/admin.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Cookie');
  const token = req.cookies?.pb_admin_auth || req.cookies?.pb_token || req.query?.auth || req.query?.token;
  const requestedEventId = req.query?.event ? String(req.query.event).trim() : null;

  const verified = token ? verifyToken(token) : null;
  if (!verified) {
    res.setHeader('X-Mafaza-Page', 'admin-login');
    return res.sendFile(path.join(publicDir, 'admin-login.html'));
  }

  // Jika link admin khusus event (?event=...) dibuka saat sesi terkunci ke event lain, minta login ulang untuk event tersebut
  if (verified.scopedEventId) {
    if (requestedEventId && verified.scopedEventId !== requestedEventId) {
      res.setHeader('X-Mafaza-Page', 'admin-login');
      return res.sendFile(path.join(publicDir, 'admin-login.html'));
    }
    const evExists = db.prepare('SELECT id FROM events WHERE id = ?').get(verified.scopedEventId);
    if (!evExists) {
      res.setHeader('X-Mafaza-Page', 'admin-login');
      return res.sendFile(path.join(publicDir, 'admin-login.html'));
    }
  }

  // Refresh cookies on response so future requests without query param are seamlessly authenticated
  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
  const secureAttr = isHttps ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `pb_admin_auth=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureAttr}`,
    `pb_token=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=2592000${secureAttr}`
  ]);
  res.setHeader('X-Mafaza-Page', 'admin');

  res.sendFile(path.join(publicDir, 'admin.html'));
});

// Admin Login page route
app.get('/admin/login', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Cookie');
  res.setHeader('X-Mafaza-Page', 'admin-login');

  const isForcedLogout = req.query?.logged_out === '1' || req.query?.expired === '1';
  if (isForcedLogout) {
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    const secureAttr = isHttps ? '; Secure' : '';
    res.setHeader('Set-Cookie', [
      `pb_admin_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureAttr}`,
      `pb_token=; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureAttr}`
    ]);
    return res.sendFile(path.join(publicDir, 'admin-login.html'));
  }

  const token = req.cookies?.pb_admin_auth || req.cookies?.pb_token || req.query?.auth || req.query?.token;
  const requestedEventId = req.query?.event ? String(req.query.event).trim() : null;
  const verified = token ? verifyToken(token) : null;
  if (verified) {
    if (!verified.scopedEventId || !requestedEventId || verified.scopedEventId === requestedEventId) {
      return res.redirect(requestedEventId ? `/admin?event=${encodeURIComponent(requestedEventId)}` : '/admin');
    }
  }
  res.sendFile(path.join(publicDir, 'admin-login.html'));
});

// Service Worker headers: allow root scope & prevent browser caching SW file
app.get(['/sw.js', '/sw-kiosk.js'], (req, res) => {
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Content-Type', 'application/javascript');
  res.sendFile(path.join(publicDir, 'sw.js'));
});

// Static files (admin.html sudah dilindungi di atas)
app.use('/uploads', express.static(path.join(publicDir, 'uploads'), {
  maxAge: '365d',
  immutable: true
}));
app.use(appDownloadRouter);
app.use(express.static(publicDir));

// Prevent 404 console error for favicon.ico
app.get('/favicon.ico', (req, res) => res.status(204).end());

// Attach API Router
app.use('/api', apiRouter);

// WebSocket for real-time print status & kiosk telemetry
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'connected', message: 'Photobooth Realtime Server Connected' }));

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      // Broadcast to other clients if needed (e.g. operator monitoring kiosk)
      wss.clients.forEach((client) => {
        if (client !== ws && client.readyState === 1) {
          client.send(JSON.stringify(data));
        }
      });
    } catch (e) {}
  });
});

// Broadcast helper
export function broadcastEvent(eventType, payload) {
  const msg = JSON.stringify({ type: eventType, payload });
  wss.clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(msg);
    }
  });
}

// Serve Frontend SPA / HTML pages
app.get('/super', (req, res) => {
  res.sendFile(path.join(publicDir, 'super.html'));
});

app.get('/operator', (req, res) => {
  res.sendFile(path.join(publicDir, 'operator.html'));
});

app.get('/kiosk', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(publicDir, 'kiosk.html'));
});

app.get('/mingle', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(publicDir, 'mingle.html'));
});

app.get(['/run', '/run/:eventId'], (req, res) => {
  res.sendFile(path.join(publicDir, 'run.html'));
});

app.get(['/crew-run', '/crew-run/:eventId'], (req, res) => {
  res.sendFile(path.join(publicDir, 'crew-run.html'));
});

let cachedGalleryHtml = null;
let cachedGalleryMtime = 0;

function escapeMetaAttr(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sendGalleryHtmlWithMeta(req, res, galleryData) {
  const galleryFile = path.join(publicDir, 'gallery.html');
  try {
    const st = fs.statSync(galleryFile);
    if (!cachedGalleryHtml || st.mtimeMs !== cachedGalleryMtime) {
      cachedGalleryHtml = fs.readFileSync(galleryFile, 'utf8');
      cachedGalleryMtime = st.mtimeMs;
    }
    const proto = req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : req.protocol;
    const origin = `${proto}://${req.get('host')}`;
    const eventName = (galleryData && galleryData.guestPass && galleryData.guestPass.eventName) || 'Mafaza Photobooth';
    const tenantName = (galleryData && galleryData.guestPass && galleryData.guestPass.tenantName) || 'Mafaza Moments';
    let firstImageRel = '/assets/logo-mafaza.jpg';
    const thumbCfg = galleryData && galleryData.isEventGallery ? galleryData.galleryThumbnail : null;
    if (thumbCfg && thumbCfg.mode === 'custom' && thumbCfg.url && String(thumbCfg.url).trim()) {
      firstImageRel = String(thumbCfg.url).trim();
    } else if (thumbCfg && thumbCfg.mode === 'default_logo') {
      firstImageRel = '/assets/logo-mafaza.jpg';
    } else if (galleryData && Array.isArray(galleryData.sessions) && galleryData.sessions.length > 0) {
      const mList = galleryData.sessions[0].media || [];
      const imgMedia = mList.find(m => m && /\.(jpe?g|png|webp)$/i.test(m.filePath || ''));
      if (imgMedia && imgMedia.filePath) firstImageRel = imgMedia.filePath;
    }
    const ogTitle = escapeMetaAttr(`${eventName} — Galeri Foto Tamu`);
    const ogDesc = escapeMetaAttr(`Unduh foto HD, Live Photo, Boomerang & hidupkan foto cetak Anda dengan kamera AR dari ${tenantName}!`);
    const resolvedOgImage = /^https?:\/\//i.test(firstImageRel)
      ? firstImageRel
      : `${origin}${firstImageRel.startsWith('/') ? '' : '/'}${firstImageRel}`;
    const ogImage = escapeMetaAttr(resolvedOgImage);
    const ogUrl = escapeMetaAttr(`${origin}${req.originalUrl}`);
    const ogTags = `<meta property="og:type" content="website">\n  <meta property="og:title" content="${ogTitle}">\n  <meta property="og:description" content="${ogDesc}">\n  <meta property="og:image" content="${ogImage}">\n  <meta property="og:url" content="${ogUrl}">\n  <meta name="twitter:card" content="summary_large_image">\n  <meta name="twitter:image" content="${ogImage}">\n</head>`;
    const html = cachedGalleryHtml.replace('</head>', ogTags);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (e) {
    res.sendFile(galleryFile);
  }
}

app.get('/gallery/g/:token', (req, res) => {
  const data = getGuestGalleryData(req.params.token);
  sendGalleryHtmlWithMeta(req, res, data);
});

app.get(['/gallery/e/:eventId', '/gallery/event/:eventId'], (req, res) => {
  const data = getEventGalleryData(req.params.eventId, { page: 1, limit: 1 });
  sendGalleryHtmlWithMeta(req, res, data);
});

app.get('/gallery', (req, res) => {
  res.sendFile(path.join(publicDir, 'gallery.html'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// Global Express Error Handler (Menangani error multer, ukuran upload berlebih, atau exception route secara aman)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : (err.status || 400);
  const msg = err.code === 'LIMIT_FILE_SIZE'
    ? 'Ukuran file terlalu besar (maksimum 35 MB).'
    : (err.message || 'Terjadi kesalahan pada server.');
  if (req.originalUrl.startsWith('/api')) {
    return res.status(status).json({ error: msg });
  }
  return res.status(status).send(msg);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n=======================================================`);
  console.log(`🎉 PHOTOBOOTH SAAS FULL SYSTEM RUNNING ON LOCALHOST!`);
  console.log(`🌐 URL: http://localhost:${PORT}`);
  console.log(`-------------------------------------------------------`);
  console.log(`• Beranda & Portal Switcher: http://localhost:${PORT}`);
  console.log(`• Super Admin Dashboard   : http://localhost:${PORT}/super`);
  console.log(`• Business Admin Dashboard: http://localhost:${PORT}/admin`);
  console.log(`• Operator & Hardware Pre : http://localhost:${PORT}/operator`);
  console.log(`• Kiosk Touchscreen Booth : http://localhost:${PORT}/kiosk`);
  console.log(`=======================================================\n`);
});
