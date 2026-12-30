import crypto from 'node:crypto';
import { db, runInTransaction } from '../db/database.js';

const VALID_PAYMENT_METHODS = new Set(['Tunai', 'QRIS', 'Transfer', 'Lainnya']);
const SALES_ACTION_PIN = String(process.env.SALES_ACTION_PIN || '1318');

export function verifySalesActionPin(pin) {
  const input = String(pin ?? '').trim();
  const expected = SALES_ACTION_PIN;
  const bufIn = Buffer.from(input, 'utf8');
  const bufExp = Buffer.from(expected, 'utf8');
  if (!input || bufIn.length !== bufExp.length || !crypto.timingSafeEqual(bufIn, bufExp)) {
    const err = new Error('PIN salah! Masukkan PIN 1318 untuk mengedit atau menghapus penjualan.');
    err.statusCode = 403;
    throw err;
  }
  return true;
}

/**
 * Resolves the tenant's local calendar date (YYYY-MM-DD) and time (HH:MM)
 * using the matching event timezone or active event timezone (fallback Asia/Makassar).
 */
export function getTenantLocalDateInfo(tenantId, eventId = null, now = new Date()) {
  let timeZone = 'Asia/Makassar';
  try {
    let row = null;
    if (eventId) {
      row = db.prepare('SELECT timezone FROM events WHERE id = ? AND tenant_id = ?').get(eventId, tenantId);
    }
    if (!row) {
      row = db.prepare("SELECT timezone FROM events WHERE tenant_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1").get(tenantId);
    }
    if (row && row.timezone) {
      timeZone = row.timezone;
    }
  } catch (e) {}

  try {
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now);
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(now);
    return { timeZone, date, time };
  } catch (e) {
    const iso = now.toISOString();
    return { timeZone: 'UTC', date: iso.slice(0, 10), time: iso.slice(11, 16) };
  }
}

function resolveProductEventId(tenantId, rawEventId) {
  if (rawEventId === undefined || rawEventId === null) return null;
  const trimmed = String(rawEventId).trim();
  if (!trimmed || trimmed === 'all' || trimmed === 'global') return null;
  const ev = db.prepare('SELECT id FROM events WHERE id = ? AND tenant_id = ?').get(trimmed, tenantId);
  if (!ev) throw new Error('Event tidak ditemukan.');
  return ev.id;
}

export function listProducts(tenantId, { includeInactive = false, eventId = null, mode = 'all' } = {}) {
  const activeClause = includeInactive ? '' : 'AND p.active = 1';
  const rawEv = eventId === null || eventId === undefined ? '' : String(eventId).trim();

  const selectPrefix = `
    SELECT p.id, p.tenant_id, p.event_id, e.name as event_name,
           p.name, p.category, p.price, p.unit, p.active, p.created_at, p.updated_at
    FROM sales_products p
    LEFT JOIN events e ON e.id = p.event_id
  `;
  const orderClause = `ORDER BY p.active DESC, CASE WHEN p.event_id IS NULL THEN 1 ELSE 0 END ASC, COALESCE(e.name, '') ASC, p.category ASC, p.name ASC`;

  if (mode === 'checkout' && rawEv && rawEv !== 'all' && rawEv !== 'global') {
    const eventRows = db.prepare(`
      ${selectPrefix}
      WHERE p.tenant_id = ? ${activeClause} AND p.event_id = ?
      ${orderClause}
    `).all(tenantId, rawEv);
    if (eventRows.length > 0) {
      return eventRows.map((row) => ({ ...row, catalog_scope: 'event' }));
    }
    const fallbackRows = db.prepare(`
      ${selectPrefix}
      WHERE p.tenant_id = ? ${activeClause} AND p.event_id IS NULL
      ${orderClause}
    `).all(tenantId);
    return fallbackRows.map((row) => ({ ...row, catalog_scope: 'global_fallback' }));
  }

  if (mode === 'event_only') {
    if (!rawEv || rawEv === 'global') {
      return db.prepare(`
        ${selectPrefix}
        WHERE p.tenant_id = ? ${activeClause} AND p.event_id IS NULL
        ${orderClause}
      `).all(tenantId);
    }
    return db.prepare(`
      ${selectPrefix}
      WHERE p.tenant_id = ? ${activeClause} AND p.event_id = ?
      ${orderClause}
    `).all(tenantId, rawEv);
  }

  if (rawEv === 'global') {
    return db.prepare(`
      ${selectPrefix}
      WHERE p.tenant_id = ? ${activeClause} AND p.event_id IS NULL
      ${orderClause}
    `).all(tenantId);
  }
  if (rawEv && rawEv !== 'all') {
    return db.prepare(`
      ${selectPrefix}
      WHERE p.tenant_id = ? ${activeClause} AND p.event_id = ?
      ${orderClause}
    `).all(tenantId, rawEv);
  }

  return db.prepare(`
    ${selectPrefix}
    WHERE p.tenant_id = ? ${activeClause}
    ${orderClause}
  `).all(tenantId);
}

export function createProduct(tenantId, data = {}) {
  const name = String(data.name || '').trim();
  if (!name) {
    throw new Error('Nama produk wajib diisi.');
  }
  const category = String(data.category || 'Umum').trim() || 'Umum';
  const unit = String(data.unit || 'pcs').trim() || 'pcs';
  const rawPrice = Number(data.price);
  if (!Number.isFinite(rawPrice) || rawPrice < 0) {
    throw new Error('Harga produk tidak valid.');
  }
  const price = Math.round(rawPrice);
  const active = data.active === false || data.active === 0 ? 0 : 1;
  const eventId = resolveProductEventId(tenantId, data.eventId);
  const id = 'prod_' + crypto.randomBytes(6).toString('hex');

  db.prepare(`
    INSERT INTO sales_products (id, tenant_id, event_id, name, category, price, unit, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, tenantId, eventId, name, category, price, unit, active);

  return db.prepare(`
    SELECT p.*, e.name as event_name
    FROM sales_products p
    LEFT JOIN events e ON e.id = p.event_id
    WHERE p.id = ? AND p.tenant_id = ?
  `).get(id, tenantId);
}

export function copyGlobalProductsToEvent(tenantId, targetEventId) {
  const eventId = resolveProductEventId(tenantId, targetEventId);
  if (!eventId) {
    throw new Error('Pilih event tujuan untuk menyalin katalog produk.');
  }
  const globals = db.prepare(`
    SELECT name, category, price, unit
    FROM sales_products
    WHERE tenant_id = ? AND event_id IS NULL AND active = 1
    ORDER BY category ASC, name ASC
  `).all(tenantId);
  const existingNames = new Set(
    db.prepare(`
      SELECT LOWER(TRIM(name)) as lname
      FROM sales_products
      WHERE tenant_id = ? AND event_id = ? AND active = 1
    `).all(tenantId, eventId).map((r) => r.lname)
  );

  let copiedCount = 0;
  runInTransaction(() => {
    const insertStmt = db.prepare(`
      INSERT INTO sales_products (id, tenant_id, event_id, name, category, price, unit, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const g of globals) {
      const key = String(g.name || '').trim().toLowerCase();
      if (!key || existingNames.has(key)) continue;
      const id = 'prod_' + crypto.randomBytes(6).toString('hex');
      insertStmt.run(id, tenantId, eventId, g.name, g.category || 'Umum', Math.round(Number(g.price) || 0), g.unit || 'pcs');
      existingNames.add(key);
      copiedCount += 1;
    }
  });

  return {
    copiedCount,
    products: listProducts(tenantId, { eventId, mode: 'event_only' })
  };
}

export function updateProduct(tenantId, productId, data = {}) {
  const current = db.prepare('SELECT * FROM sales_products WHERE id = ? AND tenant_id = ?').get(productId, tenantId);
  if (!current) {
    throw new Error('Produk tidak ditemukan.');
  }

  const name = data.name !== undefined ? String(data.name).trim() : current.name;
  if (!name) throw new Error('Nama produk tidak boleh kosong.');
  const category = data.category !== undefined ? (String(data.category).trim() || 'Umum') : current.category;
  const unit = data.unit !== undefined ? (String(data.unit).trim() || 'pcs') : current.unit;
  let price = current.price;
  if (data.price !== undefined) {
    const parsed = Number(data.price);
    if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Harga produk tidak valid.');
    price = Math.round(parsed);
  }
  const active = data.active !== undefined ? (data.active ? 1 : 0) : current.active;
  const eventId = data.eventId !== undefined ? resolveProductEventId(tenantId, data.eventId) : (current.event_id || null);

  db.prepare(`
    UPDATE sales_products
    SET event_id = ?, name = ?, category = ?, price = ?, unit = ?, active = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND tenant_id = ?
  `).run(eventId, name, category, price, unit, active, productId, tenantId);

  return db.prepare(`
    SELECT p.*, e.name as event_name
    FROM sales_products p
    LEFT JOIN events e ON e.id = p.event_id
    WHERE p.id = ? AND p.tenant_id = ?
  `).get(productId, tenantId);
}

export function deleteProduct(tenantId, productId) {
  const res = db.prepare('DELETE FROM sales_products WHERE id = ? AND tenant_id = ?').run(productId, tenantId);
  if (!res.changes) {
    throw new Error('Produk tidak ditemukan.');
  }
  return { deleted: true, id: productId };
}

function normalizeDateString(raw) {
  const str = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(str) ? str : null;
}

function normalizeTimeString(raw) {
  const str = String(raw || '').trim();
  return /^\d{2}:\d{2}$/.test(str) ? str : null;
}

function resolveSaleEventId(tenantId, rawEventId) {
  if (rawEventId && String(rawEventId).trim() && String(rawEventId).trim() !== 'all') {
    const ev = db.prepare('SELECT id FROM events WHERE id = ? AND tenant_id = ?').get(String(rawEventId).trim(), tenantId);
    if (!ev) throw new Error('Event tidak ditemukan.');
    return ev.id;
  }
  return null;
}

function normalizeSaleItemInput(tenantId, item = {}) {
  let product = null;
  if (item.productId) {
    product = db.prepare('SELECT * FROM sales_products WHERE id = ? AND tenant_id = ?').get(String(item.productId), tenantId);
    if (!product) throw new Error('Produk yang dipilih tidak ditemukan.');
  }

  const productName = String(item.productName || (product && product.name) || '').trim();
  if (!productName) {
    throw new Error('Pilih produk atau ketik nama produk yang terjual.');
  }

  const category = String(item.category || (product && product.category) || 'Umum').trim() || 'Umum';
  const unit = String(item.unit || (product && product.unit) || 'pcs').trim() || 'pcs';

  const rawUnitPrice = item.unitPrice !== undefined && item.unitPrice !== '' && item.unitPrice !== null
    ? Number(item.unitPrice)
    : (product ? Number(product.price) : NaN);
  if (!Number.isFinite(rawUnitPrice) || rawUnitPrice < 0) {
    throw new Error(`Harga satuan untuk "${productName}" tidak valid.`);
  }
  const unitPrice = Math.round(rawUnitPrice);

  const rawQty = Number(item.quantity ?? 1);
  if (!Number.isFinite(rawQty) || rawQty < 1 || rawQty > 10000) {
    throw new Error(`Jumlah terjual untuk "${productName}" minimal 1.`);
  }
  const quantity = Math.round(rawQty);

  return {
    product,
    productName,
    category,
    unit,
    unitPrice,
    quantity,
    totalAmount: unitPrice * quantity,
    saveToCatalog: !product && Boolean(item.saveToCatalog)
  };
}

function insertNormalizedSaleRow(tenantId, normalizedItem, sharedMeta) {
  let savedProductId = normalizedItem.product ? normalizedItem.product.id : null;
  if (normalizedItem.saveToCatalog) {
    const created = createProduct(tenantId, {
      eventId: sharedMeta.eventId,
      name: normalizedItem.productName,
      category: normalizedItem.category,
      price: normalizedItem.unitPrice,
      unit: normalizedItem.unit
    });
    savedProductId = created.id;
  }

  const id = 'sale_' + crypto.randomBytes(6).toString('hex');
  db.prepare(`
    INSERT INTO sales_transactions (
      id, tenant_id, receipt_id, event_id, photo_session_id, media_asset_id,
      product_id, product_name, category, unit,
      unit_price, quantity, total_amount, payment_method, customer_name, notes,
      sold_date, sold_time, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, tenantId, sharedMeta.receiptId, sharedMeta.eventId,
    sharedMeta.photoSessionId, sharedMeta.mediaAssetId,
    savedProductId,
    normalizedItem.productName, normalizedItem.category, normalizedItem.unit,
    normalizedItem.unitPrice, normalizedItem.quantity, normalizedItem.totalAmount,
    sharedMeta.paymentMethod, sharedMeta.customerName, sharedMeta.notes,
    sharedMeta.soldDate, sharedMeta.soldTime, sharedMeta.actorName
  );
  return id;
}

function resolveSharedReceiptMeta(tenantId, data = {}, actorName = 'Admin') {
  const eventId = resolveSaleEventId(tenantId, data.eventId);
  const rawMethod = String(data.paymentMethod || 'Tunai').trim();
  const paymentMethod = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'Tunai';
  const customerName = String(data.customerName || '').trim().slice(0, 120);
  const notes = String(data.notes || '').trim().slice(0, 300);
  const localNow = getTenantLocalDateInfo(tenantId, eventId);
  const soldDate = normalizeDateString(data.soldDate) || localNow.date;
  const soldTime = normalizeTimeString(data.soldTime) || localNow.time;
  const rawReceipt = String(data.receiptId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  const receiptId = rawReceipt || ('rcp_' + crypto.randomBytes(6).toString('hex'));
  const rawSessionId = String(data.photoSessionId || '').trim().slice(0, 120);
  const rawAssetId = String(data.mediaAssetId || '').trim().slice(0, 120);

  return {
    receiptId,
    eventId,
    photoSessionId: rawSessionId || null,
    mediaAssetId: rawAssetId || null,
    paymentMethod,
    customerName,
    notes,
    soldDate,
    soldTime,
    actorName: String(actorName || 'Admin').slice(0, 80)
  };
}

export function recordSale(tenantId, data = {}, actorName = 'Admin') {
  const item = normalizeSaleItemInput(tenantId, data);
  const meta = resolveSharedReceiptMeta(tenantId, data, actorName);
  const id = runInTransaction(() => insertNormalizedSaleRow(tenantId, item, meta));

  return db.prepare(`
    SELECT s.*, e.name as event_name
    FROM sales_transactions s
    LEFT JOIN events e ON e.id = s.event_id
    WHERE s.id = ? AND s.tenant_id = ?
  `).get(id, tenantId);
}

export function recordSaleBatch(tenantId, data = {}, actorName = 'Admin') {
  const rawItems = Array.isArray(data.items) ? data.items : [];
  if (rawItems.length === 0) {
    throw new Error('Keranjang belanja kosong. Tambahkan minimal 1 produk.');
  }
  if (rawItems.length > 50) {
    throw new Error('Maksimal 50 produk dalam 1 nota penjualan.');
  }

  const normalizedItems = rawItems.map((it) => normalizeSaleItemInput(tenantId, it));
  const meta = resolveSharedReceiptMeta(tenantId, data, actorName);

  const insertedIds = runInTransaction(() =>
    normalizedItems.map((item) => insertNormalizedSaleRow(tenantId, item, meta))
  );

  const placeholders = insertedIds.map(() => '?').join(', ');
  const items = db.prepare(`
    SELECT s.*, e.name as event_name
    FROM sales_transactions s
    LEFT JOIN events e ON e.id = s.event_id
    WHERE s.tenant_id = ? AND s.id IN (${placeholders})
    ORDER BY s.created_at ASC, s.id ASC
  `).all(tenantId, ...insertedIds);

  return {
    receiptId: meta.receiptId,
    itemsCount: items.length,
    totalQuantity: items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0),
    totalAmount: items.reduce((sum, it) => sum + (Number(it.total_amount) || 0), 0),
    items
  };
}

export function updateSale(tenantId, saleId, data = {}, actorName = 'Admin') {
  const current = db.prepare('SELECT * FROM sales_transactions WHERE id = ? AND tenant_id = ?').get(saleId, tenantId);
  if (!current) {
    const err = new Error('Transaksi penjualan tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }

  const productName = data.productName !== undefined
    ? String(data.productName).trim()
    : current.product_name;
  if (!productName) {
    throw new Error('Nama produk tidak boleh kosong.');
  }

  const category = data.category !== undefined
    ? (String(data.category).trim() || 'Umum')
    : current.category;
  const unit = data.unit !== undefined
    ? (String(data.unit).trim() || 'pcs')
    : current.unit;

  const unitPrice = data.unitPrice !== undefined && data.unitPrice !== '' && data.unitPrice !== null
    ? Math.round(Number(data.unitPrice))
    : Number(current.unit_price);
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new Error('Harga satuan penjualan tidak valid.');
  }

  const quantity = data.quantity !== undefined && data.quantity !== '' && data.quantity !== null
    ? Math.round(Number(data.quantity))
    : Number(current.quantity);
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > 10000) {
    throw new Error('Jumlah terjual minimal 1.');
  }
  const totalAmount = unitPrice * quantity;

  let eventId = current.event_id;
  if (data.eventId !== undefined) {
    const rawEv = String(data.eventId || '').trim();
    if (!rawEv || rawEv === 'all') {
      eventId = null;
    } else {
      const ev = db.prepare('SELECT id FROM events WHERE id = ? AND tenant_id = ?').get(rawEv, tenantId);
      if (!ev) throw new Error('Event tidak ditemukan.');
      eventId = ev.id;
    }
  }

  const rawMethod = data.paymentMethod !== undefined ? String(data.paymentMethod).trim() : current.payment_method;
  const paymentMethod = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'Tunai';
  const customerName = data.customerName !== undefined
    ? String(data.customerName || '').trim().slice(0, 120)
    : (current.customer_name || '');
  const notes = data.notes !== undefined
    ? String(data.notes || '').trim().slice(0, 300)
    : (current.notes || '');
  const soldDate = data.soldDate !== undefined
    ? (normalizeDateString(data.soldDate) || current.sold_date)
    : current.sold_date;
  const soldTime = data.soldTime !== undefined
    ? (normalizeTimeString(data.soldTime) || current.sold_time)
    : current.sold_time;

  db.prepare(`
    UPDATE sales_transactions
    SET event_id = ?, product_name = ?, category = ?, unit = ?,
        unit_price = ?, quantity = ?, total_amount = ?, payment_method = ?,
        customer_name = ?, notes = ?, sold_date = ?, sold_time = ?
    WHERE id = ? AND tenant_id = ?
  `).run(
    eventId, productName, category, unit,
    unitPrice, quantity, totalAmount, paymentMethod,
    customerName, notes, soldDate, soldTime,
    saleId, tenantId
  );

  return db.prepare(`
    SELECT s.*, e.name as event_name
    FROM sales_transactions s
    LEFT JOIN events e ON e.id = s.event_id
    WHERE s.id = ? AND s.tenant_id = ?
  `).get(saleId, tenantId);
}

export function deleteSale(tenantId, saleId) {
  const res = db.prepare('DELETE FROM sales_transactions WHERE id = ? AND tenant_id = ?').run(saleId, tenantId);
  if (!res.changes) {
    const err = new Error('Transaksi penjualan tidak ditemukan.');
    err.statusCode = 404;
    throw err;
  }
  return { deleted: true, id: saleId };
}

export function getSalesReport(tenantId, filters = {}) {
  const localNow = getTenantLocalDateInfo(tenantId, filters.eventId || null);
  const rawDate = String(filters.date || '').trim();
  let startDate = normalizeDateString(filters.startDate);
  let endDate = normalizeDateString(filters.endDate);
  if (startDate && !endDate) endDate = localNow.date;
  if (!startDate && endDate) startDate = endDate;
  if (startDate && endDate && startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }
  const eventId = filters.eventId && filters.eventId !== 'all' ? String(filters.eventId).trim() : null;

  const whereParts = ['s.tenant_id = ?'];
  const params = [tenantId];

  let appliedRange = { mode: 'day', date: localNow.date, startDate: localNow.date, endDate: localNow.date };
  if (startDate && endDate) {
    whereParts.push('s.sold_date >= ? AND s.sold_date <= ?');
    params.push(startDate, endDate);
    appliedRange = startDate === endDate
      ? { mode: 'day', date: startDate, startDate, endDate }
      : { mode: 'range', date: null, startDate, endDate };
  } else if (rawDate === 'all') {
    appliedRange = { mode: 'all', date: 'all', startDate: null, endDate: null };
  } else {
    const targetDay = normalizeDateString(rawDate) || localNow.date;
    whereParts.push('s.sold_date = ?');
    params.push(targetDay);
    appliedRange = { mode: 'day', date: targetDay, startDate: targetDay, endDate: targetDay };
  }

  if (eventId) {
    whereParts.push('s.event_id = ?');
    params.push(eventId);
  }

  const rows = db.prepare(`
    SELECT s.*, e.name as event_name
    FROM sales_transactions s
    LEFT JOIN events e ON e.id = s.event_id
    WHERE ${whereParts.join(' AND ')}
    ORDER BY s.sold_date DESC, s.sold_time DESC, s.created_at DESC
  `).all(...params);

  let totalRevenue = 0;
  let totalItemsSold = 0;
  const receiptIds = new Set();
  const receiptCounts = new Map();
  const byPaymentMethod = {};
  const productMap = new Map();
  const dailyMap = new Map();

  for (const row of rows) {
    const receiptKey = row.receipt_id || row.id;
    receiptIds.add(receiptKey);
    receiptCounts.set(receiptKey, (receiptCounts.get(receiptKey) || 0) + 1);

    const qty = Number(row.quantity) || 0;
    const rev = Number(row.total_amount) || 0;
    totalRevenue += rev;
    totalItemsSold += qty;

    const method = row.payment_method || 'Tunai';
    if (!byPaymentMethod[method]) {
      byPaymentMethod[method] = { method, _receipts: new Set(), transactionsCount: 0, totalQty: 0, totalRevenue: 0 };
    }
    byPaymentMethod[method]._receipts.add(receiptKey);
    byPaymentMethod[method].transactionsCount = byPaymentMethod[method]._receipts.size;
    byPaymentMethod[method].totalQty += qty;
    byPaymentMethod[method].totalRevenue += rev;

    const pKey = `${row.product_name}__${row.unit || 'pcs'}`;
    if (!productMap.has(pKey)) {
      productMap.set(pKey, {
        productId: row.product_id || null,
        productName: row.product_name,
        category: row.category || 'Umum',
        unit: row.unit || 'pcs',
        totalQty: 0,
        totalRevenue: 0,
        transactionsCount: 0,
        lastUnitPrice: Number(row.unit_price) || 0
      });
    }
    const pAgg = productMap.get(pKey);
    pAgg.totalQty += qty;
    pAgg.totalRevenue += rev;
    pAgg.transactionsCount += 1;

    const dKey = row.sold_date;
    if (!dailyMap.has(dKey)) {
      dailyMap.set(dKey, {
        date: dKey,
        _receipts: new Set(),
        totalQty: 0,
        totalRevenue: 0,
        itemCounts: new Map()
      });
    }
    const dAgg = dailyMap.get(dKey);
    dAgg._receipts.add(receiptKey);
    dAgg.totalQty += qty;
    dAgg.totalRevenue += rev;
    dAgg.itemCounts.set(row.product_name, (dAgg.itemCounts.get(row.product_name) || 0) + qty);
  }

  for (const m of Object.values(byPaymentMethod)) {
    delete m._receipts;
  }

  const itemsSold = Array.from(productMap.values()).sort((a, b) =>
    (b.totalQty - a.totalQty) || (b.totalRevenue - a.totalRevenue) || a.productName.localeCompare(b.productName)
  );

  const dailyBreakdown = Array.from(dailyMap.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((d) => ({
      date: d.date,
      transactionsCount: d._receipts.size,
      totalQty: d.totalQty,
      totalRevenue: d.totalRevenue,
      itemsSummary: Array.from(d.itemCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name, qty]) => `${name} (${qty})`)
        .join(', ')
    }));

  const annotatedTransactions = rows.map((row) => {
    const key = row.receipt_id || row.id;
    return {
      ...row,
      receipt_item_count: receiptCounts.get(key) || 1
    };
  });

  return {
    todayDate: localNow.date,
    timeZone: localNow.timeZone,
    appliedRange,
    summary: {
      totalRevenue,
      totalItemsSold,
      totalTransactions: receiptIds.size,
      totalLineItems: rows.length,
      byPaymentMethod
    },
    itemsSold,
    dailyBreakdown,
    transactions: annotatedTransactions
  };
}

function escapeCsvCell(val) {
  let str = String(val ?? '');
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function buildSalesCsv(report) {
  const header = [
    'Tanggal',
    'Jam',
    'No. Nota',
    'Event',
    'Nama Produk',
    'Kategori',
    'Jumlah',
    'Satuan',
    'Harga Satuan (Rp)',
    'Total (Rp)',
    'Metode Bayar',
    'Pembeli',
    'Catatan',
    'Kasir'
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of report.transactions || []) {
    lines.push([
      row.sold_date,
      row.sold_time,
      row.receipt_id || row.id,
      row.event_name || '-',
      row.product_name,
      row.category || 'Umum',
      row.quantity,
      row.unit || 'pcs',
      row.unit_price,
      row.total_amount,
      row.payment_method || 'Tunai',
      row.customer_name || '',
      row.notes || '',
      row.created_by || 'Admin'
    ].map(escapeCsvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

function buildPaymentSummaryFromRows(txRows) {
  if (!Array.isArray(txRows) || txRows.length === 0) return null;
  const seenIds = new Set();
  const uniqueRows = [];
  for (const r of txRows) {
    if (!r || !r.id || seenIds.has(r.id)) continue;
    seenIds.add(r.id);
    uniqueRows.push(r);
  }
  if (uniqueRows.length === 0) return null;

  let totalAmount = 0;
  let totalItems = 0;
  const methodsSet = new Set();
  const receiptIds = new Set();
  const itemAgg = new Map();

  for (const r of uniqueRows) {
    const qty = Number(r.quantity) || 0;
    const amt = Number(r.total_amount) || 0;
    totalAmount += amt;
    totalItems += qty;
    if (r.payment_method) methodsSet.add(r.payment_method);
    receiptIds.add(r.receipt_id || r.id);

    const key = `${String(r.product_name || '').trim().toLowerCase()}|${Number(r.unit_price) || 0}`;
    if (!itemAgg.has(key)) {
      itemAgg.set(key, {
        productName: r.product_name || 'Produk',
        quantity: 0,
        unitPrice: Number(r.unit_price) || 0,
        totalAmount: 0,
        unit: r.unit || 'pcs'
      });
    }
    const bucket = itemAgg.get(key);
    bucket.quantity += qty;
    bucket.totalAmount += amt;
  }

  const items = Array.from(itemAgg.values());
  const itemsSummary = items.map((it) => `${it.productName} (${it.quantity}×)`).join(', ');
  const paymentMethods = Array.from(methodsSet);

  return {
    paid: true,
    totalAmount,
    totalItems,
    transactionCount: receiptIds.size,
    paymentMethods,
    itemsSummary,
    items,
    transactions: uniqueRows.map((r) => ({
      id: r.id,
      receipt_id: r.receipt_id || r.id,
      product_name: r.product_name,
      category: r.category,
      unit: r.unit,
      quantity: Number(r.quantity) || 0,
      unit_price: Number(r.unit_price) || 0,
      total_amount: Number(r.total_amount) || 0,
      payment_method: r.payment_method || 'Tunai',
      customer_name: r.customer_name || '',
      notes: r.notes || '',
      sold_date: r.sold_date,
      sold_time: r.sold_time
    }))
  };
}

export function getSessionPaymentSummaries(tenantId, { sessionIds = [], assetIds = [] } = {}) {
  const cleanSessionIds = Array.from(new Set((sessionIds || []).map((v) => String(v || '').trim()).filter(Boolean)));
  const cleanAssetIds = Array.from(new Set((assetIds || []).map((v) => String(v || '').trim()).filter(Boolean)));
  const bySession = new Map();
  const byAsset = new Map();
  if (!tenantId || (cleanSessionIds.length === 0 && cleanAssetIds.length === 0)) {
    return { bySession, byAsset };
  }

  const clauses = [];
  const params = [tenantId];
  if (cleanSessionIds.length > 0) {
    clauses.push(`photo_session_id IN (${cleanSessionIds.map(() => '?').join(',')})`);
    params.push(...cleanSessionIds);
  }
  if (cleanAssetIds.length > 0) {
    clauses.push(`media_asset_id IN (${cleanAssetIds.map(() => '?').join(',')})`);
    params.push(...cleanAssetIds);
  }

  const rows = db.prepare(`
    SELECT id, receipt_id, photo_session_id, media_asset_id, product_name, category, unit,
           unit_price, quantity, total_amount, payment_method, customer_name, notes,
           sold_date, sold_time, created_at
    FROM sales_transactions
    WHERE tenant_id = ? AND (${clauses.join(' OR ')})
    ORDER BY created_at DESC, id DESC
  `).all(...params);

  const sessionGroups = new Map();
  const assetGroups = new Map();
  for (const r of rows) {
    if (r.photo_session_id) {
      if (!sessionGroups.has(r.photo_session_id)) sessionGroups.set(r.photo_session_id, []);
      sessionGroups.get(r.photo_session_id).push(r);
    }
    if (r.media_asset_id) {
      if (!assetGroups.has(r.media_asset_id)) assetGroups.set(r.media_asset_id, []);
      assetGroups.get(r.media_asset_id).push(r);
    }
  }

  for (const [sid, list] of sessionGroups.entries()) {
    const summary = buildPaymentSummaryFromRows(list);
    if (summary) bySession.set(sid, summary);
  }
  for (const [aid, list] of assetGroups.entries()) {
    const summary = buildPaymentSummaryFromRows(list);
    if (summary) byAsset.set(aid, summary);
  }

  return { bySession, byAsset };
}
