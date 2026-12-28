import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { decodeImage } from './sheet.js';

/**
 * Baca dimensi JPEG langsung dari header SOF (0ms, tanpa decode piksel ke RAM).
 */
function readJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xFF) { offset++; continue; }
    while (offset < buf.length && buf[offset] === 0xFF) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset++];
    if (marker === 0xD9 || marker === 0xDA) break; // EOI / SOS
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) break;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof = (marker >= 0xC0 && marker <= 0xC3) ||
      (marker >= 0xC5 && marker <= 0xC7) ||
      (marker >= 0xC9 && marker <= 0xCB) ||
      (marker >= 0xCD && marker <= 0xCF);
    if (isSof && segLen >= 7) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += segLen;
  }
  return null;
}

/**
 * Optimasi dan kompresi file foto (foto dengan frame maupun foto tanpa frame).
 * - Jika file sudah JPEG HD (<= maxDimension & < 1.6MB), lewati kompresi ulang agar tidak terjadi double-JPEG blur!
 * - Jika perlu rescale (DSLR 24MP / PNG besar), gunakan bilinear interpolation halus agar detail wajah tetap tajam.
 *
 * @param {string} absFilePath Path absolut file di disk
 * @param {object} options { quality = 92, maxDimension = 2400 }
 * @returns {object} { path: string, size: number, wasCompressed: boolean }
 */
export function optimizePhotoFile(absFilePath, options = {}) {
  const quality = options.quality || 92;
  const maxDim = options.maxDimension || 2400;
  const maxSkipJpegBytes = options.maxSkipJpegBytes || (2200 * 1024);

  if (!absFilePath || !fs.existsSync(absFilePath)) return null;

  try {
    const stats = fs.statSync(absFilePath);
    const isJpegExt = /\.jpe?g$/i.test(absFilePath);
    // Jika file sudah JPEG bersih dari browser/kamera, dimensi <= maxDim, dan ukuran < 2.2MB,
    // JANGAN di-encode ulang dengan jpeg-js (menghindari kompresi ganda yang membuat wajah buram saat di-zoom!).
    if (isJpegExt && stats.size < maxSkipJpegBytes) {
      const headerBuf = fs.readFileSync(absFilePath);
      const dims = readJpegDimensions(headerBuf);
      if ((dims && dims.width <= maxDim && dims.height <= maxDim) || (!dims && stats.size < 500 * 1024)) {
        return { path: absFilePath, size: stats.size, wasCompressed: false };
      }
    }

    const buf = fs.readFileSync(absFilePath);
    const img = decodeImage(buf);
    if (!img || !img.width || !img.height) {
      return { path: absFilePath, size: stats.size, wasCompressed: false };
    }

    let { width, height, channels, data } = img;

    // Rescale jika resolusi sangat besar (mis. foto kamera DSLR 24MP 6000x4000)
    let targetW = width;
    let targetH = height;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      targetW = Math.max(1, Math.round(width * ratio));
      targetH = Math.max(1, Math.round(height * ratio));
    }

    let rgbaData;
    if (targetW !== width || targetH !== height) {
      // Bilinear interpolation (jauh lebih tajam & halus daripada nearest-neighbor!)
      rgbaData = Buffer.alloc(targetW * targetH * 4);
      const xRatio = width / targetW;
      const yRatio = height / targetH;
      const maxSrcX = width - 1;
      const maxSrcY = height - 1;

      for (let y = 0; y < targetH; y++) {
        const fy = (y + 0.5) * yRatio - 0.5;
        const y0 = fy <= 0 ? 0 : (fy >= maxSrcY ? maxSrcY : Math.floor(fy));
        const y1 = y0 < maxSrcY ? y0 + 1 : maxSrcY;
        const wy = fy <= 0 ? 0 : (fy >= maxSrcY ? 0 : (fy - y0));
        const wy0 = 1 - wy;
        const row0 = y0 * width * channels;
        const row1 = y1 * width * channels;
        const rowDst = y * targetW * 4;

        for (let x = 0; x < targetW; x++) {
          const fx = (x + 0.5) * xRatio - 0.5;
          const x0 = fx <= 0 ? 0 : (fx >= maxSrcX ? maxSrcX : Math.floor(fx));
          const x1 = x0 < maxSrcX ? x0 + 1 : maxSrcX;
          const wx = fx <= 0 ? 0 : (fx >= maxSrcX ? 0 : (fx - x0));
          const wx0 = 1 - wx;

          const w00 = wx0 * wy0;
          const w10 = wx * wy0;
          const w01 = wx0 * wy;
          const w11 = wx * wy;

          const i00 = row0 + x0 * channels;
          const i10 = row0 + x1 * channels;
          const i01 = row1 + x0 * channels;
          const i11 = row1 + x1 * channels;

          let r, g, b;
          if (channels === 4) {
            const a00 = data[i00 + 3] / 255;
            const a10 = data[i10 + 3] / 255;
            const a01 = data[i01 + 3] / 255;
            const a11 = data[i11 + 3] / 255;
            r = (data[i00] * a00 + 255 * (1 - a00)) * w00 +
                (data[i10] * a10 + 255 * (1 - a10)) * w10 +
                (data[i01] * a01 + 255 * (1 - a01)) * w01 +
                (data[i11] * a11 + 255 * (1 - a11)) * w11;
            g = (data[i00 + 1] * a00 + 255 * (1 - a00)) * w00 +
                (data[i10 + 1] * a10 + 255 * (1 - a10)) * w10 +
                (data[i01 + 1] * a01 + 255 * (1 - a01)) * w01 +
                (data[i11 + 1] * a11 + 255 * (1 - a11)) * w11;
            b = (data[i00 + 2] * a00 + 255 * (1 - a00)) * w00 +
                (data[i10 + 2] * a10 + 255 * (1 - a10)) * w10 +
                (data[i01 + 2] * a01 + 255 * (1 - a01)) * w01 +
                (data[i11 + 2] * a11 + 255 * (1 - a11)) * w11;
          } else {
            r = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
            g = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
            b = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
          }

          const dstIdx = rowDst + x * 4;
          rgbaData[dstIdx] = Math.round(r);
          rgbaData[dstIdx + 1] = Math.round(g);
          rgbaData[dstIdx + 2] = Math.round(b);
          rgbaData[dstIdx + 3] = 255;
        }
      }
    } else if (channels === 4) {
      rgbaData = Buffer.alloc(width * height * 4);
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a === 255) {
          rgbaData[i] = data[i];
          rgbaData[i + 1] = data[i + 1];
          rgbaData[i + 2] = data[i + 2];
        } else if (a === 0) {
          rgbaData[i] = 255;
          rgbaData[i + 1] = 255;
          rgbaData[i + 2] = 255;
        } else {
          const invA = 255 - a;
          rgbaData[i] = Math.round((data[i] * a + 255 * invA) / 255);
          rgbaData[i + 1] = Math.round((data[i + 1] * a + 255 * invA) / 255);
          rgbaData[i + 2] = Math.round((data[i + 2] * a + 255 * invA) / 255);
        }
        rgbaData[i + 3] = 255;
      }
    } else if (channels === 3) {
      rgbaData = Buffer.alloc(width * height * 4);
      for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
        rgbaData[j] = data[i];
        rgbaData[j + 1] = data[i + 1];
        rgbaData[j + 2] = data[i + 2];
        rgbaData[j + 3] = 255;
      }
    } else {
      rgbaData = data;
    }

    const encoded = jpeg.encode({
      width: targetW,
      height: targetH,
      data: rgbaData
    }, quality);

    // Bebaskan buffer piksel mentah sesegera mungkin agar GC cepat mengembalikan RAM ke OS
    if (img) img.data = null;
    rgbaData = null;

    let outPath = absFilePath;
    if (/\.png$/i.test(absFilePath)) {
      outPath = absFilePath.replace(/\.png$/i, '.jpg');
      fs.writeFileSync(outPath, encoded.data);
      try {
        fs.unlinkSync(absFilePath);
      } catch (e) {}
    } else {
      fs.writeFileSync(absFilePath, encoded.data);
    }

    const newSize = encoded.data.length;
    return { path: outPath, size: newSize, wasCompressed: true };
  } catch (err) {
    console.warn('optimizePhotoFile warning:', err.message);
    return { path: absFilePath, size: fs.statSync(absFilePath).size, wasCompressed: false };
  }
}

/**
 * Buat thumbnail JPEG ringan (~15-25KB, maxDimension 360px) untuk daftar galeri Admin/Kiosk/Mingle.
 * Memakai bilinear sampling cepat agar teks bingkai tetap halus, dan menulis secara atomik (.tmp -> rename)
 * agar tidak pernah menyajikan file terpotong saat request paralel.
 */
export function generateThumbnailFile(absSourcePath, absThumbPath, options = {}) {
  const quality = options.quality || 74;
  const maxDim = options.maxDimension || 360;

  if (!absSourcePath || !absThumbPath || !fs.existsSync(absSourcePath)) return null;

  try {
    const buf = fs.readFileSync(absSourcePath);
    const img = decodeImage(buf);
    if (!img || !img.width || !img.height) return null;

    const { width, height, channels, data } = img;
    let targetW = width;
    let targetH = height;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      targetW = Math.max(1, Math.round(width * ratio));
      targetH = Math.max(1, Math.round(height * ratio));
    }

    let rgbaData = Buffer.alloc(targetW * targetH * 4);
    const xRatio = width / targetW;
    const yRatio = height / targetH;
    const maxSrcX = width - 1;
    const maxSrcY = height - 1;

    for (let y = 0; y < targetH; y++) {
      const fy = (y + 0.5) * yRatio - 0.5;
      const y0 = fy <= 0 ? 0 : (fy >= maxSrcY ? maxSrcY : Math.floor(fy));
      const y1 = y0 < maxSrcY ? y0 + 1 : maxSrcY;
      const wy = fy <= 0 ? 0 : (fy >= maxSrcY ? 0 : (fy - y0));
      const wy0 = 1 - wy;
      const row0 = y0 * width * channels;
      const row1 = y1 * width * channels;
      const dstRow = y * targetW * 4;

      for (let x = 0; x < targetW; x++) {
        const fx = (x + 0.5) * xRatio - 0.5;
        const x0 = fx <= 0 ? 0 : (fx >= maxSrcX ? maxSrcX : Math.floor(fx));
        const x1 = x0 < maxSrcX ? x0 + 1 : maxSrcX;
        const wx = fx <= 0 ? 0 : (fx >= maxSrcX ? 0 : (fx - x0));
        const wx0 = 1 - wx;

        const w00 = wx0 * wy0;
        const w10 = wx * wy0;
        const w01 = wx0 * wy;
        const w11 = wx * wy;

        const i00 = row0 + x0 * channels;
        const i10 = row0 + x1 * channels;
        const i01 = row1 + x0 * channels;
        const i11 = row1 + x1 * channels;

        let r, g, b;
        if (channels === 4) {
          const a00 = data[i00 + 3] / 255;
          const a10 = data[i10 + 3] / 255;
          const a01 = data[i01 + 3] / 255;
          const a11 = data[i11 + 3] / 255;
          r = (data[i00] * a00 + 255 * (1 - a00)) * w00 +
              (data[i10] * a10 + 255 * (1 - a10)) * w10 +
              (data[i01] * a01 + 255 * (1 - a01)) * w01 +
              (data[i11] * a11 + 255 * (1 - a11)) * w11;
          g = (data[i00 + 1] * a00 + 255 * (1 - a00)) * w00 +
              (data[i10 + 1] * a10 + 255 * (1 - a10)) * w10 +
              (data[i01 + 1] * a01 + 255 * (1 - a01)) * w01 +
              (data[i11 + 1] * a11 + 255 * (1 - a11)) * w11;
          b = (data[i00 + 2] * a00 + 255 * (1 - a00)) * w00 +
              (data[i10 + 2] * a10 + 255 * (1 - a10)) * w10 +
              (data[i01 + 2] * a01 + 255 * (1 - a01)) * w01 +
              (data[i11 + 2] * a11 + 255 * (1 - a11)) * w11;
        } else {
          r = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
          g = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
          b = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
        }

        const dstIdx = dstRow + x * 4;
        rgbaData[dstIdx] = Math.round(r);
        rgbaData[dstIdx + 1] = Math.round(g);
        rgbaData[dstIdx + 2] = Math.round(b);
        rgbaData[dstIdx + 3] = 255;
      }
    }

    const encoded = jpeg.encode({
      width: targetW,
      height: targetH,
      data: rgbaData
    }, quality);

    if (img) img.data = null;
    rgbaData = null;

    const dir = path.dirname(absThumbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${absThumbPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    fs.writeFileSync(tmpPath, encoded.data);
    fs.renameSync(tmpPath, absThumbPath);

    return { path: absThumbPath, size: encoded.data.length, width: targetW, height: targetH };
  } catch (err) {
    console.warn('generateThumbnailFile warning:', err.message);
    return null;
  }
}
