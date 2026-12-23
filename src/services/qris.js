import QRCode from 'qrcode';

/**
 * MAFAZA DYNAMIC QRIS ENGINE (EMVCo MPM / Bank Indonesia QRIS Standard)
 * ---------------------------------------------------------------------------
 * Mengubah payload string QRIS Statis (GoPay Merchant, DANA Bisnis, ShopeePay,
 * BCA, BRI, Mandiri, dll.) menjadi QRIS Dinamis yang otomatis mengunci nominal
 * pembayaran saat di-scan pelanggan (Tag 01 -> 12, Tag 54 -> nominal IDR,
 * Tag 63 -> CRC-16/CCITT-FALSE).
 */

export function crc16CcittFalse(input) {
  const buf = Buffer.from(String(input ?? ''), 'utf8');
  let crc = 0xFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= (buf[i] << 8);
    for (let bit = 0; bit < 8; bit++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xFFFF;
      } else {
        crc = (crc << 1) & 0xFFFF;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function parseEmvTlv(rawPayload) {
  const str = String(rawPayload ?? '').trim();
  if (str.length < 12) return null;
  const fields = [];
  let idx = 0;
  while (idx < str.length) {
    if (idx + 4 > str.length) return null;
    const tag = str.slice(idx, idx + 2);
    const lenStr = str.slice(idx + 2, idx + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) return null;
    const len = parseInt(lenStr, 10);
    const valStart = idx + 4;
    const valEnd = valStart + len;
    if (valEnd > str.length) return null;
    const value = str.slice(valStart, valEnd);
    fields.push({ tag, value });
    idx = valEnd;
  }
  return fields;
}

export function serializeEmvTlv(fields) {
  return fields
    .map(({ tag, value }) => {
      const valStr = String(value ?? '');
      const lenStr = String(valStr.length).padStart(2, '0');
      return `${tag}${lenStr}${valStr}`;
    })
    .join('');
}

export function inspectQrisPayload(rawPayload) {
  const normalized = String(rawPayload ?? '').trim();
  if (!normalized) {
    return { valid: false, error: 'Payload QRIS kosong.' };
  }
  if (normalized.length > 700) {
    return { valid: false, error: 'Payload QRIS terlalu panjang.' };
  }
  const fields = parseEmvTlv(normalized);
  if (!fields || fields.length < 4) {
    return { valid: false, error: 'Format QR bukan kode EMVCo QRIS yang valid.' };
  }

  const byTag = new Map();
  for (const f of fields) {
    if (!byTag.has(f.tag)) byTag.set(f.tag, f.value);
  }

  if (byTag.get('00') !== '01') {
    return { valid: false, error: 'Header EMVCo QRIS tidak valid (Tag 00 bukan 01).' };
  }

  const last = fields[fields.length - 1];
  if (!last || last.tag !== '63' || last.value.length !== 4) {
    return { valid: false, error: 'Checksum CRC (Tag 63) tidak ditemukan pada QRIS.' };
  }

  const withoutCrcValue = normalized.slice(0, normalized.length - 4);
  const expectedCrc = crc16CcittFalse(withoutCrcValue);
  if (last.value.toUpperCase() !== expectedCrc) {
    return { valid: false, error: `Checksum CRC QRIS tidak cocok (terbaca ${last.value}, seharusnya ${expectedCrc}).` };
  }

  return {
    valid: true,
    normalized,
    merchantName: byTag.get('59') || '',
    merchantCity: byTag.get('60') || '',
    countryCode: byTag.get('58') || '',
    currencyCode: byTag.get('53') || '',
    isDynamic: byTag.get('01') === '12',
    amount: byTag.get('54') ? Number(byTag.get('54')) : null,
    fields
  };
}

export function buildDynamicQrisPayload(staticPayload, amount) {
  const info = inspectQrisPayload(staticPayload);
  if (!info.valid) {
    throw new Error(info.error || 'Payload QRIS tidak valid.');
  }
  const cleanAmount = Math.round(Number(amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0 || cleanAmount > 999999999) {
    throw new Error('Nominal pembayaran QRIS harus lebih dari Rp 0.');
  }
  const amountStr = String(cleanAmount);

  const outFields = [];
  let hasPointOfInitiation = false;
  let insertedAmount = false;

  for (const field of info.fields) {
    if (field.tag === '63') continue; // CRC selalu dihitung ulang di akhir
    if (field.tag === '54') continue; // Ganti nominal lama jika ada

    if (field.tag === '01') {
      hasPointOfInitiation = true;
      outFields.push({ tag: '01', value: '12' }); // 12 = Dynamic QRIS
      continue;
    }

    // Jika belum ada tag 53 tapi sudah masuk tag 58 (ID), sisipkan tag 54 sebelum 58
    if (field.tag === '58' && !insertedAmount) {
      outFields.push({ tag: '54', value: amountStr });
      insertedAmount = true;
    }

    outFields.push({ tag: field.tag, value: field.value });

    // Posisi kanonik EMVCo: Tag 54 (Transaction Amount) tepat setelah Tag 53 (Currency 360)
    if (field.tag === '53' && !insertedAmount) {
      outFields.push({ tag: '54', value: amountStr });
      insertedAmount = true;
    }
  }

  if (!hasPointOfInitiation) {
    // Sisipkan 01=12 tepat setelah 00=01
    outFields.splice(1, 0, { tag: '01', value: '12' });
  }
  if (!insertedAmount) {
    outFields.push({ tag: '54', value: amountStr });
  }

  const payloadWithoutCrc = serializeEmvTlv(outFields) + '6304';
  const crc = crc16CcittFalse(payloadWithoutCrc);
  const dynamicPayload = payloadWithoutCrc + crc;

  return {
    payload: dynamicPayload,
    crc,
    amount: cleanAmount,
    merchantName: info.merchantName,
    merchantCity: info.merchantCity
  };
}

export async function generateDynamicQrisDataUrl(staticPayload, amount, options = {}) {
  const built = buildDynamicQrisPayload(staticPayload, amount);
  const width = Math.max(240, Math.min(900, parseInt(options.width, 10) || 520));
  const qrDataUrl = await QRCode.toDataURL(built.payload, {
    errorCorrectionLevel: 'M',
    margin: 3,
    width,
    color: {
      dark: '#000000',
      light: '#FFFFFF'
    }
  });
  return {
    ...built,
    qrDataUrl
  };
}
