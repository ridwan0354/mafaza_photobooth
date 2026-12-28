/**
 * MAFAZA PHOTOBOOTH — PRINT-CALIBRATED PHOTO FILTER ENGINE
 * Shared across Kiosk (/kiosk), Mingle (/mingle), and Admin previews.
 * Features:
 *  - 7 print-safe presets calibrated to avoid shadow crush & blown skin highlights on Epson glossy/matte paper
 *  - Authentic soft-glow diffusion bloom for Glowing & Korean Soft presets
 *  - Intensity scaling (30% - 100%)
 *  - Runtime Canvas ctx.filter probe with automatic pure-pixel fallback for older WebKit / iPadOS
 *  - Per-photo offscreen cache for 60fps drag & pinch-to-zoom on Android tablets
 */
(function initMafazaPhotoFilters(global) {
  'use strict';

  const FILTER_PRESETS = {
    normal: {
      key: 'normal',
      label: 'Normal',
      shortLabel: '🌿 Normal',
      dotColor: '#94a3b8',
      css: 'none',
      brightness: 1.0,
      contrast: 1.0,
      saturate: 1.0,
      sepia: 0.0,
      grayscale: 0.0,
      warmth: 0,
      tint: null,
      shadowLiftRgb: null,
      glowAlpha: 0
    },
    glowing: {
      key: 'glowing',
      label: 'Glowing',
      shortLabel: '✨ Glowing',
      dotColor: '#fbbf24',
      css: 'brightness(105%) contrast(102%) saturate(106%)',
      brightness: 1.05,
      contrast: 1.02,
      saturate: 1.06,
      sepia: 0.04,
      grayscale: 0.0,
      warmth: 6,
      tint: 'rgba(255, 226, 198, 0.06)',
      shadowLiftRgb: [12, 10, 10],
      glowAlpha: 0.18
    },
    korean: {
      key: 'korean',
      label: 'Korean Soft',
      shortLabel: '🌸 Soft',
      dotColor: '#f472b6',
      css: 'brightness(108%) contrast(95%) saturate(103%)',
      brightness: 1.08,
      contrast: 0.95,
      saturate: 1.03,
      sepia: 0.0,
      grayscale: 0.0,
      warmth: -3,
      tint: 'rgba(255, 232, 242, 0.07)',
      shadowLiftRgb: [16, 14, 18],
      glowAlpha: 0.15
    },
    warm_retro: {
      key: 'warm_retro',
      label: 'Warm Retro',
      shortLabel: '🧡 Retro',
      dotColor: '#ea580c',
      css: 'sepia(22%) contrast(106%) brightness(102%) saturate(110%)',
      brightness: 1.02,
      contrast: 1.06,
      saturate: 1.10,
      sepia: 0.22,
      grayscale: 0.0,
      warmth: 14,
      tint: 'rgba(255, 198, 130, 0.06)',
      shadowLiftRgb: [22, 16, 12],
      glowAlpha: 0.05
    },
    vivid: {
      key: 'vivid',
      label: 'Vivid Pop',
      shortLabel: '🎨 Vivid',
      dotColor: '#06b6d4',
      css: 'contrast(111%) saturate(126%) brightness(102%)',
      brightness: 1.02,
      contrast: 1.11,
      saturate: 1.26,
      sepia: 0.0,
      grayscale: 0.0,
      warmth: 0,
      tint: null,
      shadowLiftRgb: [8, 8, 10],
      glowAlpha: 0
    },
    bw: {
      key: 'bw',
      label: 'B&W Estetik',
      shortLabel: '🖤 B&W',
      dotColor: '#1e293b',
      css: 'grayscale(100%) contrast(114%) brightness(105%)',
      brightness: 1.05,
      contrast: 1.14,
      saturate: 0.0,
      sepia: 0.0,
      grayscale: 1.0,
      warmth: 0,
      tint: null,
      shadowLiftRgb: [18, 18, 20],
      glowAlpha: 0
    },
    cinematic: {
      key: 'cinematic',
      label: 'Cinematic',
      shortLabel: '🎬 Cinematic',
      dotColor: '#854d0e',
      css: 'contrast(112%) saturate(92%) brightness(100%) sepia(10%)',
      brightness: 1.00,
      contrast: 1.12,
      saturate: 0.92,
      sepia: 0.10,
      grayscale: 0.0,
      warmth: 4,
      tint: 'rgba(22, 58, 72, 0.07)',
      shadowLiftRgb: [16, 20, 24],
      glowAlpha: 0
    }
  };

  const PRESET_ORDER = ['normal', 'glowing', 'korean', 'warm_retro', 'vivid', 'bw', 'cinematic'];

  function normalizeFilterKey(key) {
    const k = String(key || 'normal').trim().toLowerCase();
    return FILTER_PRESETS[k] ? k : 'normal';
  }

  function normalizeIntensity(intensity) {
    const num = Number(intensity);
    if (!Number.isFinite(num)) return 1.0;
    return Math.max(0.2, Math.min(1.0, num));
  }

  function getPreset(key) {
    return FILTER_PRESETS[normalizeFilterKey(key)];
  }

  function getPresets() {
    return PRESET_ORDER.map(k => FILTER_PRESETS[k]);
  }

  function clampNum(val, min, max, fallback = 0) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function normalizeAdjustments(adj) {
    if (!adj || typeof adj !== 'object') {
      return { brightness: 0, highlights: 0, contrast: 0, saturation: 0, warmth: 0 };
    }
    return {
      brightness: clampNum(adj.brightness, -60, 60, 0),
      highlights: clampNum(adj.highlights, -60, 40, 0),
      contrast: clampNum(adj.contrast, -50, 50, 0),
      saturation: clampNum(adj.saturation, -100, 60, 0),
      warmth: clampNum(adj.warmth, -40, 40, 0)
    };
  }

  function hasActiveAdjustments(adj) {
    const a = normalizeAdjustments(adj);
    return a.brightness !== 0 || a.highlights !== 0 || a.contrast !== 0 || a.saturation !== 0 || a.warmth !== 0;
  }

  function formatAdjustCacheKey(adj) {
    if (!hasActiveAdjustments(adj)) return 'adj0';
    const a = normalizeAdjustments(adj);
    return `b${a.brightness}_h${a.highlights}_c${a.contrast}_s${a.saturation}_w${a.warmth}`;
  }

  function normalizeSpotPoints(spots) {
    if (!Array.isArray(spots) || spots.length === 0) return [];
    return spots
      .filter(s => s && typeof s === 'object')
      .slice(0, 12)
      .map(s => ({
        x: Math.max(0, Math.min(1, Number.isFinite(Number(s.x)) ? Number(s.x) : 0.5)),
        y: Math.max(0, Math.min(1, Number.isFinite(Number(s.y)) ? Number(s.y) : 0.5)),
        radius: Math.max(0.04, Math.min(0.45, Number.isFinite(Number(s.radius)) ? Number(s.radius) : 0.13)),
        brightness: clampNum(s.brightness, -60, 60, 0),
        warmth: clampNum(s.warmth, -30, 35, 0),
        saturation: clampNum(s.saturation, -60, 50, 0),
        smartMask: s.smartMask !== false
      }));
  }

  function hasActiveSpotPoints(spots) {
    const list = normalizeSpotPoints(spots);
    return list.some(s => s.brightness !== 0 || s.warmth !== 0 || s.saturation !== 0);
  }

  function formatSpotPointsCacheKey(spots) {
    const list = normalizeSpotPoints(spots);
    if (!list.length) return 'sp0';
    return list.map(s =>
      `${Math.round(s.x * 1000)},${Math.round(s.y * 1000)},${Math.round(s.radius * 1000)},${s.brightness},${s.warmth},${s.saturation},${s.smartMask ? 1 : 0}`
    ).join('|');
  }

  // Snapseed U-Point style selective adjustment: hanya mengubah area lingkaran halus di sekitar titik yang diklik
  // (mis. wajah yang kena flash), dengan perlindungan pintar terhadap rambut/hijab/mata/latar gelap.
  function applySpotPoints(imageData, width, height, rawSpots) {
    const spots = normalizeSpotPoints(rawSpots);
    if (!spots.length || !imageData || !imageData.data || width <= 0 || height <= 0) return;

    const data = imageData.data;
    const minSide = Math.min(width, height);

    for (let si = 0; si < spots.length; si++) {
      const s = spots[si];
      if (s.brightness === 0 && s.warmth === 0 && s.saturation === 0) continue;

      const cx = s.x * width;
      const cy = s.y * height;
      const radPx = Math.max(6, s.radius * minSide);
      const radSq = radPx * radPx;

      // Sampel rata-rata kecerahan pusat titik (5x5 px) sebagai acuan smartMask (U-Point luminance reference)
      let refLumSum = 0;
      let refCount = 0;
      const cxi = Math.max(0, Math.min(width - 1, Math.round(cx)));
      const cyi = Math.max(0, Math.min(height - 1, Math.round(cy)));
      for (let oy = -2; oy <= 2; oy++) {
        const sy = Math.max(0, Math.min(height - 1, cyi + oy));
        for (let ox = -2; ox <= 2; ox++) {
          const sx = Math.max(0, Math.min(width - 1, cxi + ox));
          const idx = (sy * width + sx) * 4;
          refLumSum += 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
          refCount++;
        }
      }
      const refLum = refCount > 0 ? (refLumSum / refCount) : 180;

      // Precompute LUT eksposur titik
      const bNorm = s.brightness / 100;
      let spotExpLut = null;
      if (s.brightness !== 0) {
        spotExpLut = new Float32Array(256);
        if (bNorm < 0) {
          const gamma = Math.pow(2, -bNorm * 1.45);
          const ceiling = 255 * (1 + bNorm * 0.42);
          for (let v = 0; v < 256; v++) {
            spotExpLut[v] = Math.pow(v / 255, gamma) * ceiling;
          }
        } else {
          const gamma = Math.pow(2, -bNorm * 1.65);
          const lift = bNorm * 16;
          for (let v = 0; v < 256; v++) {
            const x = v / 255;
            spotExpLut[v] = Math.min(255, Math.pow(x, gamma) * 255 + lift * (1 - x));
          }
        }
      }

      const satMul = Math.max(0, 1 + s.saturation / 100);
      const hasSat = Math.abs(satMul - 1) > 0.005;
      const warmth = s.warmth;
      const smartMask = s.smartMask;
      const isDarkening = s.brightness < 0;
      const sigma = isDarkening ? 0.36 : 0.40;
      const twoSigmaSq = 2 * sigma * sigma;

      const xMin = Math.max(0, Math.floor(cx - radPx));
      const xMax = Math.min(width - 1, Math.ceil(cx + radPx));
      const yMin = Math.max(0, Math.floor(cy - radPx));
      const yMax = Math.min(height - 1, Math.ceil(cy + radPx));

      for (let py = yMin; py <= yMax; py++) {
        const dy = py - cy;
        const dySq = dy * dy;
        const rowOffset = py * width * 4;
        for (let px = xMin; px <= xMax; px++) {
          const dx = px - cx;
          const distSq = dx * dx + dySq;
          if (distSq >= radSq) continue;

          const d = Math.sqrt(distSq) / radPx;
          // Cosine feather halus (1.0 di tengah -> 0.0 mulus di tepi, tanpa garis batas lingkaran)
          const spatialW = 0.5 * (1 + Math.cos(Math.PI * d));
          if (spatialW <= 0.001) continue;

          const idx = rowOffset + px * 4;
          const origR = data[idx];
          const origG = data[idx + 1];
          const origB = data[idx + 2];

          let w = spatialW;
          if (smartMask) {
            const lum = 0.2126 * origR + 0.7152 * origG + 0.0722 * origB;
            const diff = (lum - refLum) / 255;
            let lumaW = Math.exp(-(diff * diff) / twoSigmaSq);
            // Saat menggelapkan wajah flash, lindungi pupil mata, alis, rambut & latar gelap (< 75) agar tetap tajam
            if (isDarkening && lum < 75) {
              lumaW *= Math.max(0, (lum - 25) / 50);
            }
            w *= lumaW;
            if (w <= 0.002) continue;
          }

          let gr = origR;
          let gg = origG;
          let gb = origB;

          if (spotExpLut) {
            gr = spotExpLut[origR];
            gg = spotExpLut[origG];
            gb = spotExpLut[origB];
          }

          if (hasSat) {
            const gLum = 0.2126 * gr + 0.7152 * gg + 0.0722 * gb;
            gr = gLum + (gr - gLum) * satMul;
            gg = gLum + (gg - gLum) * satMul;
            gb = gLum + (gb - gLum) * satMul;
          }

          if (warmth !== 0) {
            gr += warmth * 0.95;
            gg += warmth * 0.18;
            gb -= warmth * 0.85;
          }

          const outR = origR + (gr - origR) * w;
          const outG = origG + (gg - origG) * w;
          const outB = origB + (gb - origB) * w;

          data[idx] = outR < 0 ? 0 : (outR > 255 ? 255 : (outR + 0.5) | 0);
          data[idx + 1] = outG < 0 ? 0 : (outG > 255 ? 255 : (outG + 0.5) | 0);
          data[idx + 2] = outB < 0 ? 0 : (outB > 255 ? 255 : (outB + 0.5) | 0);
        }
      }
    }
  }

  function getLabel(key, short = false) {
    const p = getPreset(key);
    return short ? p.shortLabel : (p.key === 'normal' ? p.shortLabel : `${p.shortLabel.split(' ')[0]} ${p.label}`);
  }

  function getScaledCssFilter(key, intensity = 1.0, extraCssFilter = '') {
    const preset = getPreset(key);
    const t = normalizeIntensity(intensity);
    const parts = [];
    if (preset.key !== 'normal') {
      const br = 1 + (preset.brightness - 1) * t;
      const ct = 1 + (preset.contrast - 1) * t;
      const sat = 1 + (preset.saturate - 1) * t;
      const sep = preset.sepia * t;
      const gray = preset.grayscale * t;
      if (Math.abs(br - 1) > 0.005) parts.push(`brightness(${Math.round(br * 100)}%)`);
      if (Math.abs(ct - 1) > 0.005) parts.push(`contrast(${Math.round(ct * 100)}%)`);
      if (Math.abs(sat - 1) > 0.005) parts.push(`saturate(${Math.round(sat * 100)}%)`);
      if (sep > 0.005) parts.push(`sepia(${Math.round(sep * 100)}%)`);
      if (gray > 0.005) parts.push(`grayscale(${Math.round(gray * 100)}%)`);
    }
    const extra = String(extraCssFilter || '').trim();
    if (extra && extra !== 'none') parts.push(extra);
    return parts.length > 0 ? parts.join(' ') : 'none';
  }

  let _ctxFilterSupport = null;
  function supportsCanvasFilter() {
    if (_ctxFilterSupport !== null) return _ctxFilterSupport;
    if (typeof document === 'undefined') {
      _ctxFilterSupport = false;
      return false;
    }
    try {
      const c = document.createElement('canvas');
      c.width = 4;
      c.height = 4;
      const ctx = c.getContext('2d');
      if (!ctx || typeof ctx.filter !== 'string') {
        _ctxFilterSupport = false;
        return false;
      }
      ctx.filter = 'brightness(50%)';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 4, 4);
      const px = ctx.getImageData(1, 1, 1, 1).data;
      _ctxFilterSupport = px && px[0] > 40 && px[0] < 190;
    } catch (e) {
      _ctxFilterSupport = false;
    }
    return _ctxFilterSupport;
  }

  function applyPixelGrading(imageData, preset, t, extraAdjust = null, manualAdjust = null) {
    const data = imageData.data;
    const m = normalizeAdjustments(manualAdjust);
    const hasManual = hasActiveAdjustments(m);

    const brBase = (1 + (preset.brightness - 1) * t) * (extraAdjust ? extraAdjust.brightness : 1);
    const ct = (1 + (preset.contrast - 1) * t) * (extraAdjust ? extraAdjust.contrast : 1) * (1 + m.contrast / 100);
    const sat = Math.max(0, (1 + (preset.saturate - 1) * t) * (extraAdjust ? extraAdjust.saturation : 1) * (1 + m.saturation / 100));
    const sep = preset.sepia * t;
    const gray = preset.grayscale * t;
    const warmth = (preset.warmth || 0) * t + (m.warmth * 1.05);
    const hiVal = m.highlights;

    // 1. Precompute 256-entry photographic Gamma/Midtone LUT for manual brightness.
    // Kurva gamma menjaga warna putih bersih (255 tetap cerah, tidak berubah jadi abu-abu kusam)
    // sambil menurunkan/mengangkat midtone & warna kulit secara alami seperti Lightroom.
    let expLut = null;
    if (m.brightness !== 0) {
      expLut = new Float32Array(256);
      const gamma = Math.pow(2, -m.brightness / 55);
      // Hanya sedikit menurunkan puncak putih di angka sangat gelap agar foto ekstrem tetap seimbang tanpa abu-abu
      const ceiling = m.brightness < -25 ? (255 - ((-m.brightness - 25) * 0.28)) : 255;
      for (let v = 0; v < 256; v++) {
        expLut[v] = Math.pow(v / 255, gamma) * ceiling;
      }
    }

    // 2. Precompute 256-entry monotonic Highlight Recovery curve (Lightroom-style).
    // Menarik turun area keterangan/wajah kena flash (level 160-240) dengan mulus tanpa membalik nada (zero grey-mud).
    let hiRatioLut = null;
    let hiSatBoostLut = null;
    if (hiVal !== 0) {
      hiRatioLut = new Float32Array(256);
      hiSatBoostLut = new Float32Array(256);
      const h = hiVal / 100; // -0.60 .. +0.40
      hiRatioLut[0] = 1;
      hiSatBoostLut[0] = 1;
      let prevTarget = 0;
      for (let v = 1; v < 256; v++) {
        const x = v / 255;
        // Bell-curve berbobot puncak di upper-midtones/highlights (0.70-0.90) sambil tetap menjaga putih bersih di 1.0
        const w = Math.pow(x, 1.8) * (1 - 0.65 * Math.pow(x, 3.0));
        let y = x + h * 0.38 * w;
        // Pastikan kurva 100% monotonik naik agar tidak pernah terjadi inversi/solarization abu-abu
        if (y < prevTarget) y = prevTarget;
        if (y > 1) y = 1;
        prevTarget = y;
        hiRatioLut[v] = (y * 255) / v;
        // Saat redam silau (h < 0), pulihkan sedikit warna kulit agar wajah keterangan tidak pucat/abu-abu
        hiSatBoostLut[v] = h < 0 ? (1 + (-h) * 0.35 * w) : 1;
      }
    }

    for (let i = 0; i < data.length; i += 4) {
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];

      // Photographic exposure/gamma curve
      if (expLut) {
        r = expLut[r];
        g = expLut[g];
        b = expLut[b];
      }

      // Monotonic Highlight recovery / boost (dengan pemulihan saturasi warna kulit)
      if (hiRatioLut) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const lumIdx = lum <= 0 ? 0 : (lum >= 255 ? 255 : (lum + 0.5) | 0);
        const ratio = hiRatioLut[lumIdx];
        if (Math.abs(ratio - 1) > 0.0005) {
          r *= ratio;
          g *= ratio;
          b *= ratio;
          const sBoost = hiSatBoostLut[lumIdx];
          if (sBoost > 1.005) {
            const newLum = lum * ratio;
            r = newLum + (r - newLum) * sBoost;
            g = newLum + (g - newLum) * sBoost;
            b = newLum + (b - newLum) * sBoost;
          }
        }
      }

      // Preset + extra CSS brightness
      if (Math.abs(brBase - 1) > 0.001) {
        r *= brBase;
        g *= brBase;
        b *= brBase;
      }

      // Contrast around mid-grey 128
      if (Math.abs(ct - 1) > 0.001) {
        r = (r - 128) * ct + 128;
        g = (g - 128) * ct + 128;
        b = (b - 128) * ct + 128;
      }

      // Grayscale blend
      if (gray > 0.001) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = r + (lum - r) * gray;
        g = g + (lum - g) * gray;
        b = b + (lum - b) * gray;
      }

      // Sepia blend
      if (sep > 0.001) {
        const sr = 0.393 * r + 0.769 * g + 0.189 * b;
        const sg = 0.349 * r + 0.686 * g + 0.168 * b;
        const sb = 0.272 * r + 0.534 * g + 0.131 * b;
        r = r + (sr - r) * sep;
        g = g + (sg - g) * sep;
        b = b + (sb - b) * sep;
      }

      // Saturation
      if (Math.abs(sat - 1) > 0.001 && gray < 0.999) {
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = lum + (r - lum) * sat;
        g = lum + (g - lum) * sat;
        b = lum + (b - lum) * sat;
      }

      // Subtle print-friendly warmth bias (+ preset warmth + manual warmth)
      if (warmth !== 0) {
        r += warmth * (hasManual ? 0.85 : 0.65);
        b -= warmth * (hasManual ? 0.80 : 0.55);
      }

      data[i] = r < 0 ? 0 : (r > 255 ? 255 : (r + 0.5) | 0);
      data[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : (g + 0.5) | 0);
      data[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : (b + 0.5) | 0);
    }
  }

  function parseExtraCssAdjust(extraCssFilter) {
    const str = String(extraCssFilter || '');
    if (!str || str === 'none') return null;
    const readPct = (name) => {
      const m = str.match(new RegExp(`${name}\\((\\d+(?:\\.\\d+)?)%\\)`, 'i'));
      return m ? Math.max(0.2, Math.min(3.0, Number(m[1]) / 100)) : 1.0;
    };
    return {
      brightness: readPct('brightness'),
      contrast: readPct('contrast'),
      saturation: readPct('saturate')
    };
  }

  // LRU cache keyed by source tag + filter parameters so slot panning runs at 60fps
  // Explicitly releases GPU/RAM canvas backing memory on eviction (critical on 8GB RAM Windows laptops)
  const _filteredCache = new Map();
  const MAX_CACHE_ENTRIES = 10;

  function releaseCanvasMemory(c) {
    if (!c || typeof c !== 'object') return;
    if (typeof c.getContext === 'function') {
      try {
        c.width = 0;
        c.height = 0;
      } catch (e) {}
    }
  }

  function setCacheEntry(key, val) {
    if (_filteredCache.has(key)) {
      const prev = _filteredCache.get(key);
      _filteredCache.delete(key);
      if (prev && prev !== val) releaseCanvasMemory(prev);
    } else if (_filteredCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = _filteredCache.keys().next().value;
      const oldestVal = _filteredCache.get(oldestKey);
      _filteredCache.delete(oldestKey);
      releaseCanvasMemory(oldestVal);
    }
    _filteredCache.set(key, val);
  }

  function clearCache() {
    for (const val of _filteredCache.values()) {
      releaseCanvasMemory(val);
    }
    _filteredCache.clear();
  }

  function renderStyledCanvas(img, filterKey, options = {}) {
    if (!img) return null;
    const srcW = img.naturalWidth || img.videoWidth || img.width || 0;
    const srcH = img.naturalHeight || img.videoHeight || img.height || 0;
    if (srcW <= 0 || srcH <= 0) return img;

    const key = normalizeFilterKey(filterKey);
    const t = normalizeIntensity(options.intensity !== undefined ? options.intensity : 1.0);
    const extraCss = String(options.extraCssFilter || '').trim();
    const manualAdj = normalizeAdjustments(options.adjust);
    const hasManualAdj = hasActiveAdjustments(manualAdj);
    const spotPoints = normalizeSpotPoints(options.spotPoints);
    const hasSpots = hasActiveSpotPoints(spotPoints);
    const maxDim = Number(options.maxDim) || 0;

    if (key === 'normal' && (!extraCss || extraCss === 'none') && !hasManualAdj && !hasSpots && maxDim === 0) {
      return img;
    }

    let outW = srcW;
    let outH = srcH;
    if (maxDim > 0 && (srcW > maxDim || srcH > maxDim)) {
      const sc = Math.min(maxDim / srcW, maxDim / srcH);
      outW = Math.max(1, Math.round(srcW * sc));
      outH = Math.max(1, Math.round(srcH * sc));
    }

    const srcTag = options.cacheKey || (typeof img.src === 'string' ? img.src.slice(0, 120) : '') || `${srcW}x${srcH}`;
    const adjKey = formatAdjustCacheKey(manualAdj);
    const spotKey = formatSpotPointsCacheKey(spotPoints);
    const fullCacheKey = `${srcTag}::${key}::${Math.round(t * 100)}::${extraCss}::${adjKey}::${spotKey}::${outW}x${outH}`;
    if (!options.skipCache && _filteredCache.has(fullCacheKey)) {
      return _filteredCache.get(fullCacheKey);
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return img;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const preset = getPreset(key);
    const useNativeCtxFilter = !hasManualAdj && !hasSpots && supportsCanvasFilter();

    if (useNativeCtxFilter) {
      const cssStr = getScaledCssFilter(key, t, extraCss);
      ctx.save();
      ctx.filter = cssStr !== 'none' ? cssStr : 'none';
      ctx.drawImage(img, 0, 0, outW, outH);
      ctx.restore();
    } else {
      ctx.drawImage(img, 0, 0, outW, outH);
      const extraAdj = parseExtraCssAdjust(extraCss);
      if (key !== 'normal' || extraAdj || hasManualAdj || hasSpots) {
        try {
          const imgData = ctx.getImageData(0, 0, outW, outH);
          if (key !== 'normal' || extraAdj || hasManualAdj) {
            applyPixelGrading(imgData, preset, t, extraAdj, manualAdj);
          }
          if (hasSpots) {
            applySpotPoints(imgData, outW, outH, spotPoints);
          }
          ctx.putImageData(imgData, 0, 0);
        } catch (e) {}
      }
    }

    // 1. Soft diffusion bloom (downsample-upsample trick works smoothly on every browser/tablet)
    const glowAlpha = (preset.glowAlpha || 0) * t;
    if (glowAlpha > 0.01 && outW >= 16 && outH >= 16) {
      try {
        const bloomScale = Math.min(1, 180 / Math.max(outW, outH));
        const bw = Math.max(8, Math.round(outW * bloomScale));
        const bh = Math.max(8, Math.round(outH * bloomScale));
        const bloomCanvas = document.createElement('canvas');
        bloomCanvas.width = bw;
        bloomCanvas.height = bh;
        const bCtx = bloomCanvas.getContext('2d');
        if (bCtx) {
          bCtx.imageSmoothingEnabled = true;
          bCtx.drawImage(canvas, 0, 0, bw, bh);
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = glowAlpha;
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(bloomCanvas, 0, 0, outW, outH);
          ctx.restore();
        }
        releaseCanvasMemory(bloomCanvas);
      } catch (e) {}
    }

    // 2. Print-safe shadow lift (prevents solid #000000 ink crush on Epson glossy/matte paper)
    if (Array.isArray(preset.shadowLiftRgb) && t > 0.05) {
      const r = Math.round(preset.shadowLiftRgb[0] * t);
      const g = Math.round(preset.shadowLiftRgb[1] * t);
      const b = Math.round(preset.shadowLiftRgb[2] * t);
      ctx.save();
      ctx.globalCompositeOperation = 'lighten';
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(0, 0, outW, outH);
      ctx.restore();
    }

    // 3. Subtle film/highlight tone wash
    if (preset.tint && t > 0.05) {
      ctx.save();
      ctx.globalAlpha = t;
      ctx.fillStyle = preset.tint;
      ctx.fillRect(0, 0, outW, outH);
      ctx.restore();
    }

    if (!options.skipCache) {
      setCacheEntry(fullCacheKey, canvas);
    }
    return canvas;
  }

  function drawFilteredImage(ctx, img, dx, dy, dw, dh, filterKey, options = {}) {
    if (!ctx || !img) return;
    const styled = renderStyledCanvas(img, filterKey, options);
    if (!styled) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(styled, dx, dy, dw, dh);
    if (options && options.skipCache && styled !== img) {
      releaseCanvasMemory(styled);
    }
  }

  // Generate lightweight square preview dataURLs for filter pill mini-thumbnails
  async function updateFilterPillThumbnails(containerSelector, sampleSrc, extraCssFilter = '') {
    if (!sampleSrc || typeof document === 'undefined') return;
    const container = typeof containerSelector === 'string'
      ? document.querySelector(containerSelector)
      : containerSelector;
    if (!container) return;

    const buttons = container.querySelectorAll('[data-filter]');
    if (!buttons || buttons.length === 0) return;

    const img = new Image();
    img.src = sampleSrc;
    await new Promise((res) => { img.onload = res; img.onerror = res; });
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;

    // Crop square center once at 64x64 for near-instant rendering of all 7 pills
    const size = 64;
    const baseThumb = document.createElement('canvas');
    baseThumb.width = size;
    baseThumb.height = size;
    const bCtx = baseThumb.getContext('2d');
    const crop = Math.min(iw, ih);
    const sx = Math.floor((iw - crop) / 2);
    const sy = Math.floor((ih - crop) / 2);
    bCtx.drawImage(img, sx, sy, crop, crop, 0, 0, size, size);

    buttons.forEach((btn) => {
      const fKey = normalizeFilterKey(btn.getAttribute('data-filter'));
      const rendered = renderStyledCanvas(baseThumb, fKey, {
        intensity: 1.0,
        extraCssFilter,
        skipCache: true
      });
      if (!rendered) return;
      const thumbUrl = rendered.toDataURL('image/jpeg', 0.82);

      let thumbEl = btn.querySelector('img.filter-pill-thumb');
      if (!thumbEl) {
        const dotEl = btn.querySelector('.filter-pill-dot');
        thumbEl = document.createElement('img');
        thumbEl.className = 'filter-pill-thumb';
        thumbEl.alt = fKey;
        if (dotEl && dotEl.parentNode) {
          dotEl.replaceWith(thumbEl);
        } else {
          btn.insertBefore(thumbEl, btn.firstChild);
        }
      }
      thumbEl.src = thumbUrl;
    });
  }

  async function renderFilteredDataUrl(dataUrl, filterKey, options = {}) {
    if (!dataUrl) return null;
    const key = normalizeFilterKey(filterKey);
    const t = normalizeIntensity(options.intensity !== undefined ? options.intensity : 1.0);
    const extraCss = String(options.extraCssFilter || '').trim();
    if (key === 'normal' && (!extraCss || extraCss === 'none')) {
      return dataUrl;
    }
    const img = new Image();
    img.src = dataUrl;
    await new Promise((res) => { img.onload = res; img.onerror = res; });
    const styled = renderStyledCanvas(img, key, {
      intensity: t,
      extraCssFilter: extraCss,
      maxDim: options.maxDim || 0,
      skipCache: true
    });
    if (!styled || typeof styled.toDataURL !== 'function') return dataUrl;
    return styled.toDataURL(options.mimeType || 'image/jpeg', options.quality || 0.90);
  }

  async function filterDataUrlToBlob(dataUrl, filterKey, options = {}) {
    const outUrl = await renderFilteredDataUrl(dataUrl, filterKey, options);
    const res = await fetch(outUrl || dataUrl);
    return await res.blob();
  }

  const api = {
    FILTER_PRESETS,
    PRESET_ORDER,
    normalizeFilterKey,
    normalizeIntensity,
    getPreset,
    getPresets,
    normalizeAdjustments,
    hasActiveAdjustments,
    normalizeSpotPoints,
    hasActiveSpotPoints,
    applySpotPoints,
    getLabel,
    getScaledCssFilter,
    supportsCanvasFilter,
    renderStyledCanvas,
    drawFilteredImage,
    updateFilterPillThumbnails,
    renderFilteredDataUrl,
    filterDataUrlToBlob,
    releaseCanvasMemory,
    clearCache
  };

  global.MafazaPhotoFilters = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
