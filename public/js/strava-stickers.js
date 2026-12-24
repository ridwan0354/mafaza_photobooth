/**
 * MAFAZA STRAVA STICKER & ROUTE MAP ENGINE
 * ---------------------------------------------------------------------------
 * Menggambar stiker Strava PNG (Distance, Pace, Time, Maps Rute PNG, wordmark)
 * secara bawaan GABUNG vertikal ikonik ala Strava yang bisa digeser & diperbesar/
 * diperkecil langsung di atas foto (termasuk handle tarik sudut + slider), serta
 * tetap mendukung mode PISAH elemen per item dan export PNG transparan di browser.
 */
(function (global) {
  'use strict';

  const THEMES = {
    white: {
      id: 'white',
      label: 'Putih Bersih',
      valueColor: '#FFFFFF',
      labelColor: 'rgba(255, 255, 255, 0.92)',
      brandColor: '#FFFFFF',
      accentColor: '#FC4C02',
      shadowColor: 'rgba(0, 0, 0, 0.72)',
      pillBg: 'rgba(0, 0, 0, 0.36)',
      mapTint: null
    },
    dark: {
      id: 'dark',
      label: 'Hitam Tegas',
      valueColor: '#171412',
      labelColor: 'rgba(23, 20, 18, 0.80)',
      brandColor: '#171412',
      accentColor: '#FC4C02',
      shadowColor: 'rgba(255, 255, 255, 0.85)',
      pillBg: 'rgba(255, 255, 255, 0.65)',
      mapTint: null
    },
    strava: {
      id: 'strava',
      label: 'Oranye Strava',
      valueColor: '#FC4C02',
      labelColor: '#FFFFFF',
      brandColor: '#FC4C02',
      accentColor: '#FC4C02',
      shadowColor: 'rgba(0, 0, 0, 0.80)',
      pillBg: 'rgba(18, 14, 12, 0.45)',
      mapTint: null
    },
    neon: {
      id: 'neon',
      label: 'Kuning Neon',
      valueColor: '#FFE84D',
      labelColor: 'rgba(255, 255, 255, 0.94)',
      brandColor: '#FFE84D',
      accentColor: '#FFE84D',
      shadowColor: 'rgba(0, 0, 0, 0.82)',
      pillBg: 'rgba(0, 0, 0, 0.40)',
      mapTint: null
    }
  };

  // Urutan bawaan persis seperti referensi Strava: Distance -> Pace -> Time -> Maps -> BIB -> Nama
  const ELEMENT_META = [
    { key: 'distance', label: 'Distance', title: 'Distance', icon: '📏' },
    { key: 'pace', label: 'Pace', title: 'Pace', icon: '⚡' },
    { key: 'duration', label: 'Time', title: 'Time', icon: '⏱️' },
    { key: 'map', label: 'Maps Rute', title: 'Route', icon: '🗺️' },
    { key: 'bib', label: 'No. BIB', title: 'BIB', icon: '🔢' },
    { key: 'runner', label: 'Nama', title: 'Runner', icon: '🏃' }
  ];

  const LANG_LABELS = {
    en: { distance: 'Distance', pace: 'Pace', duration: 'Time' },
    id: { distance: 'Jarak', pace: 'Kecepatan', duration: 'Waktu' }
  };

  const mapImageCache = new Map();

  function formatDistance(val) {
    const raw = String(val || '').trim();
    if (!raw) return '';
    if (/km$/i.test(raw)) return raw;
    return `${raw} km`;
  }

  function formatPace(val) {
    const raw = String(val || '').trim();
    if (!raw) return '';
    if (/\/km/i.test(raw)) return raw;
    return `${raw} /km`;
  }

  function formatBib(val) {
    const clean = String(val || '')
      .trim()
      .replace(/^bib\s*/i, '')
      .replace(/^#+\s*/, '')
      .trim();
    if (!clean) return '';
    return `BIB ${clean.toUpperCase()}`;
  }

  /**
   * Format waktu ala Strava:
   *  - "31:44" / "00:31:44" -> "31m 44s"
   *  - "1:05:20"            -> "1h 5m 20s"
   *  - "01:05:00"           -> "1h 5m"
   *  - "31m 44s" (sudah jadi) -> tetap utuh
   */
  function formatDuration(val) {
    const raw = String(val || '').trim();
    if (!raw) return '';
    if (/[hms]/i.test(raw)) return raw;
    const parts = raw.split(':').map(p => parseInt(p, 10));
    if (parts.some(n => !Number.isFinite(n) || n < 0)) return raw;
    if (parts.length === 3) {
      const [h, m, s] = parts;
      if (h > 0) {
        return s > 0 ? `${h}h ${m}m ${String(s).padStart(2, '0')}s` : `${h}h ${m}m`;
      }
      return `${m}m ${String(s).padStart(2, '0')}s`;
    }
    if (parts.length === 2) {
      const [m, s] = parts;
      if (m >= 60) {
        const h = Math.floor(m / 60);
        const rm = m % 60;
        return s > 0 ? `${h}h ${rm}m ${String(s).padStart(2, '0')}s` : `${h}h ${rm}m`;
      }
      return `${m}m ${String(s).padStart(2, '0')}s`;
    }
    if (parts.length === 1 && parts[0] > 0) {
      return `${parts[0]}m`;
    }
    return raw;
  }

  function computePace(distanceKmRaw, durationRaw) {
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

  function getGroupPreset(layout = 'strava_vertical') {
    if (layout === 'left_stack') return { x: 0.24, y: 0.56, scale: 0.72 };
    if (layout === 'right_stack') return { x: 0.76, y: 0.56, scale: 0.72 };
    if (layout === 'top_bar') return { x: 0.50, y: 0.28, scale: 0.66 };
    if (layout === 'bottom_bar') return { x: 0.50, y: 0.72, scale: 0.68 };
    // Default: strava_vertical (tengah estetik persis referensi)
    return { x: 0.50, y: 0.52, scale: 0.88 };
  }

  function getPresetPositions(layout = 'bottom_bar') {
    if (layout === 'top_bar') {
      return {
        distance: { x: 0.22, y: 0.10, scale: 1.0 },
        pace: { x: 0.50, y: 0.10, scale: 1.0 },
        duration: { x: 0.78, y: 0.10, scale: 1.0 },
        map: { x: 0.80, y: 0.82, scale: 1.0 },
        bib: { x: 0.50, y: 0.18, scale: 0.95 },
        runner: { x: 0.50, y: 0.045, scale: 0.88 }
      };
    }
    if (layout === 'left_stack') {
      return {
        distance: { x: 0.22, y: 0.56, scale: 0.95 },
        pace: { x: 0.22, y: 0.68, scale: 0.95 },
        duration: { x: 0.22, y: 0.80, scale: 0.95 },
        map: { x: 0.78, y: 0.72, scale: 1.05 },
        bib: { x: 0.22, y: 0.88, scale: 0.95 },
        runner: { x: 0.22, y: 0.46, scale: 0.85 }
      };
    }
    if (layout === 'split_corners') {
      return {
        distance: { x: 0.22, y: 0.12, scale: 1.05 },
        pace: { x: 0.78, y: 0.12, scale: 1.05 },
        duration: { x: 0.22, y: 0.86, scale: 1.05 },
        map: { x: 0.78, y: 0.82, scale: 1.05 },
        bib: { x: 0.50, y: 0.12, scale: 0.95 },
        runner: { x: 0.50, y: 0.93, scale: 0.88 }
      };
    }
    return {
      distance: { x: 0.20, y: 0.86, scale: 1.0 },
      pace: { x: 0.50, y: 0.86, scale: 1.0 },
      duration: { x: 0.80, y: 0.86, scale: 1.0 },
      map: { x: 0.80, y: 0.67, scale: 1.0 },
      bib: { x: 0.50, y: 0.76, scale: 0.95 },
      runner: { x: 0.50, y: 0.935, scale: 0.86 }
    };
  }

  function createState(stravaData = {}, options = {}) {
    const layout = options.layout || 'strava_vertical';
    const theme = THEMES[options.theme] ? options.theme : 'white';
    const groupMode = options.groupMode !== undefined ? Boolean(options.groupMode) : true;
    const preset = getPresetPositions(layout === 'strava_vertical' ? 'bottom_bar' : layout);
    const grpPreset = getGroupPreset(layout);
    const hasDist = Boolean(String(stravaData.distanceKm || '').trim());
    const hasDur = Boolean(String(stravaData.duration || '').trim());
    const hasPace = Boolean(String(stravaData.pace || '').trim() || (hasDist && hasDur));
    const hasMap = Boolean(String(stravaData.routeMapUrl || '').trim());
    const hasBib = Boolean(formatBib(stravaData.bibNumber));
    const hasRunner = Boolean(String(stravaData.runnerName || '').trim());
    const showBib = options.showBib !== undefined ? Boolean(options.showBib) : true;

    return {
      enabled: stravaData.enabled !== false && (hasDist || hasDur || hasPace || hasMap || hasBib),
      groupMode,
      lang: options.lang === 'id' ? 'id' : 'en',
      showBrandWordmark: options.showBrandWordmark !== false,
      theme,
      layout,
      showPillBackdrop: Boolean(options.showPillBackdrop),
      globalScale: Number(options.globalScale) || 1.0,
      selectedKey: groupMode ? 'group' : null,
      group: {
        x: options.groupX ?? grpPreset.x,
        y: options.groupY ?? grpPreset.y,
        scale: options.groupScale ?? grpPreset.scale
      },
      data: {
        distanceKm: String(stravaData.distanceKm || '').trim(),
        duration: String(stravaData.duration || '').trim(),
        pace: String(stravaData.pace || '').trim() || computePace(stravaData.distanceKm, stravaData.duration),
        routeCategory: String(stravaData.routeCategory || '').trim(),
        routeMapUrl: String(stravaData.routeMapUrl || '').trim(),
        runnerName: String(stravaData.runnerName || '').trim(),
        bibNumber: String(stravaData.bibNumber || '').trim()
      },
      items: {
        distance: { visible: hasDist, ...preset.distance },
        pace: { visible: hasPace, ...preset.pace },
        duration: { visible: hasDur, ...preset.duration },
        map: { visible: hasMap, ...preset.map },
        bib: { visible: Boolean(showBib && hasBib), ...preset.bib },
        runner: { visible: Boolean(options.showRunner && hasRunner), ...preset.runner }
      }
    };
  }

  function applyPreset(state, layout) {
    if (!state) return state;
    state.layout = layout;
    if (state.groupMode) {
      const grp = getGroupPreset(layout);
      state.group = { x: grp.x, y: grp.y, scale: grp.scale };
      state.selectedKey = 'group';
      return state;
    }
    if (!state.items) return state;
    const preset = getPresetPositions(layout);
    for (const key of Object.keys(preset)) {
      if (state.items[key]) {
        state.items[key].x = preset[key].x;
        state.items[key].y = preset[key].y;
        state.items[key].scale = preset[key].scale;
      }
    }
    return state;
  }

  function loadMapImage(url) {
    if (!url) return Promise.resolve(null);
    const cached = mapImageCache.get(url);
    if (cached && cached.complete && cached.naturalWidth > 0) {
      return Promise.resolve(cached);
    }
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        mapImageCache.set(url, img);
        resolve(img);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function getCachedMapImageSync(url) {
    if (!url) return null;
    const img = mapImageCache.get(url);
    if (img && img.complete && img.naturalWidth > 0) return img;
    return null;
  }

  function getItemTextContent(state, key) {
    const d = (state && state.data) || {};
    const labels = LANG_LABELS[(state && state.lang === 'id') ? 'id' : 'en'];
    if (key === 'distance') {
      const val = formatDistance(d.distanceKm);
      return val ? { label: labels.distance, value: val } : null;
    }
    if (key === 'duration') {
      const val = formatDuration(d.duration);
      return val ? { label: labels.duration, value: val } : null;
    }
    if (key === 'pace') {
      const val = formatPace(d.pace || computePace(d.distanceKm, d.duration));
      return val ? { label: labels.pace, value: val } : null;
    }
    if (key === 'bib') {
      const val = formatBib(d.bibNumber);
      return val ? { label: '', value: val } : null;
    }
    if (key === 'runner') {
      const parts = [];
      if (d.runnerName) parts.push(d.runnerName.toUpperCase());
      if (d.routeCategory) parts.push(d.routeCategory);
      if (parts.length === 0) return null;
      return { label: '', value: parts.join('  •  ') };
    }
    return null;
  }

  /**
   * Gambar wordmark STRAVA geometris dengan huruf A berujung chevron khas Strava.
   */
  function drawStravaWordmark(ctx, cx, cy, fontSize, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.round(fontSize)}px "Montserrat", "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;

    // Gambar huruf per huruf agar 'A' menggunakan ikon puncak chevron (tanpa garis tengah) persis logo STRAVA
    const letters = ['S', 'T', 'R', 'A', 'V', 'A'];
    const letterGap = fontSize * 0.08;
    const widths = letters.map((ch) => (ch === 'A' ? fontSize * 0.72 : ctx.measureText(ch).width));
    const totalW = widths.reduce((a, b) => a + b, 0) + letterGap * (letters.length - 1);
    let cursorX = cx - totalW / 2;

    for (let i = 0; i < letters.length; i++) {
      const ch = letters[i];
      const w = widths[i];
      const lx = cursorX + w / 2;
      if (ch === 'A') {
        const h = fontSize * 0.72;
        const topY = cy - h / 2;
        const botY = cy + h / 2;
        const halfW = w * 0.48;
        const stroke = w * 0.25;
        ctx.beginPath();
        ctx.moveTo(lx, topY);
        ctx.lineTo(lx + halfW, botY);
        ctx.lineTo(lx + halfW - stroke, botY);
        ctx.lineTo(lx, topY + stroke * 1.45);
        ctx.lineTo(lx - halfW + stroke, botY);
        ctx.lineTo(lx - halfW, botY);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillText(ch, lx, cy + fontSize * 0.03);
      }
      cursorX += w + letterGap;
    }
    ctx.restore();
    return totalW;
  }

  function drawSelectionRect(ctx, box, baseUnit, showResizeHandle = false) {
    ctx.save();
    ctx.strokeStyle = '#FC4C02';
    ctx.lineWidth = Math.max(3, Math.round(baseUnit * 0.0045));
    ctx.setLineDash([Math.round(baseUnit * 0.012), Math.round(baseUnit * 0.008)]);
    ctx.strokeRect(box.x, box.y, box.width, box.height);
    ctx.setLineDash([]);

    if (showResizeHandle) {
      const r = Math.max(16, Math.round(baseUnit * 0.024));
      const hx = box.x + box.width;
      const hy = box.y + box.height;
      ctx.fillStyle = '#FC4C02';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(3, Math.round(baseUnit * 0.004));
      ctx.beginPath();
      ctx.arc(hx, hy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Panah diagonal resize di dalam tombol lingkaran
      const a = r * 0.42;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = Math.max(2.5, Math.round(r * 0.14));
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(hx - a, hy - a);
      ctx.lineTo(hx + a, hy + a);
      ctx.moveTo(hx + a, hy + a - a * 0.65);
      ctx.lineTo(hx + a, hy + a);
      ctx.lineTo(hx + a - a * 0.65, hy + a);
      ctx.moveTo(hx - a, hy - a + a * 0.65);
      ctx.lineTo(hx - a, hy - a);
      ctx.lineTo(hx - a + a * 0.65, hy - a);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Gambar teks nilai stat (mis. "5:27 /km") agar tanda "/" di font Poppins
   * tidak menjulang tinggi menabrak label "Pace" di atasnya.
   */
  function measureStatValueWidth(ctx, text, valueFontPx) {
    const str = String(text || '');
    if (!str.includes('/')) {
      ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
      return ctx.measureText(str).width;
    }
    const idx = str.indexOf('/');
    const left = str.slice(0, idx);
    const right = str.slice(idx + 1);
    const slashFontPx = Math.round(valueFontPx * 0.80);
    ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    const lw = ctx.measureText(left).width;
    const rw = ctx.measureText(right).width;
    ctx.font = `800 ${slashFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    const sw = ctx.measureText('/').width;
    return lw + sw + rw;
  }

  function drawStatValue(ctx, text, cx, cy, valueFontPx, color) {
    const str = String(text || '');
    ctx.fillStyle = color;
    if (!str.includes('/')) {
      ctx.textAlign = 'center';
      ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillText(str, cx, cy);
      return;
    }
    const idx = str.indexOf('/');
    const left = str.slice(0, idx);
    const right = str.slice(idx + 1);
    const slashFontPx = Math.round(valueFontPx * 0.80);

    ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    const lw = ctx.measureText(left).width;
    const rw = ctx.measureText(right).width;
    ctx.font = `800 ${slashFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    const sw = ctx.measureText('/').width;
    const totalW = lw + sw + rw;

    let cursorX = cx - totalW / 2;
    ctx.textAlign = 'left';

    ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText(left, cursorX, cy);
    cursorX += lw;

    ctx.font = `800 ${slashFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText('/', cursorX, cy + Math.round(valueFontPx * 0.03));
    cursorX += sw;

    ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText(right, cursorX, cy);
    ctx.textAlign = 'center';
  }

  /**
   * Gambar seluruh blok stiker dalam MODE GABUNG (1 kesatuan vertikal ikonik ala Strava)
   * yang bisa digeser & di-resize mulus!
   */
  function drawGroupedVerticalStack(ctx, w, h, state, options = {}) {
    const theme = THEMES[state.theme] || THEMES.white;
    const baseUnit = Math.min(w, h);
    const grp = state.group || { x: 0.50, y: 0.52, scale: 0.88 };
    const scale = Math.max(0.32, Math.min(2.6, (Number(grp.scale) || 0.88) * (Number(state.globalScale) || 1.0)));
    const cx = Math.max(0.06, Math.min(0.94, Number(grp.x) || 0.50)) * w;
    const cy = Math.max(0.06, Math.min(0.94, Number(grp.y) || 0.52)) * h;
    const showSelectionBox = Boolean(options.showSelectionBox);
    const mapImg = options.mapImage || getCachedMapImageSync(state.data?.routeMapUrl);

    const labelFontPx = Math.max(12, Math.round(baseUnit * 0.032 * scale));
    const valueFontPx = Math.max(22, Math.round(baseUnit * 0.078 * scale));
    const bibFontPx = Math.max(14, Math.round(baseUnit * 0.036 * scale));
    const runnerFontPx = Math.max(12, Math.round(baseUnit * 0.028 * scale));
    const brandFontPx = Math.max(14, Math.round(baseUnit * 0.038 * scale));
    const labelToValGap = Math.round(labelFontPx * 0.44);
    const sectionGap = Math.round(valueFontPx * 0.46);

    const blocks = [];
    ctx.save();

    // 1. Distance -> 2. Pace -> 3. Time (persis urutan gambar referensi!)
    for (const key of ['distance', 'pace', 'duration']) {
      if (!state.items || !state.items[key] || !state.items[key].visible) continue;
      const content = getItemTextContent(state, key);
      if (!content) continue;

      ctx.font = `700 ${labelFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
      const lw = ctx.measureText(content.label).width;
      const vw = measureStatValueWidth(ctx, content.value, valueFontPx);

      blocks.push({
        kind: 'stat',
        label: content.label,
        value: content.value,
        width: Math.max(lw, vw),
        height: labelFontPx + labelToValGap + valueFontPx
      });
    }

    // 4. Maps Rute PNG
    if (state.items && state.items.map && state.items.map.visible && mapImg && mapImg.naturalWidth > 0) {
      const maxMapSide = Math.round(baseUnit * 0.30 * scale);
      const ratio = mapImg.naturalWidth / Math.max(1, mapImg.naturalHeight);
      let drawW = maxMapSide;
      let drawH = maxMapSide / Math.max(0.25, ratio);
      if (drawH > maxMapSide) {
        drawH = maxMapSide;
        drawW = maxMapSide * ratio;
      }
      blocks.push({
        kind: 'map',
        img: mapImg,
        width: drawW,
        height: drawH
      });
    }

    // 5. No. BIB ringkas (otomatis tampil jika pelari mengisi BIB)
    if (state.items && state.items.bib && state.items.bib.visible) {
      const bContent = getItemTextContent(state, 'bib');
      if (bContent) {
        ctx.font = `800 ${bibFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        blocks.push({
          kind: 'bib',
          value: bContent.value,
          width: ctx.measureText(bContent.value).width,
          height: bibFontPx
        });
      }
    }

    // 6. Opsional Nama Pelari (bawaan OFF agar nama panjang tidak mengganggu estetika, bisa dinyalakan manual)
    if (state.items && state.items.runner && state.items.runner.visible) {
      const rContent = getItemTextContent(state, 'runner');
      if (rContent) {
        ctx.font = `700 ${runnerFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        blocks.push({
          kind: 'runner',
          value: rContent.value,
          width: ctx.measureText(rContent.value).width,
          height: runnerFontPx
        });
      }
    }

    // 7. Wordmark STRAVA di paling bawah (bawaan aktif, bisa dimatikan dari toolbar)
    if (state.showBrandWordmark !== false && blocks.length > 0) {
      blocks.push({
        kind: 'brand',
        width: brandFontPx * 4.4,
        height: Math.round(brandFontPx * 0.92)
      });
    }

    ctx.restore();
    if (blocks.length === 0) return [];

    // Hitung total tinggi & lebar blok gabungan
    let totalH = 0;
    let maxW = 0;
    for (let i = 0; i < blocks.length; i++) {
      totalH += blocks[i].height;
      if (blocks[i].width > maxW) maxW = blocks[i].width;
      if (i < blocks.length - 1) {
        const nextKind = blocks[i + 1].kind;
        totalH += nextKind === 'map' ? Math.round(sectionGap * 1.15) : (nextKind === 'brand' ? Math.round(sectionGap * 0.95) : sectionGap);
      }
    }

    const padX = Math.round(baseUnit * 0.042 * scale);
    const padY = Math.round(baseUnit * 0.036 * scale);
    const boxW = maxW + padX * 2;
    const boxH = totalH + padY * 2;
    const bx = cx - boxW / 2;
    const by = cy - boxH / 2;

    ctx.save();
    if (state.showPillBackdrop) {
      ctx.fillStyle = theme.pillBg;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(bx, by, boxW, boxH, Math.round(baseUnit * 0.028 * scale));
      } else {
        ctx.rect(bx, by, boxW, boxH);
      }
      ctx.fill();
    }

    ctx.shadowColor = theme.shadowColor;
    ctx.shadowBlur = Math.round(baseUnit * 0.014);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.round(baseUnit * 0.004);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let cursorY = cy - totalH / 2;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.kind === 'stat') {
        const labelY = cursorY + labelFontPx / 2;
        const valY = cursorY + labelFontPx + labelToValGap + valueFontPx / 2;

        ctx.font = `700 ${labelFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = theme.labelColor;
        ctx.fillText(b.label, cx, labelY);

        drawStatValue(ctx, b.value, cx, valY, valueFontPx, theme.valueColor);
      } else if (b.kind === 'map') {
        ctx.drawImage(b.img, cx - b.width / 2, cursorY, b.width, b.height);
      } else if (b.kind === 'bib') {
        ctx.font = `800 ${bibFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = theme.valueColor;
        ctx.fillText(b.value, cx, cursorY + b.height / 2);
      } else if (b.kind === 'runner') {
        ctx.font = `700 ${runnerFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = theme.labelColor;
        ctx.fillText(b.value, cx, cursorY + b.height / 2);
      } else if (b.kind === 'brand') {
        drawStravaWordmark(ctx, cx, cursorY + b.height / 2, brandFontPx, theme.brandColor || theme.valueColor);
      }

      cursorY += b.height;
      if (i < blocks.length - 1) {
        const nextKind = blocks[i + 1].kind;
        cursorY += nextKind === 'map' ? Math.round(sectionGap * 1.15) : (nextKind === 'brand' ? Math.round(sectionGap * 0.95) : sectionGap);
      }
    }
    ctx.restore();

    const groupBox = { key: 'group', x: bx, y: by, width: boxW, height: boxH, cx, cy };
    const handleRadius = Math.max(28, Math.round(baseUnit * 0.042));
    const resizeBox = {
      key: 'group_resize',
      x: bx + boxW - handleRadius,
      y: by + boxH - handleRadius,
      width: handleRadius * 2,
      height: handleRadius * 2,
      cx,
      cy
    };

    if (showSelectionBox && state.selectedKey === 'group') {
      drawSelectionRect(ctx, groupBox, baseUnit, true);
    }

    // Resize handle ditaruh terakhir agar hitTest (dari belakang) memprioritaskan handle sudut!
    return [groupBox, resizeBox];
  }

  /**
   * Gambar seluruh stiker aktif ke canvas 2D dan kembalikan daftar bounding box
   * (dalam koordinat piksel canvas) untuk mendukung drag & resize langsung!
   */
  function drawOnCanvas(ctx, w, h, state, options = {}) {
    if (!ctx || !state || !state.enabled) return [];
    if (state.groupMode !== false) {
      return drawGroupedVerticalStack(ctx, w, h, state, options);
    }

    const theme = THEMES[state.theme] || THEMES.white;
    const baseUnit = Math.min(w, h);
    const globalScale = Math.max(0.4, Math.min(2.4, Number(state.globalScale) || 1.0));
    const showSelectionBox = Boolean(options.showSelectionBox);
    const mapImg = options.mapImage || getCachedMapImageSync(state.data?.routeMapUrl);
    const hitBoxes = [];

    for (const meta of ELEMENT_META) {
      const key = meta.key;
      const item = state.items && state.items[key];
      if (!item || !item.visible) continue;

      const scale = Math.max(0.4, Math.min(2.6, (Number(item.scale) || 1.0) * globalScale));
      const cx = Math.max(0.05, Math.min(0.95, Number(item.x) || 0.5)) * w;
      const cy = Math.max(0.04, Math.min(0.96, Number(item.y) || 0.5)) * h;

      if (key === 'map') {
        if (!mapImg || !mapImg.naturalWidth) continue;
        const maxSide = baseUnit * 0.26 * scale;
        const ratio = mapImg.naturalWidth / Math.max(1, mapImg.naturalHeight);
        let drawW = maxSide;
        let drawH = maxSide / Math.max(0.25, ratio);
        if (drawH > maxSide) {
          drawH = maxSide;
          drawW = maxSide * ratio;
        }
        const bx = cx - drawW / 2;
        const by = cy - drawH / 2;

        ctx.save();
        if (state.showPillBackdrop) {
          const pad = Math.round(baseUnit * 0.015);
          ctx.fillStyle = theme.pillBg;
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(bx - pad, by - pad, drawW + pad * 2, drawH + pad * 2, Math.round(baseUnit * 0.02));
          } else {
            ctx.rect(bx - pad, by - pad, drawW + pad * 2, drawH + pad * 2);
          }
          ctx.fill();
        }
        ctx.shadowColor = theme.shadowColor;
        ctx.shadowBlur = Math.round(baseUnit * 0.014);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = Math.round(baseUnit * 0.004);
        ctx.drawImage(mapImg, bx, by, drawW, drawH);
        ctx.restore();

        const padHit = Math.round(baseUnit * 0.018);
        const box = { key, x: bx - padHit, y: by - padHit, width: drawW + padHit * 2, height: drawH + padHit * 2 };
        hitBoxes.push(box);

        if (showSelectionBox && state.selectedKey === key) {
          drawSelectionRect(ctx, box, baseUnit, false);
        }
        continue;
      }

      const content = getItemTextContent(state, key);
      if (!content) continue;

      const isRunner = key === 'runner';
      const isBib = key === 'bib';
      const labelFontPx = Math.max(14, Math.round(baseUnit * 0.024 * scale));
      const valueFontPx = Math.max(20, Math.round(baseUnit * (isRunner ? 0.030 : (isBib ? 0.038 : 0.060)) * scale));

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.font = `700 ${labelFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
      const labelW = content.label ? ctx.measureText(content.label).width : 0;

      const valW = measureStatValueWidth(ctx, content.value, valueFontPx);

      const boxW = Math.max(labelW, valW) + Math.round(baseUnit * 0.036 * scale);
      const lineGap = content.label ? Math.round(labelFontPx * 0.44) : 0;
      const totalTextH = (content.label ? labelFontPx : 0) + lineGap + valueFontPx;
      const boxH = totalTextH + Math.round(baseUnit * 0.024 * scale);
      const bx = cx - boxW / 2;
      const by = cy - boxH / 2;

      if (state.showPillBackdrop) {
        ctx.fillStyle = theme.pillBg;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(bx, by, boxW, boxH, Math.round(baseUnit * 0.018 * scale));
        } else {
          ctx.rect(bx, by, boxW, boxH);
        }
        ctx.fill();
      }

      ctx.shadowColor = theme.shadowColor;
      ctx.shadowBlur = Math.round(baseUnit * 0.014);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.round(baseUnit * 0.004);

      if (content.label) {
        const labelY = cy - (totalTextH / 2) + (labelFontPx / 2);
        const valY = cy + (totalTextH / 2) - (valueFontPx / 2);

        ctx.font = `700 ${labelFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = theme.labelColor;
        ctx.fillText(content.label, cx, labelY);

        drawStatValue(ctx, content.value, cx, valY, valueFontPx, theme.valueColor);
      } else {
        ctx.font = `800 ${valueFontPx}px "Poppins", -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = theme.valueColor;
        ctx.fillText(content.value, cx, cy);
      }
      ctx.restore();

      const box = { key, x: bx, y: by, width: boxW, height: boxH };
      hitBoxes.push(box);

      if (showSelectionBox && state.selectedKey === key) {
        drawSelectionRect(ctx, box, baseUnit, false);
      }
    }

    return hitBoxes;
  }

  function hitTest(hitBoxes, canvasX, canvasY) {
    if (!Array.isArray(hitBoxes)) return null;
    for (let i = hitBoxes.length - 1; i >= 0; i--) {
      const b = hitBoxes[i];
      if (canvasX >= b.x && canvasX <= b.x + b.width && canvasY >= b.y && canvasY <= b.y + b.height) {
        return b.key;
      }
    }
    return null;
  }

  /**
   * Render Stiker Strava PNG transparan vertikal ikonik (siap tempel di Instagram Story / Reels)
   * langsung di browser HP pelari — 0% beban server!
   */
  async function renderTransparentStickerPng(stravaData, options = {}) {
    const width = options.width || 1080;
    const height = options.height || 1400;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);

    const state = createState(stravaData, {
      theme: options.theme || 'white',
      lang: options.lang === 'id' ? 'id' : 'en',
      layout: 'strava_vertical',
      groupMode: true,
      showBrandWordmark: options.showBrandWordmark !== false,
      showBib: options.showBib !== undefined ? Boolean(options.showBib) : true,
      showRunner: Boolean(options.showRunner),
      showPillBackdrop: Boolean(options.showPillBackdrop),
      groupX: 0.50,
      groupY: 0.50,
      groupScale: 1.18,
      globalScale: 1.0
    });
    state.enabled = true;

    const mapImg = state.data.routeMapUrl ? await loadMapImage(state.data.routeMapUrl) : null;
    drawOnCanvas(ctx, width, height, state, { mapImage: mapImg, showSelectionBox: false });

    return new Promise((resolve) => {
      canvas.toBlob((blob) => {
        resolve({ blob, dataUrl: canvas.toDataURL('image/png') });
      }, 'image/png');
    });
  }

  global.MafazaStravaStickers = {
    THEMES,
    ELEMENT_META,
    LANG_LABELS,
    computePace,
    formatDistance,
    formatPace,
    formatBib,
    formatDuration,
    createState,
    applyPreset,
    loadMapImage,
    getCachedMapImageSync,
    drawOnCanvas,
    hitTest,
    renderTransparentStickerPng
  };
})(typeof window !== 'undefined' ? window : globalThis);
