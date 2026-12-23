#!/usr/bin/env node
/**
 * MAFAZA PRINT AGENT
 * ---------------------------------------------------------------------------
 * Program kecil yang berjalan di komputer studio (Windows / macOS) yang terhubung
 * ke printer. Ia mengambil perintah cetak dari website Mafaza (VPS) lalu mencetak
 * LANGSUNG ke printer sesuai pengaturan di menu Printer (ukuran kertas, jenis kertas,
 * borderless, kualitas, jumlah lembar) TANPA dialog / popup.
 *
 * Perintah cetak bisa dikirim dari perangkat apa pun: Windows, MacBook, Android, iPad.
 *
 * Tanpa dependensi tambahan. Butuh Node.js 18+.
 *   node mafaza-print-agent.mjs
 * Mode uji tanpa kertas:  PB_DRY_RUN=1 node mafaza-print-agent.mjs
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadConfig() {
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
  } catch (e) {}
  return {
    server: String(process.env.PB_SERVER || cfg.server || '').replace(/\/+$/, ''),
    key: process.env.PB_KEY || cfg.key || '',
    eventId: String(process.env.PB_EVENT_ID || cfg.eventId || '').trim(),
    eventName: String(process.env.PB_EVENT_NAME || cfg.eventName || '').trim(),
    station: String(process.env.PB_STATION || cfg.station || '').trim(),
    stationLabel: String(process.env.PB_STATION_LABEL || cfg.stationLabel || '').trim(),
    acceptUnassigned: Boolean(process.env.PB_ACCEPT_UNASSIGNED === '1' || cfg.acceptUnassigned),
    localOnly: Boolean(cfg.localOnly),
    intervalMs: Number(process.env.PB_INTERVAL_MS || cfg.intervalMs || 2000)
  };
}

function saveStationConfig({ station = '', stationLabel = '', acceptUnassigned = false } = {}) {
  const cleanStation = String(station || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  const cleanLabel = cleanStation
    ? (String(stationLabel || '').trim().slice(0, 40) || cleanStation.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))
    : '';
  const cleanAccept = Boolean(cleanStation && acceptUnassigned);

  CONFIG.station = cleanStation;
  CONFIG.stationLabel = cleanLabel;
  CONFIG.acceptUnassigned = cleanAccept;

  let persisted = false;
  const cfgPath = path.join(__dirname, 'config.json');
  try {
    let raw = {};
    if (fs.existsSync(cfgPath)) {
      raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
    if (cleanStation) {
      raw.station = cleanStation;
      raw.stationLabel = cleanLabel;
      raw.acceptUnassigned = cleanAccept;
    } else {
      delete raw.station;
      delete raw.stationLabel;
      delete raw.acceptUnassigned;
    }
    fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), 'utf8');
    persisted = true;
  } catch (e) {
    log('⚠️  Gagal menyimpan station ke config.json:', e.message);
  }
  return { station: CONFIG.station || null, stationLabel: CONFIG.stationLabel || null, acceptUnassigned: CONFIG.acceptUnassigned, persisted };
}

const CONFIG = loadConfig();
const DRY_RUN = process.env.PB_DRY_RUN === '1';
const PLATFORM = os.platform();
const AGENT_VERSION = '2026-12-01-borderless-v4';
const LOG_FILE = path.join(__dirname, 'print-agent.log');
const recentLogs = [];
let lastPrintDiagnostic = null;

function log(...args) {
  const ts = new Date().toLocaleTimeString('id-ID');
  const line = `[${ts}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  console.log(line);
  recentLogs.push(line);
  if (recentLogs.length > 40) recentLogs.shift();
  try {
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
    const st = fs.statSync(LOG_FILE);
    if (st.size > 120 * 1024) {
      const tail = fs.readFileSync(LOG_FILE, 'utf8').split('\n').slice(-200).join('\n');
      fs.writeFileSync(LOG_FILE, tail + '\n', 'utf8');
    }
  } catch (e) {}
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 60000, maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const VIRTUAL_PRINTER_RE = /^(microsoft\s+print\s+to\s+pdf|microsoft\s+xps\s+document\s+writer|fax|onenote|send\s+to\s+onenote|adobe\s+pdf|foxit.*pdf)/i;
export function isVirtualPrinter(printer) {
  const name = String(printer?.name || printer?.id || '').trim();
  const driver = String(printer?.driverName || '').trim();
  return VIRTUAL_PRINTER_RE.test(name) || VIRTUAL_PRINTER_RE.test(driver);
}

export function getReadyPhysicalPrinters(printers) {
  return (Array.isArray(printers) ? printers : []).filter((p) => !isVirtualPrinter(p) && p.status !== 'offline');
}

// ---------------------------------------------------------------------------
// Deteksi printer
// ---------------------------------------------------------------------------
async function listPrinters() {
  const printers = [];
  try {
    if (PLATFORM === 'win32') {
      const ps = 'Get-CimInstance Win32_Printer | Select-Object Name, DriverName, Default, WorkOffline | ConvertTo-Json -Compress';
      const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15000 });
      const parsed = JSON.parse(stdout);
      for (const p of Array.isArray(parsed) ? parsed : [parsed]) {
        if (!p || !p.Name) continue;
        printers.push({
          id: p.Name,
          name: p.Name,
          driverName: p.DriverName || p.Name,
          status: p.WorkOffline ? 'offline' : 'idle',
          isDefault: !!p.Default
        });
      }
    } else {
      const { stdout } = await run('lpstat', ['-l', '-p', '-d'], { timeout: 8000 });
      let current = null;
      let defaultId = null;
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        const def = line.match(/(?:system default destination|tujuan default sistem):\s*(\S+)/i);
        if (def) defaultId = def[1];
        const m = line.match(/^printer\s+(\S+)/);
        if (m) {
          if (current) printers.push(current);
          current = {
            id: m[1],
            name: m[1].replace(/_/g, ' '),
            driverName: m[1],
            status: /disabled|dimatikan/i.test(line) ? 'offline' : 'idle',
            isDefault: false
          };
        } else if (current) {
          const d = trimmed.match(/^(?:Deskripsi|Description):\s*(.*)$/i);
          if (d && d[1]) current.name = d[1].trim();
        }
      }
      if (current) printers.push(current);
      for (const p of printers) if (p.id === defaultId) p.isDefault = true;

      // Laporkan jenis kertas asli dari driver agar muncul apa adanya di dashboard
      for (const p of printers) {
        try {
          const opts = await readLpOptions(p.id);
          if (opts.MediaType) {
            p.mediaTypes = opts.MediaType.choices.map((c) => ({ id: c.key, label: c.label, isDefault: c.isDefault }));
          }
        } catch (e) {}
      }
    }
  } catch (e) {
    log('Peringatan: gagal membaca daftar printer:', e.message);
  }
  return printers;
}

export function resolvePrinter(printers, options = {}) {
  const allPrinters = Array.isArray(printers) ? printers : [];
  const wantedName = norm(options.printerName);
  const wantedDriver = norm(options.driverName);

  // Kecualikan printer virtual bawaan Windows (Microsoft Print to PDF, XPS, Fax, OneNote)
  // kecuali user memang secara eksplisit memilih nama printer tersebut.
  const physical = allPrinters.filter((p) => !isVirtualPrinter(p));
  const physicalOnline = physical.filter((p) => p.status !== 'offline');
  const pool = physicalOnline.length ? physicalOnline : physical;

  const exact = pool.find((p) => (wantedDriver && norm(p.id) === wantedDriver) || (wantedName && norm(p.name) === wantedName));
  if (exact) return exact;
  const fuzzy = pool.find((p) => {
    const id = norm(p.id);
    const nm = norm(p.name);
    return (wantedDriver && (id.includes(wantedDriver) || wantedDriver.includes(id))) ||
      (wantedName && (nm.includes(wantedName) || wantedName.includes(nm)));
  });
  if (fuzzy) return fuzzy;

  if (wantedName || wantedDriver) {
    const explicitVirtual = allPrinters.find((p) => (wantedDriver && norm(p.id) === wantedDriver) || (wantedName && norm(p.name) === wantedName));
    if (explicitVirtual) return explicitVirtual;
  }

  return pool.find((p) => p.isDefault) || pool[0] || null;
}

// ---------------------------------------------------------------------------
// macOS / Linux (CUPS)
// Opsi driver berbeda tiap printer (Epson memakai kode seperti EPKG.NMgn / MediaType 13),
// jadi agent membaca opsi + label asli dari driver (PPD) lalu mencocokkan pengaturan Mafaza.
// ---------------------------------------------------------------------------
async function readLpOptions(queue) {
  // Hasil: { OptionKey: { label, choices: [{ key, label, isDefault }] } }
  const map = {};

  try {
    const { stdout } = await run('lpoptions', ['-p', queue, '-l'], { timeout: 8000 });
    for (const line of stdout.split('\n')) {
      const m = line.match(/^([^/:\s]+)(?:\/([^:]*))?:\s*(.*)$/);
      if (!m) continue;
      map[m[1]] = {
        label: (m[2] || m[1]).trim(),
        choices: m[3].trim().split(/\s+/).filter(Boolean).map((c) => ({
          key: c.replace(/^\*/, ''),
          label: c.replace(/^\*/, ''),
          isDefault: c.startsWith('*')
        }))
      };
    }
  } catch (e) {}

  // Label manusiawi dari file PPD (jika tersedia)
  try {
    const ppd = fs.readFileSync(`/etc/cups/ppd/${queue}.ppd`, 'utf8');
    for (const line of ppd.split('\n')) {
      const c = line.match(/^\*([A-Za-z0-9_]+)\s+([^/:\s]+)\/([^:]*):/);
      if (c && map[c[1]]) {
        const choice = map[c[1]].choices.find((x) => x.key === c[2]);
        if (choice) choice.label = c[3].trim();
      }
    }
  } catch (e) {}

  return map;
}

const BORDERLESS_RE = /borderless|nmgn|fullbleed|full\s*bleed|\.fb\b|no\s*margin|tanpa\s*tepi/i;
const EXCLUDED_PAGE_RE = /manucdr|disc|id\s*card|envelope|roll/i;

function pickPageSize(option, options) {
  if (!option) return null;
  const w = options.paperWidthIn;
  const h = options.paperHeightIn;
  const wi = Math.round(w);
  const hi = Math.round(h);

  const matchers = [
    new RegExp(`(^|[^0-9])${wi}\\s*[x×]\\s*${hi}(?![0-9.])`, 'i'),
    new RegExp(`^w${Math.round(w * 72)}h${Math.round(h * 72)}`, 'i')
  ];
  if (wi === 4 && hi === 6) matchers.push(/10\s*[x×]\s*15|100\s*[x×]\s*150|102\s*[x×]\s*152|4r\b|(?<![a-z0-9])kg\b|epkg/i);
  if (wi === 5 && hi === 7) matchers.push(/13\s*[x×]\s*18|127\s*[x×]\s*178|130\s*[x×]\s*180|5\s*[x×]\s*7|5r\b|(?<![a-z0-9])2l\b|ep2l|w360h50[45]|w368h510/i);
  if (options.paperSize === 'A4') matchers.push(/^a4(\.|$)/i, /\ba4\b/i);

  const candidates = option.choices.filter((c) => {
    const text = `${c.key} ${c.label}`;
    return !EXCLUDED_PAGE_RE.test(text) && matchers.some((re) => re.test(text));
  });
  if (!candidates.length) return null;
  const wantBorderless = !!options.borderless;
  const best = candidates.find((c) => BORDERLESS_RE.test(`${c.key} ${c.label}`) === wantBorderless) || candidates[0];
  return best.key;
}

// Cocokkan jenis kertas pengaturan (mis. "epson-premium-glossy") dengan pilihan driver (mis. MediaType 13 "Epson Premium Glossy")
function pickMediaType(option, wanted) {
  if (!option || !wanted) return null;
  const direct = option.choices.find((c) => norm(c.key) === norm(wanted) || norm(c.label) === norm(wanted));
  if (direct) return direct.key;

  const words = String(wanted).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['paper', 'kertas', 'auto', 'any'].includes(w));
  if (!words.length) return null;
  let best = null;
  let bestScore = 0;
  for (const c of option.choices) {
    const text = `${c.key} ${c.label}`.toLowerCase();
    const score = words.filter((w) => text.includes(w)).length;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return bestScore >= 1 ? best.key : null;
}

function findOptionByLabel(lpOpts, re) {
  return Object.entries(lpOpts).find(([key, o]) => re.test(key) || re.test(o.label)) || null;
}

function readImageDimensions(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        const segLen = buf.readUInt16BE(i + 2);
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  } catch (e) {}
  return null;
}

async function printUnix(file, job, printer) {
  const o = job.options;
  const queue = printer.id;
  const lpOpts = await readLpOptions(queue);
  const dims = readImageDimensions(file);
  const isLandscape = dims ? (dims.width > dims.height) : (o.orientation === 'landscape');
  const args = [
    '-d', queue,
    '-n', String(job.copies || 1),
    '-o', 'fit-to-page',
    '-o', isLandscape ? 'orientation-requested=4' : 'orientation-requested=3'
  ];
  const notes = [`orientasi=${isLandscape ? 'landscape' : 'portrait'}`];

  // 1) Ukuran kertas (+ varian tanpa tepi / borderless)
  const pageOpt = lpOpts.PageSize || lpOpts.media || null;
  const pageSize = pickPageSize(pageOpt, o);
  if (pageSize) {
    args.push('-o', `PageSize=${pageSize}`);
    notes.push(`kertas=${pageSize}`);
  } else {
    args.push('-o', `media=Custom.${o.paperWidthIn}x${o.paperHeightIn}in`);
    notes.push(`kertas=Custom ${o.paperWidthIn}x${o.paperHeightIn}in`);
  }

  // 2) Jenis kertas (glossy / matte / dll)
  if (o.mediaType && !/^(auto|any)$/i.test(o.mediaType)) {
    const mt = pickMediaType(lpOpts.MediaType, o.mediaType);
    if (mt) {
      args.push('-o', `MediaType=${mt}`);
      if (lpOpts.EPIJ_Medi) args.push('-o', `EPIJ_Medi=${mt}`);
      notes.push(`jenis=${mt}`);
    }
  }

  // 3) Borderless:
  if (o.borderless) {
    if (lpOpts.EPIJ_Bdls) args.push('-o', 'EPIJ_Bdls=1');
    if (lpOpts.EPIJ_exmg) args.push('-o', 'EPIJ_exmg=0'); // 0 = Min (cegah foto terpotong akibat over-expansion)
    const found = findOptionByLabel(lpOpts, /borderless|tanpa\s*tepi/i);
    if (found && found[0] !== 'EPIJ_Bdls') {
      const on = found[1].choices.find((c) => /^(true|on|yes|1)$/i.test(c.key) || /^on$/i.test(c.label));
      if (on) args.push('-o', `${found[0]}=${on.key}`);
    }
    notes.push('borderless=on');
  }

  // 4) Kualitas cetak (Tinggi vs Standar)
  if (o.highDpi) {
    if (lpOpts.EPIJ_Qual) {
      args.push('-o', 'EPIJ_Qual=306');
      notes.push('kualitas=Tinggi (306)');
    } else {
      const found = findOptionByLabel(lpOpts, /print\s*quality|^quality$|qual$/i);
      if (found) {
        const best = found[1].choices.find((c) => /high\s*quality|highest|best|photo|tinggi/i.test(c.label));
        if (best) {
          args.push('-o', `${found[0]}=${best.key}`);
          notes.push(`kualitas=${best.label}`);
        }
      }
    }
    if (lpOpts.Resolution) {
      const dpi = lpOpts.Resolution.choices
        .map((c) => ({ c, n: parseInt(c.key, 10) || 0 }))
        .sort((x, y) => y.n - x.n)[0];
      if (dpi && dpi.c) {
        args.push('-o', `Resolution=${dpi.c.key}`);
        notes.push(`resolusi=${dpi.c.key}`);
      }
    }
    if (lpOpts.EPIJ_Mode) {
      args.push('-o', 'EPIJ_Mode=3'); // Mode Foto
    }
    if (lpOpts.EPIJ_OSColMat) args.push('-o', 'EPIJ_OSColMat=2'); // ColorSync Matching
    if (lpOpts.EPIJ_OSCMProf) args.push('-o', 'EPIJ_OSCMProf=1'); // sRGB
    if (lpOpts.EPIJ_CMat) args.push('-o', 'EPIJ_CMat=0');
    // Cetak satu arah (Uni-directional): proses lebih lama, semprotan tinta lebih rapat, hasil warna jernih & pekat
    if (lpOpts.EPIJ_OPT_Bi_D) {
      args.push('-o', 'EPIJ_OPT_Bi_D=0');
      notes.push('kecepatan=Satu Arah (Halus & Jernih)');
    }
    args.push('-o', 'print-quality=5');
  } else {
    if (lpOpts.EPIJ_Qual) {
      args.push('-o', 'EPIJ_Qual=303');
      notes.push('kualitas=Standar (303)');
    }
    if (lpOpts.Resolution && lpOpts.Resolution.choices.some((c) => /360/i.test(c.key))) {
      args.push('-o', 'Resolution=360x360dpi');
    }
    if (lpOpts.EPIJ_OPT_Bi_D) {
      args.push('-o', 'EPIJ_OPT_Bi_D=1'); // Dua arah (cepat)
    }
    args.push('-o', 'print-quality=3');
  }

  args.push(file);
  log(`   lp ${args.join(' ')}`);

  // Di macOS, buka Print Center di background agar icon printer di pojok kanan atas Menu Bar langsung muncul
  if (PLATFORM === 'darwin') {
    run('open', ['-g', '-a', '/System/Applications/Utilities/Print Center.app']).catch(() => {});
  }

  if (DRY_RUN) return { spoolerId: 'DRY-RUN', notes };

  const { stdout } = await run('lp', args);
  const m = stdout.match(/(?:request id is|id permintaan adalah)\s+(\S+)/i);
  return { spoolerId: m ? m[1] : null, notes };
}

// ---------------------------------------------------------------------------
// Windows (XPS PrintTicket XML + Self-Verifying Borderless + GDI Fallback)
// ---------------------------------------------------------------------------
export const WIN_TICKET_HELPER_PS = String.raw`
Add-Type -AssemblyName System.Drawing, System.Printing, ReachFramework -ErrorAction SilentlyContinue

function Remove-DevmodeSnapshot($srcTicket) {
  if (-not $srcTicket) { return $null }
  try {
    $s = $srcTicket.GetXmlStream()
    $r = New-Object System.IO.StreamReader($s, [System.Text.Encoding]::UTF8)
    $txt = $r.ReadToEnd()
    $r.Close(); $s.Dispose()
    [xml]$xd = $txt
    $nm = New-Object System.Xml.XmlNamespaceManager($xd.NameTable)
    $nm.AddNamespace('psf', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework')
    $nodes = $xd.SelectNodes("//psf:ParameterInit[contains(@name,'PageDevmodeSnapshot')]", $nm)
    if ($nodes) {
      foreach ($nd in @($nodes)) { [void]$nd.ParentNode.RemoveChild($nd) }
    }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($xd.OuterXml)
    $ms = New-Object System.IO.MemoryStream
    $ms.Write($bytes, 0, $bytes.Length)
    $ms.Position = 0
    $clean = New-Object System.Printing.PrintTicket($ms)
    $ms.Dispose()
    return $clean
  } catch {
    try { return $srcTicket.Clone() } catch { return $srcTicket }
  }
}

function Get-TicketFeatureOpt($t, [string]$featLocalName) {
  if (-not $t) { return '' }
  try {
    $s = $t.GetXmlStream()
    $r = New-Object System.IO.StreamReader($s, [System.Text.Encoding]::UTF8)
    $txt = $r.ReadToEnd()
    $r.Close(); $s.Dispose()
    [xml]$xd = $txt
    $nm = New-Object System.Xml.XmlNamespaceManager($xd.NameTable)
    $nm.AddNamespace('psf', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework')
    $opt = $xd.SelectSingleNode("//psf:Feature[contains(@name,'$featLocalName')]/psf:Option", $nm)
    if ($opt) { return [string]$opt.GetAttribute('name') }
  } catch {}
  return ''
}

function New-CleanDeltaTicket(
  [string]$extraNsDecl,
  $sizeObj,
  [string]$mediaOpt,
  [bool]$wantBL,
  [array]$extraBLFeats,
  [int]$copiesCount,
  [bool]$highQual,
  [bool]$includeOrientation
) {
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('<?xml version="1.0" encoding="UTF-8"?>')
  [void]$sb.Append('<psf:PrintTicket xmlns:psf="http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework" xmlns:psk="http://schemas.microsoft.com/windows/2003/08/printing/printschemakeywords" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"')
  if ($extraNsDecl) { [void]$sb.Append(' ' + $extraNsDecl) }
  [void]$sb.Append(' version="1">')
  if ($sizeObj) {
    $szName = if ($sizeObj -is [string]) { $sizeObj } else { [string]$sizeObj.Name }
    if ($szName) {
      $e = [System.Security.SecurityElement]::Escape($szName)
      $scoredXml = if ($sizeObj -isnot [string] -and $sizeObj.ScoredXml) { [string]$sizeObj.ScoredXml } else { '' }
      if (-not $scoredXml -and $sizeObj -isnot [string] -and $sizeObj.WUm -gt 0 -and $sizeObj.HUm -gt 0) {
        $scoredXml = '<psf:ScoredProperty name="psk:MediaSizeWidth"><psf:Value xsi:type="xsd:integer">' + [int]$sizeObj.WUm + '</psf:Value></psf:ScoredProperty><psf:ScoredProperty name="psk:MediaSizeHeight"><psf:Value xsi:type="xsd:integer">' + [int]$sizeObj.HUm + '</psf:Value></psf:ScoredProperty>'
      }
      if ($scoredXml) {
        [void]$sb.Append('<psf:Feature name="psk:PageMediaSize"><psf:Option name="' + $e + '">' + $scoredXml + '</psf:Option></psf:Feature>')
      } else {
        [void]$sb.Append('<psf:Feature name="psk:PageMediaSize"><psf:Option name="' + $e + '"/></psf:Feature>')
      }
    }
  }
  if ($includeOrientation) {
    [void]$sb.Append('<psf:Feature name="psk:PageOrientation"><psf:Option name="psk:Portrait"/></psf:Feature>')
  }
  if ($mediaOpt) {
    $e = [System.Security.SecurityElement]::Escape($mediaOpt)
    [void]$sb.Append('<psf:Feature name="psk:PageMediaType"><psf:Option name="' + $e + '"/></psf:Feature>')
  }
  if ($wantBL) {
    [void]$sb.Append('<psf:Feature name="psk:PageBorderless"><psf:Option name="psk:Borderless"/></psf:Feature>')
    if ($extraBLFeats) {
      foreach ($ef in $extraBLFeats) {
        if ($ef -and $ef.Feature -and $ef.Option) {
          $fn = [System.Security.SecurityElement]::Escape([string]$ef.Feature)
          $on = [System.Security.SecurityElement]::Escape([string]$ef.Option)
          [void]$sb.Append('<psf:Feature name="' + $fn + '"><psf:Option name="' + $on + '"/></psf:Feature>')
        }
      }
    }
  }
  if ($highQual) {
    [void]$sb.Append('<psf:Feature name="psk:PageOutputQuality"><psf:Option name="psk:High"/></psf:Feature>')
  }
  if ($copiesCount -gt 0) {
    [void]$sb.Append('<psf:ParameterInit name="psk:JobCopiesAllDocuments"><psf:Value xsi:type="xsd:integer">' + $copiesCount + '</psf:Value></psf:ParameterInit>')
  }
  [void]$sb.Append('</psf:PrintTicket>')
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
  $ms = New-Object System.IO.MemoryStream
  $ms.Write($bytes, 0, $bytes.Length)
  $ms.Position = 0
  $t = New-Object System.Printing.PrintTicket($ms)
  $ms.Dispose()
  return $t
}

function Get-BorderlessScore($pqueue, $ticket, [double]$wIn, [double]$hIn, [bool]$wantBL) {
  $want5r = ([math]::Round($wIn) -eq 5 -and [math]::Round($hIn) -eq 7)
  $want4r = ([math]::Round($wIn) -eq 4 -and [math]::Round($hIn) -eq 6)
  $paperOk = $false
  $tw = $wIn * 96.0
  $th = $hIn * 96.0
  $paperName = ''
  $sizeXml = Get-TicketFeatureOpt $ticket 'PageMediaSize'
  if ($ticket -and $ticket.PageMediaSize -and $ticket.PageMediaSize.Width -gt 0 -and $ticket.PageMediaSize.Height -gt 0) {
    $candW = [double]$ticket.PageMediaSize.Width
    $candH = [double]$ticket.PageMediaSize.Height
    $paperName = [string]$ticket.PageMediaSize.PageMediaSizeName
    if (-not $paperName -or $paperName -eq 'Unknown') { $paperName = $sizeXml }
    $badName = $false
    if ($want4r -and ("$paperName $sizeXml" -match 'isoa[456]\b|(?<![a-z])a[456]\b|hagaki|postcard|(?<![a-z])b6\b|letter')) { $badName = $true }
    if ($want5r -and ("$paperName $sizeXml" -match 'isoa[456]\b|(?<![a-z])a[456]\b|(?<![a-z])b6\b|hagaki|postcard|4x6|letter')) { $badName = $true }
    $tolW = if ($want4r) { 10.0 } else { 15.0 }
    $tolH = if ($want4r) { 12.0 } else { 15.0 }
    if ((-not $badName) -and ([math]::Abs($candW - $wIn * 96.0) -le $tolW) -and ([math]::Abs($candH - $hIn * 96.0) -le $tolH)) {
      $paperOk = $true
      $tw = $candW
      $th = $candH
    }
  }
  if (-not $paperName -or $paperName -eq 'Unknown') { $paperName = $sizeXml }
  $blXml = Get-TicketFeatureOpt $ticket 'PageBorderless'
  $mediaXml = Get-TicketFeatureOpt $ticket 'PageMediaType'
  $blProp = ''
  try { if ($null -ne $ticket.PageBorderless) { $blProp = [string]$ticket.PageBorderless } } catch {}
  $blFlag = ($blProp -eq 'Borderless') -or ($blXml -match 'Borderless')

  $hasIa = $false
  $imgAreaOk = $false
  $imgAreaStr = 'none'
  $marginPenalty = 0.0
  try {
    $pc = $pqueue.GetPrintCapabilities($ticket)
    if ($pc -and $pc.PageImageableArea) {
      $ia = $pc.PageImageableArea
      $ox = [double]$ia.OriginWidth
      $oy = [double]$ia.OriginHeight
      $ew = [double]$ia.ExtentWidth
      $eh = [double]$ia.ExtentHeight
      $hasIa = $true
      $gapW = $tw - $ew
      $gapH = $th - $eh
      $imgAreaOk = ($ox -le 3.5) -and ($oy -le 3.5) -and ($gapW -le 6.5) -and ($gapH -le 6.5)
      $imgAreaStr = "$([math]::Round($ox,1)),$([math]::Round($oy,1)),$([math]::Round($ew,1)),$([math]::Round($eh,1))"
      $marginPenalty = [math]::Max(0.0, $ox) + [math]::Max(0.0, $oy) + [math]::Max(0.0, $gapW) + [math]::Max(0.0, $gapH)
    }
  } catch {}

  $trueBL = $false
  if ($hasIa) {
    $trueBL = ($paperOk -and $imgAreaOk)
  } else {
    $trueBL = ($paperOk -and $blFlag)
  }

  $score = 0.0
  if ($paperOk) { $score += 1000.0 }
  if ($wantBL) {
    if ($trueBL) { $score += 600.0 }
    if ($blFlag) { $score += 200.0 }
    if ($mediaXml -match 'Glossy|HighGloss|SemiGloss|HighResolution|Photo|Luster' -and $mediaXml -notmatch 'Plain|Matte|Bond|InkJet|Letterhead|Label') { $score += 80.0 }
    $score -= $marginPenalty
  }

  $blOutVal = if ($blProp) { $blProp } else { $blXml }
  return @{
    Score = $score
    PaperOk = $paperOk
    TicketW = $tw
    TicketH = $th
    PaperName = $paperName
    SizeXml = $sizeXml
    MediaXml = $mediaXml
    Borderless = $blOutVal
    BorderlessFlag = $blFlag
    ImgAreaOk = $imgAreaOk
    ImgArea = $imgAreaStr
    TrueBorderless = $trueBL
  }
}

function Parse-CapXmlOptions($pqueue, $probeTicket, [double]$wIn, [double]$hIn, [string]$excludeRe, [string]$nameRe4r, [string]$nameRe5r, [string]$mediaHint) {
  $want5r = ([math]::Round($wIn) -eq 5 -and [math]::Round($hIn) -eq 7)
  $want4r = ([math]::Round($wIn) -eq 4 -and [math]::Round($hIn) -eq 6)
  $tgtWUm = [int]($wIn * 25400)
  $tgtHUm = [int]($hIn * 25400)
  $wantMatte = ($mediaHint -match 'matte')

  $res = @{
    ExtraNsDecl = ''
    Sizes = @()
    AllSizes = @()
    AllMedia = @()
    RankedMedia = @()
    ExtraBLFeats = @()
  }
  try {
    $capStream = if ($probeTicket) { $pqueue.GetPrintCapabilitiesAsXml($probeTicket) } else { $pqueue.GetPrintCapabilitiesAsXml() }
    $sr = New-Object System.IO.StreamReader($capStream, [System.Text.Encoding]::UTF8)
    $xmlText = $sr.ReadToEnd()
    $sr.Close(); $capStream.Dispose()
    [xml]$capXml = $xmlText

    $nm = New-Object System.Xml.XmlNamespaceManager($capXml.NameTable)
    $nm.AddNamespace('psf', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework')
    $nm.AddNamespace('psk', 'http://schemas.microsoft.com/windows/2003/08/printing/printschemakeywords')
    $nsParts = @()
    foreach ($attr in $capXml.DocumentElement.Attributes) {
      if ($attr.Name -like 'xmlns:*') {
        $pfx = $attr.LocalName
        if ($pfx -notin @('psf','psk','xsi','xsd')) {
          $nm.AddNamespace($pfx, $attr.Value)
          $escVal = [System.Security.SecurityElement]::Escape($attr.Value)
          $nsParts += ('xmlns:' + $pfx + '="' + $escVal + '"')
        }
      }
    }
    $res.ExtraNsDecl = ($nsParts -join ' ')

    # 1. PageMediaSize options (both psk:* and vendor ns0000:*, preserving ScoredProperty children!)
    $szList = @()
    $allSz = @()
    $szNodes = $capXml.SelectNodes("//psf:Feature[@name='psk:PageMediaSize' or contains(@name,':PageMediaSize')]/psf:Option", $nm)
    if ($szNodes) {
      foreach ($opt in $szNodes) {
        $on = [string]$opt.GetAttribute('name')
        if (-not $on) { continue }
        $dnNode = $opt.SelectSingleNode("psf:Property[@name='psk:DisplayName' or contains(@name,':DisplayName')]/psf:Value", $nm)
        $dn = if ($dnNode) { [string]$dnNode.InnerText } else { '' }
        $mwNode = $opt.SelectSingleNode("psf:ScoredProperty[contains(@name,'MediaSizeWidth')]/psf:Value", $nm)
        $mhNode = $opt.SelectSingleNode("psf:ScoredProperty[contains(@name,'MediaSizeHeight')]/psf:Value", $nm)
        $mw = 0; $mh = 0
        if ($mwNode) { [void][int]::TryParse([string]$mwNode.InnerText, [ref]$mw) }
        if ($mhNode) { [void][int]::TryParse([string]$mhNode.InnerText, [ref]$mh) }
        $cons = [string]$opt.GetAttribute('constrained')
        $spNodes = $opt.SelectNodes("psf:ScoredProperty", $nm)
        $spParts = @()
        if ($spNodes) {
          foreach ($sp in $spNodes) { $spParts += $sp.OuterXml }
        }
        $scoredXml = ($spParts -join '')
        $allSz += [PSCustomObject]@{ Name = $on; DisplayName = $dn; WUm = $mw; HUm = $mh; Constrained = $cons }
        $label = "$on $dn"
        if ($label -match $excludeRe) { continue }
        $matchName = ($want5r -and ($label -match $nameRe5r)) -or ($want4r -and ($label -match $nameRe4r))
        $matchDim = ($mw -gt 0 -and $mh -gt 0 -and [math]::Abs($mw - $tgtWUm) -le 3500 -and [math]::Abs($mh - $tgtHUm) -le 3500)
        if ($matchName -or $matchDim) {
          $sc = 0.0
          if ($label -match 'borderless|tanpa\s*tepi|no\s*margin|bleed|nmgn|full') { $sc -= 220.0 }
          if ($matchName) { $sc -= 120.0 }
          if ($mw -gt 0 -and $mh -gt 0) { $sc += (([math]::Abs($mw - $tgtWUm) + [math]::Abs($mh - $tgtHUm)) / 1000.0) }
          if ($cons -and $cons -ne 'psk:None') { $sc += 80.0 }
          $szList += [PSCustomObject]@{ Name = $on; DisplayName = $dn; WUm = $mw; HUm = $mh; ScoredXml = $scoredXml; Score = $sc }
        }
      }
    }
    $res.AllSizes = @($allSz)
    $res.Sizes = @($szList | Sort-Object Score | Select-Object -First 4)

    # 2. PageMediaType options (including Epson native ns0000:EpsonPhotoPaperGlossy, psk:PhotographicHighGloss, psk:HighResolution)
    $allMt = @()
    $mtNodes = $capXml.SelectNodes("//psf:Feature[@name='psk:PageMediaType' or contains(@name,':PageMediaType')]/psf:Option", $nm)
    if ($mtNodes) {
      foreach ($opt in $mtNodes) {
        $on = [string]$opt.GetAttribute('name')
        if (-not $on) { continue }
        $dnNode = $opt.SelectSingleNode("psf:Property[@name='psk:DisplayName' or contains(@name,':DisplayName')]/psf:Value", $nm)
        $dn = if ($dnNode) { [string]$dnNode.InnerText } else { '' }
        $cons = [string]$opt.GetAttribute('constrained')
        $label = "$on $dn"
        $sc = 500.0
        $skip = ($label -match 'plain|biasa|letterhead|envelope|amplop|disc|cd|dvd|iron|transfer|transparency|hagaki|postcard|business|velvet|label|sticker|bond|ink\s*jet')
        if (-not $skip) {
          if ($wantMatte) {
            if ($label -match 'matte') { $sc = -300.0 }
            elseif ($label -match 'glossy|highgloss|mengkilap|kilap') { $sc = -150.0 }
            elseif ($label -match 'photo|foto') { $sc = -80.0 }
          } else {
            if ($label -match 'premium.*glossy|highgloss') { $sc = -340.0 }
            elseif ($label -match 'ultra.*glossy') { $sc = -310.0 }
            elseif ($label -match 'glossy|mengkilap|kilap' -and $label -notmatch 'matte') { $sc = -270.0 }
            elseif ($label -match 'semi.?gloss|luster|satin') { $sc = -210.0 }
            elseif ($label -match 'photo|foto' -and $label -notmatch 'matte|ink\s*jet|quality') { $sc = -120.0 }
            elseif ($label -match 'matte') { $sc = 90.0 }
            else { $sc = 180.0 }
          }
          if ($cons -and $cons -ne 'psk:None') { $sc += 250.0 }
        }
        $allMt += [PSCustomObject]@{ Name = $on; DisplayName = $dn; Constrained = $cons; Skip = $skip; Score = $sc }
      }
    }
    $res.AllMedia = @($allMt)
    $res.RankedMedia = @($allMt | Where-Object { -not $_.Skip } | Sort-Object Score | Select-Object -First 8)

    # 3. Vendor-specific Borderless / AutoExpand features (if driver exposes ns0000:*Borderless* / *Expand*)
    $blFeats = @()
    $featNodes = $capXml.SelectNodes("//psf:Feature", $nm)
    if ($featNodes) {
      foreach ($ft in $featNodes) {
        $fn = [string]$ft.GetAttribute('name')
        if (-not $fn -or $fn -eq 'psk:PageBorderless') { continue }
        $fdnNode = $ft.SelectSingleNode("psf:Property[@name='psk:DisplayName' or contains(@name,':DisplayName')]/psf:Value", $nm)
        $fdn = if ($fdnNode) { [string]$fdnNode.InnerText } else { '' }
        if (("$fn $fdn") -notmatch 'borderless|tanpa\s*tepi|full\s*bleed|edge\s*to\s*edge|auto\s*expand') { continue }
        $fOpts = $ft.SelectNodes("psf:Option", $nm)
        if ($fOpts) {
          foreach ($fo in $fOpts) {
            $fon = [string]$fo.GetAttribute('name')
            $fodnNode = $fo.SelectSingleNode("psf:Property[@name='psk:DisplayName' or contains(@name,':DisplayName')]/psf:Value", $nm)
            $fodn = if ($fodnNode) { [string]$fodnNode.InnerText } else { '' }
            $flbl = "$fon $fodn"
            if (($flbl -match 'borderless|auto\s*expand|expand|on\b|enable|true|standard|max') -and ($flbl -notmatch 'none|off\b|disable|false|retain|min')) {
              $blFeats += [PSCustomObject]@{ Feature = $fn; Option = $fon; DisplayName = "$fdn=$fodn" }
              break
            }
          }
        }
      }
    }
    $res.ExtraBLFeats = @($blFeats)
  } catch {}
  return $res
}

function Resolve-MafazaPrintTicket($pqueue, [double]$wIn, [double]$hIn, [bool]$wantBL, [string]$mediaHint, [int]$copies, [bool]$highDpi) {
  $want5r = ([math]::Round($wIn) -eq 5 -and [math]::Round($hIn) -eq 7)
  $want4r = ([math]::Round($wIn) -eq 4 -and [math]::Round($hIn) -eq 6)
  $excludeRe = if ($want5r) { 'envelope|amplop|disc|cd|dvd|roll|card\s*id|(?<![a-z])b6\b|jis|iso\s*b|statement|letter|legal|ledger|tabloid|executive|folio|isoa[456]\b|(?<![a-z])a[456]\b|hagaki|postcard|4\s*[x×\*]\s*6' } else { 'envelope|amplop|disc|cd|dvd|roll|card\s*id|(?<![a-z])b6\b|jis|statement|letter|legal|isoa[456]\b|(?<![a-z])a[456]\b|hagaki|postcard' }
  $nameRe5r = '5\s*[x×\*]\s*7|13\s*[x×\*]\s*18|127\s*[x×\*]\s*178|130\s*[x×\*]\s*180|5r\b|(?<![a-z0-9])2l\b'
  $nameRe4r = '4\s*[x×\*]\s*6|10\s*[x×\*]\s*15|100\s*[x×\*]\s*150|102\s*[x×\*]\s*152|4r\b|(?<![a-z0-9])kg\b'

  $userPt = $null
  try { if ($pqueue.UserPrintTicket) { $userPt = $pqueue.UserPrintTicket.Clone() } } catch {}
  $defPt = $null
  try { if ($pqueue.DefaultPrintTicket) { $defPt = $pqueue.DefaultPrintTicket.Clone() } } catch {}
  $userClean = Remove-DevmodeSnapshot $userPt
  $defClean = Remove-DevmodeSnapshot $defPt

  $parsed = Parse-CapXmlOptions $pqueue $null $wIn $hIn $excludeRe $nameRe4r $nameRe5r $mediaHint
  $extraNs = $parsed.ExtraNsDecl

  # Probe driver capabilities under Glossy media FIRST! (Epson L8050 hides 5x7 / 13x18 when userTicket is Epson Matte / A6)
  $glossyTicket = $null
  $topGlossy = if ($parsed.RankedMedia.Count -gt 0) { $parsed.RankedMedia[0].Name } else { 'psk:PhotographicHighGloss' }
  try {
    $gBase = if ($defClean) { $defClean } elseif ($userClean) { $userClean } else { $defPt }
    if ($gBase) {
      $gDelta = New-CleanDeltaTicket $extraNs $null $topGlossy $wantBL @() 1 $false $true
      $gvr = $pqueue.MergeAndValidatePrintTicket($gBase, $gDelta)
      if ($gvr -and $gvr.ValidatedPrintTicket) {
        $glossyTicket = $gvr.ValidatedPrintTicket
        $glossyParsed = Parse-CapXmlOptions $pqueue $glossyTicket $wIn $hIn $excludeRe $nameRe4r $nameRe5r $mediaHint
        if ($glossyParsed.ExtraNsDecl) { $extraNs = $glossyParsed.ExtraNsDecl }
        if ($glossyParsed.AllSizes.Count -gt 0) { $parsed.AllSizes = $glossyParsed.AllSizes }
        if ($glossyParsed.Sizes.Count -gt 0) {
          $seenSz = @{}
          $mergedSz = @()
          foreach ($s in @($glossyParsed.Sizes) + @($parsed.Sizes)) {
            if ($s -and $s.Name -and (-not $seenSz.ContainsKey($s.Name))) {
              $seenSz[$s.Name] = $true
              $mergedSz += $s
            }
          }
          $parsed.Sizes = @($mergedSz | Sort-Object Score | Select-Object -First 4)
        }
        if ($glossyParsed.RankedMedia.Count -gt 0) { $parsed.RankedMedia = $glossyParsed.RankedMedia }
        if ($glossyParsed.AllMedia.Count -gt 0) { $parsed.AllMedia = $glossyParsed.AllMedia }
        if ($glossyParsed.ExtraBLFeats.Count -gt 0) { $parsed.ExtraBLFeats = $glossyParsed.ExtraBLFeats }
      }
    }
  } catch {}

  $sizeCandidates = @($parsed.Sizes)
  if ($sizeCandidates.Count -eq 0) {
    $sizeCandidates = @($null)
  }

  $extraBLFeats = @($parsed.ExtraBLFeats)
  # Prioritaskan opsi Glossy asli dari XML driver (psk:PhotographicHighGloss, ns0000:EpsonPhotoPaperGlossy, psk:HighResolution, dll) SEBELUM $null agar tidak terikat Matte/Plain userTicket!
  $mediaCandidates = @()
  foreach ($m in $parsed.RankedMedia) {
    if ($m.Name -and ($mediaCandidates -notcontains $m.Name)) { $mediaCandidates += $m.Name }
  }
  if ($mediaCandidates -notcontains 'psk:PhotographicHighGloss') { $mediaCandidates += 'psk:PhotographicHighGloss' }
  if ($mediaCandidates -notcontains 'psk:PhotographicGlossy') { $mediaCandidates += 'psk:PhotographicGlossy' }
  $mediaCandidates += $null

  # Prioritaskan defClean / userClean (tanpa PageDevmodeSnapshot lama yang bisa menimpa XML!) sebelum userRaw
  $bases = @()
  if ($defClean) { $bases += [PSCustomObject]@{ Tag = 'defClean'; Ticket = $defClean } }
  if ($userClean) { $bases += [PSCustomObject]@{ Tag = 'userClean'; Ticket = $userClean } }
  if ($userPt) { $bases += [PSCustomObject]@{ Tag = 'userRaw'; Ticket = $userPt } }
  if ($bases.Count -eq 0 -and $defPt) { $bases += [PSCustomObject]@{ Tag = 'defRaw'; Ticket = $defPt } }

  $bestTicket = $null
  $bestEval = $null
  $bestStrat = ''
  $foundPerfect = $false

  foreach ($szObj in $sizeCandidates) {
    if ($foundPerfect) { break }
    $mIdx = 0
    foreach ($mtOpt in $mediaCandidates) {
      if ($foundPerfect) { break }
      $mIdx++
      if ($szObj -ne $sizeCandidates[0] -and $mIdx -gt 4) { break }
      foreach ($bItem in $bases) {
        if ($foundPerfect) { break }
        if ($mIdx -gt 3 -and $bItem.Tag -eq 'userRaw') { continue }
        try {
          $delta1 = New-CleanDeltaTicket $extraNs $szObj $mtOpt $wantBL $extraBLFeats $copies $highDpi $true
          $vr1 = $pqueue.MergeAndValidatePrintTicket($bItem.Ticket, $delta1)
          if ($vr1 -and $vr1.ValidatedPrintTicket) {
            $cand1 = $vr1.ValidatedPrintTicket
            $ev1 = Get-BorderlessScore $pqueue $cand1 $wIn $hIn $wantBL
            if ((-not $bestEval) -or ($ev1.Score -gt $bestEval.Score)) {
              $bestTicket = $cand1; $bestEval = $ev1; $bestStrat = "xml1/$($bItem.Tag)"
            }
            if ($ev1.PaperOk -and ((-not $wantBL) -or $ev1.TrueBorderless)) {
              $foundPerfect = $true
              break
            }
          }
        } catch {}

        # 2-step merge khusus driver Epson V3: set Size+Media dahulu -> hapus PageDevmodeSnapshot -> lalu aktifkan PageBorderless
        if ($wantBL -and ($bItem.Tag -ne 'userRaw')) {
          try {
            $deltaStep1 = New-CleanDeltaTicket $extraNs $szObj $mtOpt $false @() $copies $highDpi $true
            $vrS1 = $pqueue.MergeAndValidatePrintTicket($bItem.Ticket, $deltaStep1)
            if ($vrS1 -and $vrS1.ValidatedPrintTicket) {
              $midClean = Remove-DevmodeSnapshot $vrS1.ValidatedPrintTicket
              $deltaStep2 = New-CleanDeltaTicket $extraNs $null $null $true $extraBLFeats 0 $false $false
              $vrS2 = $pqueue.MergeAndValidatePrintTicket($midClean, $deltaStep2)
              if ($vrS2 -and $vrS2.ValidatedPrintTicket) {
                $cand2 = $vrS2.ValidatedPrintTicket
                $ev2 = Get-BorderlessScore $pqueue $cand2 $wIn $hIn $wantBL
                if ((-not $bestEval) -or ($ev2.Score -gt $bestEval.Score)) {
                  $bestTicket = $cand2; $bestEval = $ev2; $bestStrat = "xml2/$($bItem.Tag)"
                }
                if ($ev2.PaperOk -and $ev2.TrueBorderless) {
                  $foundPerfect = $true
                  break
                }
              }
            }
          } catch {}
        }
      }
    }
  }

  # Strategi C: .NET PageMediaSizeCapability (dari glossyTicket + default) & standar NorthAmerica4x6/5x7/Japan2LPhoto jika XML belum mencapai TrueBorderless
  if ((-not $bestEval) -or (-not $bestEval.PaperOk) -or ($wantBL -and (-not $bestEval.TrueBorderless))) {
    try {
      $capsList = @()
      if ($glossyTicket) { try { $capsList += $pqueue.GetPrintCapabilities($glossyTicket) } catch {} }
      try { $capsList += $pqueue.GetPrintCapabilities() } catch {}
      $dnSizes = @()
      foreach ($caps in $capsList) {
        if ($caps -and $caps.PageMediaSizeCapability) {
          foreach ($msz in $caps.PageMediaSizeCapability) {
            $n = [string]$msz.PageMediaSizeName
            if ($n -match $excludeRe) { continue }
            $tol = if ($want4r) { 10 } else { 15 }
            $okN = ($want5r -and ($n -match '5x7|2L|127x178|13x18')) -or ($want4r -and ($n -match '4x6|10x15|102x152'))
            $okD = ($msz.Width -gt 0 -and [math]::Abs($msz.Width - $wIn * 96) -le $tol -and [math]::Abs($msz.Height - $hIn * 96) -le $tol)
            if ($okN -or $okD) { $dnSizes += $msz }
          }
        }
      }
      if ($want4r) {
        try { $dnSizes += New-Object System.Printing.PageMediaSize([System.Printing.PageMediaSizeName]::NorthAmerica4x6) } catch {}
      }
      if ($want5r) {
        try { $dnSizes += New-Object System.Printing.PageMediaSize([System.Printing.PageMediaSizeName]::NorthAmerica5x7) } catch {}
        try { $dnSizes += New-Object System.Printing.PageMediaSize([System.Printing.PageMediaSizeName]::Japan2LPhoto) } catch {}
      }
      $baseDn = if ($glossyTicket) { Remove-DevmodeSnapshot $glossyTicket } elseif ($defClean) { $defClean } else { $pqueue.DefaultPrintTicket }
      foreach ($dnSz in $dnSizes) {
        if ($foundPerfect) { break }
        try {
          $pticket = $baseDn.Clone()
          $pticket.PageMediaSize = $dnSz
          try { $pticket.PageOrientation = [System.Printing.PageOrientation]::Portrait } catch {}
          if ($wantBL) { try { $pticket.PageBorderless = [System.Printing.PageBorderless]::Borderless } catch {} }
          if ($highDpi) { try { $pticket.OutputQuality = [System.Printing.OutputQuality]::High } catch {} }
          try { $pticket.CopyCount = $copies } catch {}
          $vrF = $pqueue.MergeAndValidatePrintTicket($baseDn, $pticket)
          $candF = if ($vrF -and $vrF.ValidatedPrintTicket) { $vrF.ValidatedPrintTicket } else { $pticket }
          $evF = Get-BorderlessScore $pqueue $candF $wIn $hIn $wantBL
          if ((-not $bestEval) -or ($evF.Score -gt $bestEval.Score)) {
            $bestTicket = $candF; $bestEval = $evF; $bestStrat = "dotnet/$($dnSz.PageMediaSizeName)"
          }
          if ($evF.PaperOk -and ((-not $wantBL) -or $evF.TrueBorderless)) {
            $foundPerfect = $true
            break
          }
        } catch {}
      }
    } catch {}
  }

  return @{
    Ticket = $bestTicket
    Eval = $bestEval
    Strategy = $bestStrat
    Parsed = $parsed
    ExcludeRe = $excludeRe
    NameRe4r = $nameRe4r
    NameRe5r = $nameRe5r
  }
}
`;

export const WIN_SCRIPT = WIN_TICKET_HELPER_PS + String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$wIn = [double]$env:PB_W_IN
$hIn = [double]$env:PB_H_IN
$borderless = ($env:PB_BORDERLESS -eq '1')
$highDpi = ($env:PB_HIGH -eq '1')
$mediaHint = [string]$env:PB_MEDIA_TYPE
$want5r = ([math]::Round($wIn) -eq 5 -and [math]::Round($hIn) -eq 7)
$want4r = ([math]::Round($wIn) -eq 4 -and [math]::Round($hIn) -eq 6)
$copies = [Math]::Max(1, [int]$env:PB_COPIES)
$excludeRe = if ($want5r) { 'envelope|amplop|disc|cd|dvd|roll|card\s*id|(?<![a-z])b6\b|jis|iso\s*b|statement|letter|legal|ledger|tabloid|executive|folio|isoa[456]\b|(?<![a-z])a[456]\b|hagaki|postcard|4\s*[x×\*]\s*6' } else { 'envelope|amplop|disc|cd|dvd|roll|card\s*id|(?<![a-z])b6\b|jis|statement|letter|legal|isoa[456]\b|(?<![a-z])a[456]\b|hagaki|postcard' }
$nameRe5r = '5\s*[x×\*]\s*7|13\s*[x×\*]\s*18|127\s*[x×\*]\s*178|130\s*[x×\*]\s*180|5r\b|(?<![a-z0-9])2l\b'
$nameRe4r = '4\s*[x×\*]\s*6|10\s*[x×\*]\s*15|100\s*[x×\*]\s*150|102\s*[x×\*]\s*152|4r\b|(?<![a-z0-9])kg\b'

$pqueue = $null
$validatedTicket = $null
$bestEval = $null
$bestStrat = ''
try {
  Add-Type -AssemblyName System.Printing, ReachFramework -ErrorAction Stop
  $pserver = New-Object System.Printing.LocalPrintServer
  $targetName = if ($env:PB_PRINTER) { $env:PB_PRINTER } else { (New-Object System.Drawing.Printing.PrintDocument).PrinterSettings.PrinterName }
  $pqueue = $pserver.GetPrintQueue($targetName)
  if ($pqueue) {
    $resolved = Resolve-MafazaPrintTicket $pqueue $wIn $hIn $borderless $mediaHint $copies $highDpi
    $validatedTicket = $resolved.Ticket
    $bestEval = $resolved.Eval
    $bestStrat = $resolved.Strategy
  }
} catch {}

# Verifikasi ketat bahwa driver benar-benar menerima ukuran kertas yang diminta (cegah 4R di ISOA6 dan 5R di ISOA4/4x6!)
$ticketPaperOk = $false
$ticketW = $wIn * 96.0
$ticketH = $hIn * 96.0
if ($bestEval -and $bestEval.PaperOk) {
  $ticketPaperOk = $true
  $ticketW = $bestEval.TicketW
  $ticketH = $bestEval.TicketH
}

# Jalur utama Windows 10/11 (STA): XPS DocumentWriter mengirimkan PrintTicket per-job TANPA mengubah/merusak UserPrintTicket Windows!
$xpsOk = $false
$xpsErr = ''
if ($pqueue -and $validatedTicket -and $ticketPaperOk -and ([System.Threading.Thread]::CurrentThread.GetApartmentState() -eq 'STA')) {
  try {
    Add-Type -AssemblyName PresentationCore, PresentationFramework, ReachFramework -ErrorAction Stop
    $imgBytes = [System.IO.File]::ReadAllBytes($env:PB_FILE)
    $imgMs = New-Object System.IO.MemoryStream
    $imgMs.Write($imgBytes, 0, $imgBytes.Length)
    $imgMs.Position = 0
    $bi = New-Object System.Windows.Media.Imaging.BitmapImage
    $bi.BeginInit()
    $bi.StreamSource = $imgMs
    $bi.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $bi.EndInit()
    $bi.Freeze()
    $imgMs.Dispose()

    $isLandscape = ($bi.PixelWidth -gt $bi.PixelHeight)
    $srcBmp = $bi
    if ($isLandscape) {
      $tb = New-Object System.Windows.Media.Imaging.TransformedBitmap($bi, (New-Object System.Windows.Media.RotateTransform(90)))
      $tb.Freeze()
      $srcBmp = $tb
    }

    $fp = New-Object System.Windows.Documents.FixedPage
    $fp.Width = $ticketW
    $fp.Height = $ticketH
    $fp.Background = [System.Windows.Media.Brushes]::White

    $wpfImg = New-Object System.Windows.Controls.Image
    $wpfImg.Source = $srcBmp
    $wpfImg.Width = $ticketW
    $wpfImg.Height = $ticketH
    $wpfImg.Stretch = [System.Windows.Media.Stretch]::Fill
    [void]$fp.Children.Add($wpfImg)
    $sz = New-Object System.Windows.Size($ticketW, $ticketH)
    $fp.Measure($sz)
    $fp.Arrange((New-Object System.Windows.Rect(0, 0, $ticketW, $ticketH)))
    $fp.UpdateLayout()

    $writer = [System.Printing.PrintQueue]::CreateXpsDocumentWriter($pqueue)
    $writer.Write($fp, $validatedTicket)
    $xpsOk = $true
    $pNameOut = if ($bestEval -and $bestEval.PaperName) { $bestEval.PaperName } else { [string]$validatedTicket.PageMediaSize.PageMediaSizeName }
    $blOut = if ($bestEval) { $bestEval.Borderless } else { '' }
    $mtOut = if ($bestEval) { $bestEval.MediaXml } else { '' }
    $iaOut = if ($bestEval) { $bestEval.ImgArea } else { '' }
    $tbOut = if ($bestEval -and $bestEval.TrueBorderless) { '1' } else { '0' }
    Write-Output "WIN_SPOOL_OK XPS paper=$pNameOut $([math]::Round($ticketW))x$([math]::Round($ticketH)) borderless=$blOut media=$mtOut imgArea=$iaOut trueBL=$tbOut strat=$bestStrat"
  } catch {
    $xpsErr = $_.Exception.Message
  }
}

if (-not $xpsOk) {
  $img = [System.Drawing.Image]::FromFile($env:PB_FILE)
  $origUserPt = $null
  $appliedTempPt = $false
  try {
    if ($pqueue -and $validatedTicket -and $bestEval -and $bestEval.PaperOk -and ((-not $borderless) -or $bestEval.TrueBorderless)) {
      try {
        if ($pqueue.UserPrintTicket) { $origUserPt = $pqueue.UserPrintTicket.Clone() }
        $pqueue.UserPrintTicket = $validatedTicket
        $pqueue.Commit()
        $appliedTempPt = $true
      } catch {}
    }

    $isLandscape = ($img.Width -gt $img.Height)
    $doc = New-Object System.Drawing.Printing.PrintDocument
    if ($env:PB_PRINTER) { $doc.PrinterSettings.PrinterName = $env:PB_PRINTER }
    if (-not $doc.PrinterSettings.IsValid) { throw "Printer tidak ditemukan: $($env:PB_PRINTER)" }
    $doc.PrinterSettings.Copies = [int16]$copies
    $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
    $doc.OriginAtMargins = $false
    $doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0,0,0,0)

    $normalPapers = @()
    $swappedPapers = @()
    foreach ($ps in $doc.PrinterSettings.PaperSizes) {
      if ($ps.PaperName -match $excludeRe) { continue }
      $okName4R = ($ps.PaperName -match $nameRe4r)
      $okName5R = ($ps.PaperName -match $nameRe5r)
      $okNormal = ([math]::Abs($ps.Width - $wIn * 100) -le 15) -and ([math]::Abs($ps.Height - $hIn * 100) -le 15)
      $okSwap   = ([math]::Abs($ps.Width - $hIn * 100) -le 15) -and ([math]::Abs($ps.Height - $wIn * 100) -le 15)
      if (($want4r -and $okName4R) -or ($want5r -and $okName5R) -or $okNormal) { $normalPapers += $ps }
      elseif ($okSwap) { $swappedPapers += $ps }
    }
    $matchingPapers = if ($normalPapers.Count -gt 0) { $normalPapers } else { $swappedPapers }

    $paper = $null
    if ($matchingPapers.Count -gt 0) {
      $paper = $matchingPapers | Sort-Object -Property @{ Expression = {
        $score = 0
        $n = [string]$_.PaperName
        if ($want5r -and ($n -match $nameRe5r)) { $score -= 200 }
        if ($want4r -and ($n -match $nameRe4r)) { $score -= 200 }
        if ($borderless -and ($n -match 'borderless|tanpa\s*tepi|no\s*margin|bleed|nmgn|full')) { $score -= 80 }
        $score += ([math]::Abs($_.Width - $wIn * 100) + [math]::Abs($_.Height - $hIn * 100))
        $score
      } } | Select-Object -First 1
    }
    if (-not $paper) { $paper = New-Object System.Drawing.Printing.PaperSize('MafazaCustom', [int]($wIn * 100), [int]($hIn * 100)) }
    $doc.PrinterSettings.DefaultPageSettings.PaperSize = $paper
    $doc.DefaultPageSettings.PaperSize = $paper

    $doc.PrinterSettings.DefaultPageSettings.Landscape = $isLandscape
    if ($isLandscape) { $doc.DefaultPageSettings.Landscape = $true } else { $doc.DefaultPageSettings.Landscape = $false }

    if ($highDpi) {
      try {
        foreach ($r in $doc.PrinterSettings.PrinterResolutions) {
          if ($r.Kind -eq [System.Drawing.Printing.PrinterResolutionKind]::High) {
            $doc.PrinterSettings.DefaultPageSettings.PrinterResolution = $r
            $doc.DefaultPageSettings.PrinterResolution = $r
            break
          }
        }
      } catch {}
    }

    $doc.add_QueryPageSettings({
      param($sender, $q)
      if ($paper) { $q.PageSettings.PaperSize = $paper }
      $q.PageSettings.Landscape = $isLandscape
      $q.PageSettings.Margins = New-Object System.Drawing.Printing.Margins(0,0,0,0)
    })

    $doc.add_PrintPage({
      param($sender, $e)
      $g = $e.Graphics
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality

      # Kompensasi HardMarginX/Y agar pusat cetak tetap tepat di tengah fisik kertas (terutama 5R saat driver non-borderless)
      $pw = [single]$e.PageBounds.Width
      $ph = [single]$e.PageBounds.Height
      $mx = [single]$e.PageSettings.HardMarginX
      $my = [single]$e.PageSettings.HardMarginY
      $imgAspect = [single]$img.Width / [single][Math]::Max(1, $img.Height)
      $pageAspect = $pw / [single][Math]::Max(1, $ph)
      $destW = $pw; $destH = $ph
      if ([Math]::Abs($imgAspect - $pageAspect) -gt 0.015) {
        $ratio = [Math]::Min($pw / $img.Width, $ph / $img.Height)
        $destW = [single]($img.Width * $ratio)
        $destH = [single]($img.Height * $ratio)
      }
      $destX = [single](($pw - $destW) / 2 - $mx)
      $destY = [single](($ph - $destH) / 2 - $my)
      $srcRect = New-Object System.Drawing.Rectangle(0, 0, $img.Width, $img.Height)
      $destRect = New-Object System.Drawing.RectangleF($destX, $destY, $destW, $destH)
      $g.DrawImage($img, $destRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
      $e.HasMorePages = $false
    })
    $doc.Print()
    Write-Output "WIN_SPOOL_OK GDI $($paper.PaperName) xpsErr=$xpsErr"
  } finally {
    if ($appliedTempPt -and $origUserPt -and $pqueue) {
      try { $pqueue.UserPrintTicket = $origUserPt; $pqueue.Commit() } catch {}
    }
    $img.Dispose()
  }
}
`;

const WIN_INSPECT_SCRIPT = WIN_TICKET_HELPER_PS + String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Printing, ReachFramework
$pserver = New-Object System.Printing.LocalPrintServer
$targetName = if ($env:PB_PRINTER) { $env:PB_PRINTER } else { (New-Object System.Drawing.Printing.PrintDocument).PrinterSettings.PrinterName }
$pqueue = $pserver.GetPrintQueue($targetName)
$uPt = $pqueue.UserPrintTicket
$dPt = $pqueue.DefaultPrintTicket

$r4 = Resolve-MafazaPrintTicket $pqueue 4 6 $true 'epson-premium-glossy' 1 $false
$r5 = Resolve-MafazaPrintTicket $pqueue 5 7 $true 'epson-premium-glossy' 1 $false

$e4 = $r4.Eval
$e5 = $r5.Eval
$test4R = @{
  strategy = $r4.Strategy
  paperOk = $(if ($e4) { $e4.PaperOk } else { $false })
  paper = $(if ($e4) { $e4.PaperName } else { '' })
  media = $(if ($e4) { $e4.MediaXml } else { '' })
  borderless = $(if ($e4) { $e4.Borderless } else { '' })
  imgArea = $(if ($e4) { $e4.ImgArea } else { '' })
  trueBL = $(if ($e4) { $e4.TrueBorderless } else { $false })
}
$test5R = @{
  strategy = $r5.Strategy
  paperOk = $(if ($e5) { $e5.PaperOk } else { $false })
  paper = $(if ($e5) { $e5.PaperName } else { '' })
  media = $(if ($e5) { $e5.MediaXml } else { '' })
  borderless = $(if ($e5) { $e5.Borderless } else { '' })
  imgArea = $(if ($e5) { $e5.ImgArea } else { '' })
  trueBL = $(if ($e5) { $e5.TrueBorderless } else { $false })
}
$out = [PSCustomObject]@{
  printer = $targetName
  userTicket = @{
    size = Get-TicketFeatureOpt $uPt 'PageMediaSize'
    media = Get-TicketFeatureOpt $uPt 'PageMediaType'
    borderless = Get-TicketFeatureOpt $uPt 'PageBorderless'
  }
  defaultTicket = @{
    size = Get-TicketFeatureOpt $dPt 'PageMediaSize'
    media = Get-TicketFeatureOpt $dPt 'PageMediaType'
    borderless = Get-TicketFeatureOpt $dPt 'PageBorderless'
  }
  sizes4R = @($r4.Parsed.Sizes | ForEach-Object { @{ name = $_.Name; display = $_.DisplayName; wUm = $_.WUm; hUm = $_.HUm } })
  sizes5R = @($r5.Parsed.Sizes | ForEach-Object { @{ name = $_.Name; display = $_.DisplayName; wUm = $_.WUm; hUm = $_.HUm } })
  allSizes = @($r5.Parsed.AllSizes | ForEach-Object { @{ name = $_.Name; display = $_.DisplayName; wUm = $_.WUm; hUm = $_.HUm } })
  mediaTypes = @($r4.Parsed.AllMedia | ForEach-Object { @{ name = $_.Name; display = $_.DisplayName; constrained = $_.Constrained; skip = $_.Skip } })
  borderlessFeatures = @($r4.Parsed.ExtraBLFeats | ForEach-Object { @{ feature = $_.Feature; option = $_.Option; display = $_.DisplayName } })
  test4R = $test4R
  test5R = $test5R
}
$out | ConvertTo-Json -Depth 6 -Compress
`;

async function inspectWindowsPrinter(printerName = '') {
  if (PLATFORM !== 'win32') {
    return { ok: true, platform: PLATFORM, version: AGENT_VERSION, note: 'XML PrintTicket inspection hanya berlaku di Windows', lastPrint: lastPrintDiagnostic };
  }
  const scriptPath = path.join(os.tmpdir(), `mafaza_inspect_${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, '\ufeff' + WIN_INSPECT_SCRIPT, 'utf8');
  try {
    const { stdout } = await run('powershell', ['-Sta', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      timeout: 25000,
      env: { ...process.env, PB_PRINTER: printerName || '' }
    });
    const parsed = JSON.parse(stdout.trim());
    return { ok: true, version: AGENT_VERSION, ...parsed, lastPrint: lastPrintDiagnostic };
  } finally {
    fs.unlink(scriptPath, () => {});
  }
}

async function printWindows(file, job, printer) {
  const o = job.options;
  const safeId = String(job.id || Date.now()).replace(/[^A-Za-z0-9_-]/g, '');
  const scriptPath = path.join(os.tmpdir(), `mafaza_print_${safeId}.ps1`);
  fs.writeFileSync(scriptPath, '\ufeff' + WIN_SCRIPT, 'utf8');
  log(`   PowerShell print -> ${printer.name} | ${o.paperWidthIn}x${o.paperHeightIn}in | borderless=${o.borderless} | copies=${job.copies}`);
  if (DRY_RUN) {
    fs.unlink(scriptPath, () => {});
    return { spoolerId: 'DRY-RUN', notes: [] };
  }

  try {
    const { stdout } = await run('powershell', ['-Sta', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      timeout: 90000,
      env: {
        ...process.env,
        PB_FILE: file,
        PB_PRINTER: printer.name,
        PB_COPIES: String(job.copies || 1),
        PB_W_IN: String(o.paperWidthIn),
        PB_H_IN: String(o.paperHeightIn),
        PB_BORDERLESS: o.borderless ? '1' : '0',
        PB_HIGH: o.highDpi ? '1' : '0',
        PB_MEDIA_TYPE: String(o.mediaType || 'photographic-glossy')
      }
    });
    if (!/WIN_SPOOL_OK/.test(stdout)) throw new Error('Windows spooler tidak mengonfirmasi cetak');
    const infoLine = stdout.split(/\r?\n/).find((l) => l.includes('WIN_SPOOL_OK'));
    if (infoLine) {
      log(`   ↳ ${infoLine.trim()}`);
      lastPrintDiagnostic = {
        at: new Date().toISOString(),
        printer: printer.name,
        requested: `${o.paperWidthIn}x${o.paperHeightIn}in`,
        borderlessRequested: Boolean(o.borderless),
        result: infoLine.trim()
      };
    }
    return { spoolerId: null, notes: infoLine ? [infoLine.trim()] : [] };
  } finally {
    fs.unlink(scriptPath, () => {});
  }
}

// ---------------------------------------------------------------------------
// Komunikasi dengan server
// ---------------------------------------------------------------------------
async function api(pathname, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const res = await fetch(`${CONFIG.server}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-agent-key': CONFIG.key },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (res.status === 401) throw new Error('Kunci Print Agent ditolak server. Unduh ulang aplikasi dari menu Printer.');
  if (!res.ok) throw new Error(`Server membalas ${res.status}`);
  return res;
}

async function downloadSheet(job) {
  const res = await api(`/api/print-jobs/${job.id}/sheet?format=jpg`, { timeoutMs: 30000 });
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('svg')) {
    throw new Error('Format SVG tidak didukung untuk print langsung; gunakan PNG/JPEG');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = contentType.includes('jpeg') || contentType.includes('jpg') ? 'jpg' : 'png';
  const file = path.join(os.tmpdir(), `mafaza_agent_${job.id}.${ext}`);
  fs.writeFileSync(file, buf);
  return file;
}

// Antrean FIFO OS print: menjamin cetak Kiosk lokal (19899) & Print Agent server tidak pernah tabrakan di driver printer
let printMutexChain = Promise.resolve();
function enqueueOsPrint(fn) {
  const next = printMutexChain.then(fn, fn);
  printMutexChain = next.catch(() => {});
  return next;
}

let printersCache = [];
let lastPrinterScan = 0;
let lastPrintersHash = '';
let printersNeedSend = true;
let scanningPrinters = false;
let busy = false;
let pollTimer = null;
let lastError = '';

function refreshPrintersInBackground() {
  if (scanningPrinters) return;
  scanningPrinters = true;
  listPrinters()
    .then((fresh) => {
      if (Array.isArray(fresh) && fresh.length > 0) {
        printersCache = fresh;
        const nextHash = JSON.stringify(printersCache.map(p => [p.id, p.status, p.isDefault]));
        if (nextHash !== lastPrintersHash) {
          lastPrintersHash = nextHash;
          printersNeedSend = true;
        }
      }
      lastPrinterScan = Date.now();
    })
    .catch(() => {})
    .finally(() => { scanningPrinters = false; });
}

async function handleJob(job) {
  const o = job.options || {};
  log(`🖨️  Job ${job.id} | ${job.copies} lembar | kertas ${o.paperSize || '-'} | printer "${o.printerName || '-'}"`);
  let file = null;
  try {
    file = await downloadSheet(job);
    const printer = resolvePrinter(printersCache, o);
    if (!printer) throw new Error('Tidak ada printer terpasang di komputer ini');
    log(`   Printer terpilih: ${printer.name}`);

    const result = await enqueueOsPrint(() => (
      PLATFORM === 'win32'
        ? printWindows(file, job, printer)
        : printUnix(file, job, printer)
    ));

    await api(`/api/print-agent/jobs/${job.id}/result`, { method: 'POST', body: { ok: true, spoolerId: result.spoolerId } });
    log(`   ✅ Terkirim ke printer ${result.notes && result.notes.length ? '(' + result.notes.join(', ') + ')' : ''}`);
  } catch (err) {
    const detail = (err.stderr ? String(err.stderr).trim() + ' ' : '') + err.message;
    log(`   ❌ Gagal: ${detail}`);
    try {
      await api(`/api/print-agent/jobs/${job.id}/result`, { method: 'POST', body: { ok: false, error: detail } });
    } catch (e) {}
  } finally {
    if (file) fs.unlink(file, () => {});
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  let processedJobsCount = 0;
  try {
    const hadReadyPhysical = getReadyPhysicalPrinters(printersCache).length > 0;
    const scanIntervalMs = hadReadyPhysical ? 120000 : 15000;
    if (!printersCache.length) {
      printersCache = await listPrinters();
      lastPrinterScan = Date.now();
    } else if (Date.now() - lastPrinterScan > scanIntervalMs) {
      refreshPrintersInBackground();
    }
    const readyPhysical = getReadyPhysicalPrinters(printersCache);
    const canClaim = readyPhysical.length > 0;
    const physicalPrinters = printersCache.filter((p) => !isVirtualPrinter(p));
    const printersPayload = printersNeedSend ? physicalPrinters : undefined;
    const res = await api('/api/print-agent/poll', {
      method: 'POST',
      body: {
        host: os.hostname(),
        platform: PLATFORM,
        printers: printersPayload,
        canClaim,
        eventId: CONFIG.eventId || null,
        station: CONFIG.station || null,
        acceptUnassigned: Boolean(CONFIG.acceptUnassigned)
      }
    });
    if (printersPayload) printersNeedSend = false;
    if (lastError) {
      log('🟢 Terhubung kembali ke server.');
      lastError = '';
    }
    const { jobs } = await res.json();
    const list = jobs || [];
    processedJobsCount = list.length;
    for (const job of list) await handleJob(job);
  } catch (err) {
    if (err.message !== lastError) {
      log(`⚠️  ${err.message}`);
      lastError = err.message;
    }
  } finally {
    busy = false;
    if (processedJobsCount > 0 && !pollTimer) {
      pollTimer = setTimeout(() => { pollTimer = null; tick(); }, 150);
    }
  }
}

function detectLocalImageOrientation(buf) {
  try {
    if (!buf || buf.length < 24) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w > 0 && h > 0) return w > h ? 'landscape' : 'portrait';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) { off++; continue; }
        const marker = buf[off + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker >= 0xc0 && marker <= 0xc3) {
          const h = buf.readUInt16BE(off + 5);
          const w = buf.readUInt16BE(off + 7);
          if (w > 0 && h > 0) return w > h ? 'landscape' : 'portrait';
          break;
        }
        if (off + 4 > buf.length) break;
        const len = buf.readUInt16BE(off + 2);
        if (len < 2) break;
        off += 2 + len;
      }
    }
  } catch (e) {}
  return null;
}

async function executeLocalPrintJob(payload) {
  if (!printersCache.length) {
    printersCache = await listPrinters();
    lastPrinterScan = Date.now();
  }
  const rawPaper = String(payload.paperSize || '4x6');
  const paperWidthIn = Number(payload.paperWidthIn) || (rawPaper === '5x7' ? 5 : (rawPaper === '6x8' ? 6 : (rawPaper === 'A4' ? 8.27 : 4)));
  const paperHeightIn = Number(payload.paperHeightIn) || (rawPaper === '5x7' ? 7 : (rawPaper === '6x8' ? 8 : (rawPaper === 'A4' ? 11.69 : 6)));

  const dataUrl = String(payload.imageDataUrl || '');
  const m = dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
  if (!m) throw new Error('Format gambar print lokal tidak valid');
  const ext = m[1].toLowerCase() === 'png' ? 'png' : 'jpg';
  const imgBuf = Buffer.from(m[2], 'base64');
  const detectedOrient = detectLocalImageOrientation(imgBuf);

  const job = {
    id: `local_${Date.now()}`,
    copies: Math.max(1, Math.min(20, parseInt(payload.copies, 10) || 1)),
    options: {
      printerName: payload.printerName || '',
      driverName: payload.driverName || '',
      paperSize: rawPaper,
      paperWidthIn,
      paperHeightIn,
      orientation: detectedOrient || payload.orientation || 'portrait',
      mediaType: payload.mediaType || 'photographic-glossy',
      borderless: payload.borderless !== false,
      highDpi: payload.highDpi !== false
    }
  };
  let printer = resolvePrinter(printersCache, job.options);
  if (!printer || printer.status === 'offline') {
    // Re-scan cepat jika printer baru saja dicolok saat mode offline / server down
    try {
      const fresh = await listPrinters();
      if (Array.isArray(fresh) && fresh.length > 0) {
        printersCache = fresh;
        lastPrinterScan = Date.now();
        printer = resolvePrinter(printersCache, job.options) || printer;
      }
    } catch (e) {}
  }
  if (!printer) throw new Error('Tidak ada printer terpasang di laptop ini');

  const file = path.join(os.tmpdir(), `mafaza_local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`);
  fs.writeFileSync(file, imgBuf);
  log(`🔌 [LOCAL PRINT] ${job.copies}× ${rawPaper} (${job.options.orientation}) -> "${printer.name}"`);

  // Masukkan ke antrean FIFO OS print secara non-blocking agar browser Admin & Kiosk langsung merespons <30ms tanpa blokir klik berikutnya
  enqueueOsPrint(async () => {
    try {
      const result = PLATFORM === 'win32'
        ? await printWindows(file, job, printer)
        : await printUnix(file, job, printer);
      log(`   ✅ [LOCAL PRINT] Sukses ke ${printer.name}${result.notes && result.notes.length ? ' (' + result.notes.join(', ') + ')' : ''}`);
    } catch (err) {
      log(`   ❌ [LOCAL PRINT] Gagal ke ${printer.name}: ${err.message}`);
    } finally {
      fs.unlink(file, () => {});
    }
  });

  return { ok: true, queued: true, printerName: printer.name };
}

function startLocalPrintBridge() {
  const localPort = Number(process.env.PB_LOCAL_PORT || 19899);
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url.startsWith('/status')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        version: AGENT_VERSION,
        localPrint: true,
        localReady: true,
        serverConnected: !lastError && Boolean(CONFIG.server),
        host: os.hostname(),
        platform: PLATFORM,
        eventId: CONFIG.eventId || null,
        eventName: CONFIG.eventName || null,
        station: CONFIG.station || null,
        stationLabel: CONFIG.stationLabel || null,
        acceptUnassigned: Boolean(CONFIG.acceptUnassigned),
        supportsStationSwitch: true,
        printers: printersCache,
        lastPrint: lastPrintDiagnostic,
        recentLogs: recentLogs.slice(-15)
      }, null, 2));
      return;
    }

    if (req.method === 'GET' && req.url.startsWith('/inspect')) {
      const u = new URL(req.url, `http://127.0.0.1:${localPort}`);
      const pName = u.searchParams.get('printer') || (resolvePrinter(printersCache, {})?.name || '');
      inspectWindowsPrinter(pName)
        .then((info) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(info, null, 2));
        })
        .catch((err) => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, version: AGENT_VERSION, error: err.message }));
        });
      return;
    }

    if (req.method === 'POST' && req.url.startsWith('/station')) {
      const chunks = [];
      req.on('data', (c) => { if (chunks.length < 16) chunks.push(c); });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const updated = saveStationConfig(body);
          log(`🎛️ [STATION] Disetel via Admin -> ${updated.station ? `${updated.stationLabel} (${updated.station})${updated.acceptUnassigned ? ' + Terima Kiosk Booth' : ''}` : 'Mode Normal (Kiosk & Event Reguler)'}`);
          setTimeout(() => { if (!busy && CONFIG.server && CONFIG.key) tick(); }, 100);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ...updated }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    if (req.method === 'POST' && req.url.startsWith('/print')) {
      const chunks = [];
      let totalBytes = 0;
      let tooLarge = false;
      req.on('error', () => {
        if (!res.writableEnded) { res.writeHead(400); res.end(); }
      });
      req.on('data', (c) => {
        if (tooLarge) return;
        totalBytes += c.length;
        if (totalBytes > 45 * 1024 * 1024) {
          tooLarge = true;
          chunks.length = 0;
          if (!res.headersSent) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Payload print terlalu besar (maks 45 MB)' }));
          }
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', async () => {
        if (tooLarge) return;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const result = await executeLocalPrintJob(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  server.on('error', (err) => {
    log(`⚠️  Port Print Lokal 127.0.0.1:${localPort} tidak tersedia: ${err.message}`);
  });
  server.listen(localPort, '127.0.0.1', () => {
    log(`🔌 Bridge Print Lokal aktif di http://127.0.0.1:${localPort} (cetak langsung tanpa internet)`);
  });
}

async function main() {
  const localOnly = process.argv.includes('--local') || process.env.PB_LOCAL_ONLY === '1' || CONFIG.localOnly;
  if (!localOnly && (!CONFIG.server || !CONFIG.key)) {
    console.error('Konfigurasi belum lengkap. Isi config.json (server & key) atau unduh Print Agent dari menu Printer di dashboard admin.');
    process.exit(1);
  }
  console.log('==============================================================');
  console.log(' MAFAZA PRINT AGENT');
  console.log(` Server  : ${CONFIG.server || '(Mode Lokal Saja)'}`);
  console.log(` Event   : ${CONFIG.eventName || CONFIG.eventId || '(Event Aktif Utama)'}`);
  if (CONFIG.station) {
    console.log(` Stasiun : ${CONFIG.stationLabel || CONFIG.station} (${CONFIG.station})${CONFIG.acceptUnassigned ? ' + Terima Kiosk Booth' : ''}`);
  }
  console.log(` Sistem  : ${PLATFORM} (${os.hostname()})${DRY_RUN ? '  [MODE UJI - TANPA CETAK]' : ''}`);
  console.log(' Biarkan jendela ini tetap terbuka agar cetak otomatis berjalan.');
  console.log('==============================================================');
  printersCache = await listPrinters();
  lastPrinterScan = Date.now();
  const readyPhysical = getReadyPhysicalPrinters(printersCache);
  log(`Printer fisik siap: ${readyPhysical.length ? readyPhysical.map((p) => p.name + (p.isDefault ? ' (default)' : '')).join(', ') : 'tidak ada (mode standby aman — tidak mengambil antrean printer laptop lain)'}`);

  startLocalPrintBridge();
  if (!localOnly && CONFIG.server && CONFIG.key) {
    await tick();
    setInterval(tick, Math.max(1000, CONFIG.intervalMs));
    // Heartbeat ringan saat agent sedang sibuk mencetak batch agar status di VPS tetap online
    setInterval(() => {
      if (!busy) return;
      api('/api/print-agent/poll', {
        method: 'POST',
        body: { host: os.hostname(), platform: PLATFORM, canClaim: false, eventId: CONFIG.eventId || null, station: CONFIG.station || null, acceptUnassigned: Boolean(CONFIG.acceptUnassigned) },
        timeoutMs: 8000
      }).catch(() => {});
    }, 15000);
  }
}

const isDirectEntry = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isDirectEntry) {
  main();
}
