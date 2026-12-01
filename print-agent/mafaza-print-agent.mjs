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
    intervalMs: Number(process.env.PB_INTERVAL_MS || cfg.intervalMs || 2000)
  };
}

const CONFIG = loadConfig();
const DRY_RUN = process.env.PB_DRY_RUN === '1';
const PLATFORM = os.platform();

function log(...args) {
  console.log(`[${new Date().toLocaleTimeString('id-ID')}]`, ...args);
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
// Windows (System.Drawing.Printing)
// ---------------------------------------------------------------------------
const WIN_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($env:PB_FILE)
try {
  $doc = New-Object System.Drawing.Printing.PrintDocument
  if ($env:PB_PRINTER) { $doc.PrinterSettings.PrinterName = $env:PB_PRINTER }
  if (-not $doc.PrinterSettings.IsValid) { throw "Printer tidak ditemukan: $($env:PB_PRINTER)" }
  $doc.PrinterSettings.Copies = [int16]$env:PB_COPIES
  $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
  $doc.OriginAtMargins = $false
  $doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0,0,0,0)

  $wIn = [double]$env:PB_W_IN
  $hIn = [double]$env:PB_H_IN
  $borderless = ($env:PB_BORDERLESS -eq '1')
  $want5r = ([math]::Round($wIn) -eq 5 -and [math]::Round($hIn) -eq 7)
  $want4r = ([math]::Round($wIn) -eq 4 -and [math]::Round($hIn) -eq 6)
  $isLandscape = ($img.Width -gt $img.Height)
  $copies = [Math]::Max(1, [int]$env:PB_COPIES)
  $excludeRe = if ($want5r) { 'envelope|amplop|disc|cd|dvd|roll|card\s*id|b6|jis|iso\s*b|statement|letter|legal|ledger|tabloid|executive|folio|a4|a5|a6|hagaki|4\s*[x×\*]\s*6' } else { 'envelope|amplop|disc|cd|dvd|roll|card\s*id|b6|jis|statement|letter|legal|a4|a5|hagaki' }
  $nameRe5r = '5\s*[x×\*]\s*7|13\s*[x×\*]\s*18|127\s*[x×\*]\s*178|130\s*[x×\*]\s*180|5r\b|(?<![a-z0-9])2l\b'
  $nameRe4r = '4\s*[x×\*]\s*6|10\s*[x×\*]\s*15|100\s*[x×\*]\s*150|102\s*[x×\*]\s*152|4r\b|(?<![a-z0-9])kg\b'

  # Sinkronisasi PrintTicket via System.Printing (per-properti aman, tidak batal bila driver menolak salah satu opsi)
  $pqueue = $null
  $validatedTicket = $null
  try {
    Add-Type -AssemblyName System.Printing -ErrorAction SilentlyContinue
    $pserver = New-Object System.Printing.LocalPrintServer
    $targetName = if ($env:PB_PRINTER) { $env:PB_PRINTER } else { (New-Object System.Drawing.Printing.PrintDocument).PrinterSettings.PrinterName }
    $pqueue = $pserver.GetPrintQueue($targetName)
    if ($pqueue) {
      $pticket = $null
      try { if ($pqueue.UserPrintTicket) { $pticket = $pqueue.UserPrintTicket.Clone() } } catch {}
      if (-not $pticket) { try { $pticket = $pqueue.DefaultPrintTicket.Clone() } catch {} }
      $caps = $null
      try { $caps = $pqueue.GetPrintCapabilities() } catch {}
      if ($pticket) {
        if ($caps -and $caps.PageMediaSizeCapability) {
          $capMatch = $caps.PageMediaSizeCapability | Where-Object {
            $n = [string]$_.PageMediaSizeName
            if ($n -match $excludeRe) { return $false }
            ($want5r -and ($n -match '5x7|2L|127x178|13x18')) -or
            ($want4r -and ($n -match '4x6|10x15|102x152')) -or
            ($_.Width -gt 0 -and [math]::Abs($_.Width - $wIn * 96) -le 12 -and [math]::Abs($_.Height - $hIn * 96) -le 12)
          } | Sort-Object -Property @{ Expression = {
            $n = [string]$_.PageMediaSizeName
            $score = 0
            if ($want5r -and ($n -match '5x7|2L|127x178|13x18')) { $score -= 100 }
            if ($want4r -and ($n -match '4x6|10x15|102x152')) { $score -= 100 }
            if ($n -match 'borderless|full|nmgn') { $score -= 50 }
            if ($_.Width -gt 0) { $score += ([math]::Abs($_.Width - $wIn * 96) + [math]::Abs($_.Height - $hIn * 96)) }
            $score
          } } | Select-Object -First 1
          if ($capMatch) { try { $pticket.PageMediaSize = $capMatch } catch {} }
        }
        # Selalu gunakan Portrait di PrintTicket XPS & rotasi bitmap lanskap 90° agar anti double-rotate di driver Epson
        try { $pticket.PageOrientation = [System.Printing.PageOrientation]::Portrait } catch {}
        # Driver Epson menolak Borderless jika PageMediaType masih PlainPaper — pasang Photo/Glossy lebih dulu saat borderless aktif (walau highDpi=false)
        $mediaHint = [string]$env:PB_MEDIA_TYPE
        if ($borderless -or ($mediaHint -match 'glossy|photo|luster|satin|matte')) {
          $setMediaOk = $false
          if ($caps -and $caps.PageMediaTypeCapability) {
            try {
              $wantMatte = ($mediaHint -match 'matte')
              $mtMatch = $caps.PageMediaTypeCapability | Where-Object {
                if ($wantMatte) { [string]$_ -match 'Matte|Photo' } else { [string]$_ -match 'Glossy|Photo' }
              } | Select-Object -First 1
              if ($mtMatch) { $pticket.PageMediaType = $mtMatch; $setMediaOk = $true }
            } catch {}
          }
          if (-not $setMediaOk) {
            try { $pticket.PageMediaType = [System.Printing.PageMediaType]::PhotographicGlossy } catch {
              try { $pticket.PageMediaType = [System.Printing.PageMediaType]::Photographic } catch {}
            }
          }
        }
        if ($borderless) {
          try { $pticket.PageBorderless = [System.Printing.PageBorderless]::Borderless } catch {}
        }
        if ($env:PB_HIGH -eq '1') {
          try { $pticket.OutputQuality = [System.Printing.OutputQuality]::High } catch {}
        }
        try { $pticket.CopyCount = $copies } catch {}
        try {
          $vr = $pqueue.MergeAndValidatePrintTicket($pqueue.DefaultPrintTicket, $pticket)
          if ($vr -and $vr.ValidatedPrintTicket) { $validatedTicket = $vr.ValidatedPrintTicket }
        } catch {
          $validatedTicket = $pticket
        }
        try {
          $pqueue.UserPrintTicket = if ($validatedTicket) { $validatedTicket } else { $pticket }
          $pqueue.Commit()
        } catch {}
      }
    }
  } catch {}

  # Verifikasi ketat bahwa driver benar-benar menerima ukuran kertas yang diminta (cegah 5R dicetak di tiket 4x6!)
  $ticketPaperOk = $false
  $ticketW = $wIn * 96.0
  $ticketH = $hIn * 96.0
  if ($validatedTicket -and $validatedTicket.PageMediaSize -and $validatedTicket.PageMediaSize.Width -gt 0 -and $validatedTicket.PageMediaSize.Height -gt 0) {
    $tw = [double]$validatedTicket.PageMediaSize.Width
    $th = [double]$validatedTicket.PageMediaSize.Height
    if (([math]::Abs($tw - $wIn * 96.0) -le 20) -and ([math]::Abs($th - $hIn * 96.0) -le 20)) {
      $ticketPaperOk = $true
      $ticketW = $tw
      $ticketH = $th
    }
  }

  # Jalur utama Windows 10/11 (STA): XPS DocumentWriter mengirimkan PrintTicket 5R + Borderless langsung per-job ke driver
  $xpsOk = $false
  if ($pqueue -and $validatedTicket -and $ticketPaperOk -and ([System.Threading.Thread]::CurrentThread.GetApartmentState() -eq 'STA')) {
    try {
      Add-Type -AssemblyName PresentationCore, PresentationFramework, ReachFramework -ErrorAction Stop
      $bi = New-Object System.Windows.Media.Imaging.BitmapImage
      $bi.BeginInit()
      $bi.UriSource = New-Object System.Uri($env:PB_FILE)
      $bi.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
      $bi.EndInit()
      $bi.Freeze()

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
      Write-Output "WIN_SPOOL_OK XPS paper=$($validatedTicket.PageMediaSize.PageMediaSizeName) $([math]::Round($ticketW))x$([math]::Round($ticketH))"
    } catch {}
  }

  if (-not $xpsOk) {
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

    if ($env:PB_HIGH -eq '1') {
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
    Write-Output "WIN_SPOOL_OK GDI $($paper.PaperName)"
  }
} finally {
  $img.Dispose()
}
`;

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
    if (infoLine) log(`   ↳ ${infoLine.trim()}`);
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
      body: { host: os.hostname(), platform: PLATFORM, printers: printersPayload, canClaim }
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
  const printer = resolvePrinter(printersCache, job.options);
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
        localPrint: true,
        host: os.hostname(),
        platform: PLATFORM,
        printers: printersCache
      }));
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
  const localOnly = process.argv.includes('--local') || process.env.PB_LOCAL_ONLY === '1';
  if (!localOnly && (!CONFIG.server || !CONFIG.key)) {
    console.error('Konfigurasi belum lengkap. Isi config.json (server & key) atau unduh Print Agent dari menu Printer di dashboard admin.');
    process.exit(1);
  }
  console.log('==============================================================');
  console.log(' MAFAZA PRINT AGENT');
  console.log(` Server  : ${CONFIG.server || '(Mode Lokal Saja)'}`);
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
        body: { host: os.hostname(), platform: PLATFORM, canClaim: false },
        timeoutMs: 8000
      }).catch(() => {});
    }, 15000);
  }
}

const isDirectEntry = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isDirectEntry) {
  main();
}
