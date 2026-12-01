import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execSync, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import QRCode from 'qrcode';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const icnsPath = path.join(__dirname, '../../public/assets/icons/AppIcon.icns');

// Precompute CRC32 table for pure-JS ZIP archive creation
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Creates a standard ZIP archive Buffer in memory with Unix permissions support
 * so macOS .app bundles and .command scripts retain +x executable bit after unzipping.
 */
export function createZipArchive(entries, options = {}) {
  const allowDeflate = options.storeOnly !== true;
  const localHeaders = [];
  const centralHeaders = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(String(entry.content || ''), 'utf8');

    const crc = crc32(rawData);
    let dataBuf = rawData;
    let method = 0;
    if (allowDeflate) {
      const compressed = zlib.deflateRawSync(rawData);
      if (compressed.length < rawData.length) {
        dataBuf = compressed;
        method = 8;
      }
    }

    // Local file header (30 bytes + filename)
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0); // signature
    lh.writeUInt16LE(20, 4);         // version needed (2.0)
    lh.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    lh.writeUInt16LE(method, 8);     // compression method
    lh.writeUInt16LE(0x4000, 10);    // mod time
    lh.writeUInt16LE(0x5554, 12);    // mod date
    lh.writeUInt32LE(crc, 14);       // crc32
    lh.writeUInt32LE(dataBuf.length, 18); // compressed size
    lh.writeUInt32LE(rawData.length, 22); // uncompressed size
    lh.writeUInt16LE(nameBuf.length, 26); // file name length
    lh.writeUInt16LE(0, 28);         // extra field length
    nameBuf.copy(lh, 30);

    localHeaders.push(lh, dataBuf);

    // Central directory header (46 bytes + filename)
    const ch = Buffer.alloc(46 + nameBuf.length);
    const mode = entry.executable ? 0o100755 : 0o100644;
    ch.writeUInt32LE(0x02014b50, 0); // signature
    ch.writeUInt16LE((3 << 8) | 20, 4); // version made by: Unix (3), v2.0
    ch.writeUInt16LE(20, 6);         // version needed
    ch.writeUInt16LE(0x0800, 8);     // UTF-8 flag
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0x4000, 12);
    ch.writeUInt16LE(0x5554, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(dataBuf.length, 20);
    ch.writeUInt32LE(rawData.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);         // extra len
    ch.writeUInt16LE(0, 32);         // comment len
    ch.writeUInt16LE(0, 34);         // disk number
    ch.writeUInt16LE(0, 36);         // internal attrs
    ch.writeUInt32LE((mode << 16) >>> 0, 38); // external attrs (Unix mode)
    ch.writeUInt32LE(offset, 42);    // relative offset of local header
    nameBuf.copy(ch, 46);

    centralHeaders.push(ch);
    offset += lh.length + dataBuf.length;
  }

  const centralSize = centralHeaders.reduce((acc, b) => acc + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

export function getLanAddresses(port = 3000) {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ interface: name, ip: net.address, url: `http://${net.address}:${port}` });
      }
    }
  }
  return ips;
}

export function getAndroidApkRelease() {
  const releasePath = path.join(__dirname, '../../public/android-kiosk-release.json');
  return JSON.parse(fs.readFileSync(releasePath, 'utf8'));
}

export function sanitizeServerUrl(rawUrl, fallback) {
  if (!rawUrl || typeof rawUrl !== 'string') return fallback;
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    if (/["'<>`$\r\n\\;&|]/.test(trimmed)) return fallback;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch (e) {
    return fallback;
  }
}

export async function getAppDownloadInfo(reqHost = 'localhost:3000', customServerUrl = null) {
  const port = (reqHost.split(':')[1]) || 3000;
  const lanList = getLanAddresses(port);
  const primaryLan = lanList[0]?.url || `http://${reqHost}`;
  const localUrl = `http://localhost:${port}`;
  const targetUrl = sanitizeServerUrl(customServerUrl, primaryLan);

  const androidKioskUrl = `${targetUrl}/kiosk?app=android&fullscreen=1`;
  const androidApk = getAndroidApkRelease();
  const androidApkUrl = `${targetUrl}${androidApk.downloadUrl}`;
  let androidQrDataUrl = '';
  try {
    androidQrDataUrl = await QRCode.toDataURL(androidApkUrl, {
      width: 280,
      margin: 2,
      color: { dark: '#381E11', light: '#FFF8EF' }
    });
  } catch (e) {}

  return {
    localUrl,
    primaryLanUrl: primaryLan,
    lanAddresses: lanList,
    targetServerUrl: targetUrl,
    androidKioskUrl,
    androidApk,
    androidApkUrl,
    androidQrDataUrl,
    downloads: {
      macos: `/api/apps/download/macos?serverUrl=${encodeURIComponent(targetUrl)}`,
      windows: `/api/apps/download/windows?serverUrl=${encodeURIComponent(targetUrl)}`,
      androidApk: androidApk.downloadUrl,
      androidZip: `/api/apps/download/android?serverUrl=${encodeURIComponent(targetUrl)}`,
      androidHtml: `/api/apps/download/android-launcher?serverUrl=${encodeURIComponent(targetUrl)}`
    }
  };
}

export function getMacAppBundleSources(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  const cleanServer = serverUrl.replace(/\/$/, '');
  const cleanLan = lanUrl.replace(/\/$/, '');

  const infoPlistKiosk = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>PhotoboothKiosk</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.studiokeren.photobooth.kiosk</string>
  <key>CFBundleName</key>
  <string>Photobooth Kiosk</string>
  <key>CFBundleDisplayName</key>
  <string>Photobooth Kiosk</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>2.5</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>`;

  const macKioskScript = `#!/bin/bash
# =====================================================================
# PHOTOBOOTH KIOSK FULL-SCREEN LAUNCHER (macOS / MacBook)
# =====================================================================
LOCAL_URL="http://localhost:3000"
LAN_URL="${cleanLan}"
TARGET_URL="${cleanServer}"

if curl -s --head --max-time 2 "$LOCAL_URL/kiosk" > /dev/null; then
  FINAL_URL="$LOCAL_URL/kiosk?app=macos&fullscreen=1"
elif curl -s --head --max-time 2 "$TARGET_URL/kiosk" > /dev/null; then
  FINAL_URL="$TARGET_URL/kiosk?app=macos&fullscreen=1"
else
  FINAL_URL="$LAN_URL/kiosk?app=macos&fullscreen=1"
fi

PROFILE_DIR="$HOME/Library/Application Support/PhotoboothKioskApp"
mkdir -p "$PROFILE_DIR"

if [ -d "/Applications/Google Chrome.app" ]; then
  open -n -a "/Applications/Google Chrome.app" --args \\
    --kiosk "$FINAL_URL" \\
    --start-fullscreen \\
    --kiosk-printing \\
    --user-data-dir="$PROFILE_DIR" \\
    --autoplay-policy=no-user-gesture-required \\
    --disable-pinch \\
    --overscroll-history-navigation=0 \\
    --no-first-run \\
    --no-default-browser-check
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -n -a "/Applications/Microsoft Edge.app" --args \\
    --kiosk "$FINAL_URL" \\
    --start-fullscreen \\
    --kiosk-printing \\
    --user-data-dir="$PROFILE_DIR" \\
    --autoplay-policy=no-user-gesture-required \\
    --no-first-run
elif [ -d "/Applications/Brave Browser.app" ]; then
  open -n -a "/Applications/Brave Browser.app" --args \\
    --kiosk "$FINAL_URL" \\
    --start-fullscreen \\
    --kiosk-printing \\
    --user-data-dir="$PROFILE_DIR"
else
  open -a Safari "$FINAL_URL"
  sleep 1.5
  osascript -e 'tell application "Safari" to activate' -e 'tell application "System Events" to keystroke "f" using {control down, command down}' 2>/dev/null
fi
`;

  const infoPlistAdmin = infoPlistKiosk
    .replace('PhotoboothKiosk', 'PhotoboothAdmin')
    .replace('com.studiokeren.photobooth.kiosk', 'com.studiokeren.photobooth.admin')
    .replace(/Photobooth Kiosk/g, 'Photobooth Admin');

  const macAdminScript = macKioskScript
    .replace(/\/kiosk\?app=macos&fullscreen=1/g, '/admin?app=macos')
    .replace(/\/kiosk/g, '/admin')
    .replace('PhotoboothKioskApp', 'PhotoboothAdminApp')
    .replace(/--kiosk "\$FINAL_URL"/g, '--app="$FINAL_URL"')
    .replace('--start-fullscreen \\\n    ', '');

  return { infoPlistKiosk, macKioskScript, infoPlistAdmin, macAdminScript };
}

export function writeAndSignMacAppBundle(baseDir, serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  if (os.platform() !== 'darwin') return;
  try {
    const { infoPlistKiosk, macKioskScript, infoPlistAdmin, macAdminScript } = getMacAppBundleSources(serverUrl, lanUrl);
    const hasIcns = fs.existsSync(icnsPath);

    const bundles = [
      { appName: 'Photobooth Kiosk.app', execName: 'PhotoboothKiosk', plist: infoPlistKiosk, script: macKioskScript },
      { appName: 'Photobooth Admin.app', execName: 'PhotoboothAdmin', plist: infoPlistAdmin, script: macAdminScript }
    ];

    fs.mkdirSync(baseDir, { recursive: true });
    for (const b of bundles) {
      const appPath = path.join(baseDir, b.appName);
      const macosDir = path.join(appPath, 'Contents', 'MacOS');
      const resDir = path.join(appPath, 'Contents', 'Resources');
      fs.mkdirSync(macosDir, { recursive: true });
      fs.mkdirSync(resDir, { recursive: true });

      fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), b.plist, 'utf8');
      const execPath = path.join(macosDir, b.execName);
      fs.writeFileSync(execPath, b.script, { encoding: 'utf8', mode: 0o755 });
      fs.chmodSync(execPath, 0o755);

      if (hasIcns) {
        fs.copyFileSync(icnsPath, path.join(resDir, 'AppIcon.icns'));
      }

      try {
        execSync(`xattr -cr "${appPath}" 2>/dev/null || true`, { stdio: 'ignore' });
        execSync(`xattr -d -r com.apple.quarantine "${appPath}" 2>/dev/null || true`, { stdio: 'ignore' });
        execSync(`codesign --force --deep --sign - "${appPath}"`, { stdio: 'ignore' });
        execSync(`xattr -d -r com.apple.quarantine "${appPath}" 2>/dev/null || true`, { stdio: 'ignore' });
      } catch (e) {}
    }
  } catch (e) {
    console.warn('writeAndSignMacAppBundle warning:', e.message);
  }
}

export function scheduleMacDownloadsUnquarantine(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  if (os.platform() !== 'darwin') return;
  const home = os.homedir();
  const downloadsDir = path.join(home, 'Downloads');
  const extractedDir = path.join(downloadsDir, 'Photobooth-Kiosk-MacBook-macOS');
  const desktopDir = path.join(home, 'Desktop');
  const appsDir = '/Applications';

  // Immediately install/update signed & unquarantined apps in Downloads, Desktop, and /Applications
  try {
    if (fs.existsSync(extractedDir)) {
      writeAndSignMacAppBundle(extractedDir, serverUrl, lanUrl);
      execSync(`xattr -cr "${extractedDir}"`, { stdio: 'ignore' });
    }
    writeAndSignMacAppBundle(desktopDir, serverUrl, lanUrl);
    writeAndSignMacAppBundle(appsDir, serverUrl, lanUrl);
  } catch (e) {}

  // Poll for 25 seconds to strip com.apple.quarantine from newly downloaded ZIP or extracted folders in ~/Downloads
  let ticks = 0;
  const timer = setInterval(() => {
    ticks++;
    if (ticks > 25) {
      clearInterval(timer);
      return;
    }
    try {
      execSync(`xattr -cr "${downloadsDir}"/Photobooth* 2>/dev/null || true`, { stdio: 'ignore' });
      if (fs.existsSync(extractedDir)) {
        writeAndSignMacAppBundle(extractedDir, serverUrl, lanUrl);
      }
    } catch (e) {}
  }, 1000);
}

export function launchMacOsAppDirectly(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000', mode = 'kiosk') {
  if (os.platform() !== 'darwin') {
    throw new Error('Fitur peluncur langsung macOS hanya tersedia jika server berjalan di MacBook.');
  }
  const home = os.homedir();
  const appsDir = '/Applications';
  const desktopDir = path.join(home, 'Desktop');
  const extractedDir = path.join(home, 'Downloads', 'Photobooth-Kiosk-MacBook-macOS');

  writeAndSignMacAppBundle(appsDir, serverUrl, lanUrl);
  writeAndSignMacAppBundle(desktopDir, serverUrl, lanUrl);
  if (fs.existsSync(extractedDir)) {
    writeAndSignMacAppBundle(extractedDir, serverUrl, lanUrl);
  }

  const targetApp = mode === 'admin'
    ? path.join(appsDir, 'Photobooth Admin.app')
    : path.join(appsDir, 'Photobooth Kiosk.app');

  execFile('open', [targetApp], () => {});
  return {
    success: true,
    installedPaths: [
      path.join(appsDir, 'Photobooth Kiosk.app'),
      path.join(desktopDir, 'Photobooth Kiosk.app')
    ]
  };
}

export function buildMacOsAppZip(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  const { infoPlistKiosk, macKioskScript, infoPlistAdmin, macAdminScript } = getMacAppBundleSources(serverUrl, lanUrl);
  const htmlLauncher = buildAndroidStandaloneHtml(serverUrl, lanUrl)
    .replace('Android Full-Screen App', 'MacBook Full-Screen App')
    .replace('Tablet &amp; HP Android', 'MacBook / iMac (macOS)');

  const readmeMac = `======================================================================
APLIKASI PHOTOBOOTH KIOSK FULL-SCREEN — EDISI MACBOOK / macOS
======================================================================

Isi Paket Aplikasi:
1. Photobooth Kiosk.app             -> Aplikasi Utama Kiosk Booth (Langsung Full-Screen & Silent Print)
2. Photobooth Admin.app             -> Aplikasi Dashboard Admin & Operator
3. Buka-Photobooth-Kiosk-Mac.html   -> Peluncur Langsung Bebas Gatekeeper (Klik 2x langsung jalan)
4. Buka-Kiosk-FullScreen.command    -> Peluncur Cepat alternatif

CARA MENJALANKAN:
1. Klik 2x pada "Photobooth Kiosk.app" (sudah otomatis dipasang juga di Desktop & folder Applications Anda!).
2. Atau klik 2x pada "Buka-Photobooth-Kiosk-Mac.html" untuk langsung membuka Kiosk Full-Screen di browser.
======================================================================
`;

  // Schedule automatic Gatekeeper quarantine removal on local Mac
  scheduleMacDownloadsUnquarantine(serverUrl, lanUrl);

  const entries = [
    { name: 'Photobooth Kiosk.app/Contents/Info.plist', content: infoPlistKiosk, executable: false },
    { name: 'Photobooth Kiosk.app/Contents/MacOS/PhotoboothKiosk', content: macKioskScript, executable: true },
    { name: 'Photobooth Admin.app/Contents/Info.plist', content: infoPlistAdmin, executable: false },
    { name: 'Photobooth Admin.app/Contents/MacOS/PhotoboothAdmin', content: macAdminScript, executable: true },
    { name: 'Buka-Photobooth-Kiosk-Mac.html', content: htmlLauncher, executable: false },
    { name: 'Buka-Kiosk-FullScreen.command', content: macKioskScript, executable: true },
    { name: 'PANDUAN-MACBOOK.txt', content: readmeMac, executable: false }
  ];

  if (fs.existsSync(icnsPath)) {
    const icnsBuf = fs.readFileSync(icnsPath);
    entries.push({ name: 'Photobooth Kiosk.app/Contents/Resources/AppIcon.icns', content: icnsBuf, executable: false });
    entries.push({ name: 'Photobooth Admin.app/Contents/Resources/AppIcon.icns', content: icnsBuf, executable: false });
  }

  return createZipArchive(entries);
}

export function getWindowsAppFiles(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  const cleanServer = serverUrl.replace(/\/$/, '');
  const cleanLan = lanUrl.replace(/\/$/, '');

  const winKioskBat = `@echo off
title Photobooth Kiosk Full-Screen Launcher (Windows 10/11)
set "LOCAL_URL=http://localhost:3000/kiosk?app=windows&fullscreen=1"
set "SERVER_URL=${cleanServer}/kiosk?app=windows&fullscreen=1"
set "LAN_URL=${cleanLan}/kiosk?app=windows&fullscreen=1"

:: Cek apakah server berjalan di localhost komputer ini, jika tidak gunakan IP Server LAN
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:3000/kiosk' -UseBasicParsing -TimeoutSec 2; exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  set "FINAL_URL=%LOCAL_URL%"
) else (
  set "FINAL_URL=%SERVER_URL%"
)

set "PROFILE_DIR=%LOCALAPPDATA%\\PhotoboothKioskApp"
if not exist "%PROFILE_DIR%" mkdir "%PROFILE_DIR%"

:: 1. Cek Google Chrome
if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (
  start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --app="%FINAL_URL%" --start-fullscreen --kiosk-printing --user-data-dir="%PROFILE_DIR%" --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0 --no-first-run
  exit
)
if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" (
  start "" "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" --app="%FINAL_URL%" --start-fullscreen --kiosk-printing --user-data-dir="%PROFILE_DIR%" --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0 --no-first-run
  exit
)
if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" (
  start "" "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" --app="%FINAL_URL%" --start-fullscreen --kiosk-printing --user-data-dir="%PROFILE_DIR%" --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0 --no-first-run
  exit
)

:: 2. Gunakan Microsoft Edge (Bawaan Windows 10 & Windows 11)
if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (
  start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%FINAL_URL%" --start-fullscreen --kiosk-printing --user-data-dir="%PROFILE_DIR%" --autoplay-policy=no-user-gesture-required --no-first-run
  exit
)
if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" (
  start "" "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%FINAL_URL%" --start-fullscreen --kiosk-printing --user-data-dir="%PROFILE_DIR%" --autoplay-policy=no-user-gesture-required --no-first-run
  exit
)

start msedge.exe --app="%FINAL_URL%" --start-fullscreen --kiosk-printing
exit
`.replace(/\n/g, '\r\n');

  const winMingleBat = winKioskBat
    .replace(/\/kiosk\?app=windows&fullscreen=1/g, '/mingle?app=windows&fullscreen=1')
    .replace(/PhotoboothKioskApp/g, 'PhotoboothMingleApp');

  const winAdminBat = winKioskBat
    .replace(/\/kiosk\?app=windows&fullscreen=1/g, '/admin?app=windows')
    .replace(/PhotoboothKioskApp/g, 'PhotoboothAdminApp');

  const winSilentVbs = `Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.Run chr(34) & currentDir & "\\Photobooth-Kiosk-FullScreen.bat" & chr(34), 0
Set WshShell = Nothing
`.replace(/\n/g, '\r\n');

  const winMingleVbs = winSilentVbs.replace('Photobooth-Kiosk-FullScreen.bat', 'Photobooth-Mingle-FullScreen.bat');

  const winInstallShortcutBat = `@echo off
title Pembuat Shortcut Desktop Photobooth Kiosk (Windows)
echo Membuat Shortcut "Photobooth Kiosk (Full Screen)" dan "Photobooth Admin" di Desktop Anda...

powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $desk = [Environment]::GetFolderPath('Desktop'); $s1 = $ws.CreateShortcut($desk + '\\Photobooth Kiosk (Full Screen).lnk'); $s1.TargetPath = 'wscript.exe'; $s1.Arguments = '\"' + '%~dp0Photobooth-Kiosk-Aplikasi.vbs' + '\"'; $s1.WorkingDirectory = '%~dp0'; $s1.IconLocation = 'shell32.dll,300'; $s1.Description = 'Buka Aplikasi Photobooth Kiosk Full Screen'; $s1.Save(); $s2 = $ws.CreateShortcut($desk + '\\Photobooth Admin Studio.lnk'); $s2.TargetPath = '%~dp0Photobooth-Admin-Studio.bat'; $s2.WorkingDirectory = '%~dp0'; $s2.IconLocation = 'shell32.dll,21'; $s2.Save();"

echo.
echo [BERHASIL] Shortcut "Photobooth Kiosk (Full Screen)" sudah muncul di layar Desktop Windows Anda!
pause
`.replace(/\n/g, '\r\n');

  const winPrintBridgePs1 = `# =====================================================================
# WINDOWS NATIVE PHOTO PRINT BRIDGE (.NET System.Drawing.Printing 4R & 5R)
# =====================================================================
param(
  [Parameter(Mandatory=$true)][string]$FilePath,
  [string]$PrinterName = "",
  [int]$Copies = 1,
  [string]$PaperSize = "4x6"
)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($FilePath)
try {
  const is5r = ($PaperSize -match '5r|5x7')
  $wIn = if ($is5r) { 5.0 } else { 4.0 }
  $hIn = if ($is5r) { 7.0 } else { 6.0 }
  $isLandscape = ($img.Width -gt $img.Height)
  $excludeRe = if ($is5r) { 'envelope|amplop|disc|cd|dvd|roll|card\\s*id|b6|jis|iso\\s*b|statement|letter|legal|ledger|tabloid|executive|folio|a4|a5|a6|hagaki|4\\s*[x×\\*]\\s*6' } else { 'envelope|amplop|disc|cd|dvd|roll|card\\s*id|b6|jis|statement|letter|legal|a4|a5|hagaki' }
  $nameRe5r = '5\\s*[x×\\*]\\s*7|13\\s*[x×\\*]\\s*18|127\\s*[x×\\*]\\s*178|130\\s*[x×\\*]\\s*180|5r\\b|(?<![a-z0-9])2l\\b'
  $nameRe4r = '4\\s*[x×\\*]\\s*6|10\\s*[x×\\*]\\s*15|102\\s*[x×\\*]\\s*152|4r\\b|(?<![a-z0-9])kg\\b'

  $pq = $null; $validatedTicket = $null
  try {
    Add-Type -AssemblyName System.Printing -ErrorAction SilentlyContinue
    $psvr = New-Object System.Printing.LocalPrintServer
    $tname = if ($PrinterName -ne "") { $PrinterName } else { (New-Object System.Drawing.Printing.PrintDocument).PrinterSettings.PrinterName }
    $pq = $psvr.GetPrintQueue($tname)
    if ($pq) {
      $pt = $null
      try { if ($pq.UserPrintTicket) { $pt = $pq.UserPrintTicket.Clone() } } catch {}
      if (-not $pt) { try { $pt = $pq.DefaultPrintTicket.Clone() } catch {} }
      $caps = $null
      try { $caps = $pq.GetPrintCapabilities() } catch {}
      if ($pt -and $caps -and $caps.PageMediaSizeCapability) {
        $cm = $caps.PageMediaSizeCapability | Where-Object {
          $n = [string]$_.PageMediaSizeName
          if ($n -match $excludeRe) { return $false }
          ($is5r -and ($n -match '5x7|2L|127x178|13x18')) -or
          ((-not $is5r) -and ($n -match '4x6|10x15|102x152')) -or
          ($_.Width -gt 0 -and [Math]::Abs($_.Width - $wIn * 96) -le 12 -and [Math]::Abs($_.Height - $hIn * 96) -le 12)
        } | Sort-Object -Property @{ Expression = {
          $n = [string]$_.PageMediaSizeName
          $sc = 0
          if ($is5r -and ($n -match '5x7|2L|127x178|13x18')) { $sc -= 100 }
          if ((-not $is5r) -and ($n -match '4x6|10x15|102x152')) { $sc -= 100 }
          if ($n -match 'borderless|full|nmgn') { $sc -= 50 }
          if ($_.Width -gt 0) { $sc += ([Math]::Abs($_.Width - $wIn * 96) + [Math]::Abs($_.Height - $hIn * 96)) }
          $sc
        } } | Select-Object -First 1
        if ($cm) { try { $pt.PageMediaSize = $cm } catch {} }
        try { $pt.PageOrientation = [System.Printing.PageOrientation]::Portrait } catch {}
        $setMtOk = $false
        if ($caps.PageMediaTypeCapability) {
          try {
            $mtM = $caps.PageMediaTypeCapability | Where-Object { [string]$_ -match 'Glossy|Photo' } | Select-Object -First 1
            if ($mtM) { $pt.PageMediaType = $mtM; $setMtOk = $true }
          } catch {}
        }
        if (-not $setMtOk) {
          try { $pt.PageMediaType = [System.Printing.PageMediaType]::PhotographicGlossy } catch {
            try { $pt.PageMediaType = [System.Printing.PageMediaType]::Photographic } catch {}
          }
        }
        try { $pt.PageBorderless = [System.Printing.PageBorderless]::Borderless } catch {}
        try { $pt.CopyCount = [Math]::Max(1, $Copies) } catch {}
        try {
          $vr = $pq.MergeAndValidatePrintTicket($pq.DefaultPrintTicket, $pt)
          if ($vr -and $vr.ValidatedPrintTicket) { $validatedTicket = $vr.ValidatedPrintTicket }
        } catch { $validatedTicket = $pt }
        try {
          $pq.UserPrintTicket = if ($validatedTicket) { $validatedTicket } else { $pt }
          $pq.Commit()
        } catch {}
      }
    }
  } catch {}

  $ticketPaperOk = $false
  $ticketW = $wIn * 96.0; $ticketH = $hIn * 96.0
  if ($validatedTicket -and $validatedTicket.PageMediaSize -and $validatedTicket.PageMediaSize.Width -gt 0 -and $validatedTicket.PageMediaSize.Height -gt 0) {
    $tw = [double]$validatedTicket.PageMediaSize.Width; $th = [double]$validatedTicket.PageMediaSize.Height
    if (([Math]::Abs($tw - $wIn * 96.0) -le 20) -and ([Math]::Abs($th - $hIn * 96.0) -le 20)) {
      $ticketPaperOk = $true; $ticketW = $tw; $ticketH = $th
    }
  }

  $xpsOk = $false
  if ($pq -and $validatedTicket -and $ticketPaperOk -and ([System.Threading.Thread]::CurrentThread.GetApartmentState() -eq 'STA')) {
    try {
      Add-Type -AssemblyName PresentationCore, PresentationFramework, ReachFramework -ErrorAction Stop
      $bi = New-Object System.Windows.Media.Imaging.BitmapImage
      $bi.BeginInit()
      $bi.UriSource = New-Object System.Uri($FilePath)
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
      $fp.Width = $ticketW; $fp.Height = $ticketH
      $fp.Background = [System.Windows.Media.Brushes]::White
      $wpfImg = New-Object System.Windows.Controls.Image
      $wpfImg.Source = $srcBmp; $wpfImg.Width = $ticketW; $wpfImg.Height = $ticketH
      $wpfImg.Stretch = [System.Windows.Media.Stretch]::Fill
      [void]$fp.Children.Add($wpfImg)
      $sz = New-Object System.Windows.Size($ticketW, $ticketH)
      $fp.Measure($sz)
      $fp.Arrange((New-Object System.Windows.Rect(0, 0, $ticketW, $ticketH)))
      $fp.UpdateLayout()
      $writer = [System.Printing.PrintQueue]::CreateXpsDocumentWriter($pq)
      $writer.Write($fp, $validatedTicket)
      $xpsOk = $true
      Write-Output "PRINTED_OK"
    } catch {}
  }

  if (-not $xpsOk) {
    $doc = New-Object System.Drawing.Printing.PrintDocument
    $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
    if ($PrinterName -ne "") { $doc.PrinterSettings.PrinterName = $PrinterName }
    $doc.PrinterSettings.Copies = [int16]$Copies
    $doc.OriginAtMargins = $false
    $doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0,0,0,0)

    $normalPapers = @(); $swappedPapers = @()
    foreach ($ps in $doc.PrinterSettings.PaperSizes) {
      if ($ps.PaperName -match $excludeRe) { continue }
      $okN = ([Math]::Abs($ps.Width - $wIn * 100) -le 15 -and [Math]::Abs($ps.Height - $hIn * 100) -le 15)
      $okS = ([Math]::Abs($ps.Width - $hIn * 100) -le 15 -and [Math]::Abs($ps.Height - $wIn * 100) -le 15)
      $ok4 = ((-not $is5r) -and ($ps.PaperName -match $nameRe4r))
      $ok5 = ($is5r -and ($ps.PaperName -match $nameRe5r))
      if ($okN -or $ok4 -or $ok5) { $normalPapers += $ps } elseif ($okS) { $swappedPapers += $ps }
    }
    $pool = if ($normalPapers.Count -gt 0) { $normalPapers } else { $swappedPapers }
    $chosen = $null
    if ($pool.Count -gt 0) {
      $chosen = $pool | Sort-Object -Property @{ Expression = {
        $sc = 0; $n = [string]$_.PaperName
        if ($is5r -and ($n -match $nameRe5r)) { $sc -= 200 }
        if ((-not $is5r) -and ($n -match $nameRe4r)) { $sc -= 200 }
        if ($n -match 'borderless|tanpa\\s*tepi|full|nmgn') { $sc -= 80 }
        $sc += ([Math]::Abs($_.Width - $wIn * 100) + [Math]::Abs($_.Height - $hIn * 100))
        $sc
      } } | Select-Object -First 1
      $doc.PrinterSettings.DefaultPageSettings.PaperSize = $chosen
      $doc.DefaultPageSettings.PaperSize = $chosen
    }
    $doc.PrinterSettings.DefaultPageSettings.Landscape = $isLandscape
    $doc.DefaultPageSettings.Landscape = $isLandscape
    $doc.add_QueryPageSettings({
      param($s, $q)
      if ($chosen) { $q.PageSettings.PaperSize = $chosen }
      $q.PageSettings.Landscape = $isLandscape
      $q.PageSettings.Margins = New-Object System.Drawing.Printing.Margins(0,0,0,0)
    })

    $doc.add_PrintPage({
      param($sender, $e)
      $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $pw = [single]$e.PageBounds.Width; $ph = [single]$e.PageBounds.Height
      $mx = [single]$e.PageSettings.HardMarginX; $my = [single]$e.PageSettings.HardMarginY
      $ratio = [Math]::Min($pw / $img.Width, $ph / $img.Height)
      $w = [single]($img.Width * $ratio); $h = [single]($img.Height * $ratio)
      $x = [single](($pw - $w) / 2 - $mx); $y = [single](($ph - $h) / 2 - $my)
      $e.Graphics.DrawImage($img, $x, $y, $w, $h)
      $e.HasMorePages = $false
    })
    $doc.Print()
    Write-Output "PRINTED_OK"
  }
} finally {
  $img.Dispose()
}
`.replace(/\n/g, '\r\n');

  const readmeWin = `======================================================================
APLIKASI PHOTOBOOTH KIOSK FULL-SCREEN — EDISI WINDOWS 10 / 11
======================================================================

Isi Paket Aplikasi:
1. Photobooth-Kiosk-Aplikasi.vbs      -> Klik 2x untuk buka Kiosk Full-Screen (Tanpa jendela hitam CMD)
2. Photobooth-Kiosk-FullScreen.bat    -> Peluncur Kiosk Full-Screen + Silent Print (--kiosk-printing)
3. Photobooth-Mingle-FullScreen.bat   -> Peluncur Mingle Full-Screen (Foto Keliling)
4. Photobooth-Admin-Studio.bat        -> Peluncur Dashboard Admin Studio
5. Pasang-Shortcut-di-Desktop.bat     -> Klik 2x untuk otomatis memasang ikon aplikasi di Desktop Windows
6. Print-Bridge-Windows.ps1           -> Modul cetak foto resolusi tinggi via Windows Print Spooler

CARA PAKAI DI WINDOWS:
1. Ekstrak (Unzip) seluruh isi folder ini ke komputer/laptop Windows Anda.
2. Klik 2x "Pasang-Shortcut-di-Desktop.bat" agar ikon "Photobooth Kiosk (Full Screen)"
   muncul di layar Desktop Windows Anda.
3. Setiap kali dibuka, aplikasi otomatis tampil FULL-SCREEN penuh tanpa address bar
   dan mengaktifkan fitur cetak langsung (--kiosk-printing) ke printer default Windows
   (Epson, Canon, DNP, HP, dll).
======================================================================
`.replace(/\n/g, '\r\n');

  return [
    { name: 'Photobooth-Kiosk-Aplikasi.vbs', content: winSilentVbs, executable: false },
    { name: 'Photobooth-Mingle-Aplikasi.vbs', content: winMingleVbs, executable: false },
    { name: 'Photobooth-Kiosk-FullScreen.bat', content: winKioskBat, executable: true },
    { name: 'Photobooth-Mingle-FullScreen.bat', content: winMingleBat, executable: true },
    { name: 'Photobooth-Admin-Studio.bat', content: winAdminBat, executable: true },
    { name: 'Pasang-Shortcut-di-Desktop.bat', content: winInstallShortcutBat, executable: true },
    { name: 'Print-Bridge-Windows.ps1', content: winPrintBridgePs1, executable: false },
    { name: 'PANDUAN-WINDOWS.txt', content: readmeWin, executable: false }
  ];
}

export function buildWindowsAppZip(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  return createZipArchive(getWindowsAppFiles(serverUrl, lanUrl));
}

export function buildAndroidStandaloneHtml(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  const cleanServer = serverUrl.replace(/\/$/, '');
  const cleanLan = lanUrl.replace(/\/$/, '');
  const defaultTarget = cleanServer.includes('localhost') ? cleanLan : cleanServer;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="theme-color" content="#381E11">
  <title>Mafaza Kiosk — Android Full-Screen App</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: system-ui, -apple-system, sans-serif; }
    html, body { width: 100%; height: 100%; background: #381E11; color: #FFF8EF; overflow: hidden; }
    .launcher-screen {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      height: 100%; padding: 24px; text-align: center;
    }
    .card {
      background: #FFF8EF; color: #381E11; border-radius: 28px; padding: 32px 28px;
      max-width: 480px; width: 100%; border: 4px solid #E6786B;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    h1 { font-size: 26px; font-weight: 900; margin-bottom: 8px; color: #381E11; }
    p { font-size: 14px; color: #7B482E; margin-bottom: 20px; line-height: 1.5; }
    label { display: block; text-align: left; font-size: 12.5px; font-weight: 800; color: #7B482E; margin-bottom: 6px; }
    input {
      width: 100%; padding: 13px 16px; border-radius: 14px; border: 2px solid #EAD8C7;
      font-size: 15px; font-weight: 700; color: #381E11; background: #fff; margin-bottom: 18px;
    }
    .btn {
      display: block; width: 100%; padding: 16px; border-radius: 999px; border: none;
      background: #E6786B; color: #fff; font-size: 17px; font-weight: 900; cursor: pointer;
      box-shadow: 0 8px 20px rgba(230, 120, 107, 0.4); margin-bottom: 10px;
    }
    .btn-sec {
      background: #5F8F8A; box-shadow: 0 6px 16px rgba(95, 143, 138, 0.35); font-size: 14px; padding: 12px;
    }
    #kioskFrame {
      display: none; width: 100vw; height: 100vh; border: none; position: fixed; inset: 0; z-index: 999; background: #FFF8EF;
    }
  </style>
</head>
<body>
  <div class="launcher-screen" id="launcherScreen">
    <div class="card">
      <div style="font-size: 52px; margin-bottom: 10px;">📸</div>
      <h1>MAFAZA KIOSK</h1>
      <p>Setiap Momen Punya Cerita • By Galipat Story (Full-Screen Android App)</p>
      
      <label>Alamat Server Photobooth (Wi-Fi LAN):</label>
      <input type="url" id="serverUrlInput" value="${defaultTarget}" placeholder="Contoh: http://192.168.1.10:3000">
      
      <button class="btn" onclick="launchFullScreenKiosk()">🚀 BUKA KIOSK FULL-SCREEN SEKARANG</button>
      <button class="btn btn-sec" onclick="openDirectRedirect()">🔗 Buka Langsung di Chrome (Install WebAPK)</button>
      
      <div style="margin-top: 14px; font-size: 12px; color: #7B482E; background: rgba(95,143,138,0.12); padding: 10px 12px; border-radius: 12px; text-align: left;">
        💡 <strong>Tips Android Full-Screen &amp; Print:</strong><br>
        • Pastikan Tablet Android terhubung ke Wi-Fi yang sama dengan Laptop/PC Server.<br>
        • Saat tombol Print ditekan di Android, foto otomatis dicetak oleh Printer Server <strong>ATAU</strong> langsung melalui layanan cetak Android (Mopria / Wi-Fi Direct / Bluetooth).
      </div>
    </div>
  </div>

  <iframe id="kioskFrame" allow="camera; microphone; fullscreen; clipboard-write"></iframe>

  <script>
    const saved = localStorage.getItem('pb_android_server_url');
    if (saved) document.getElementById('serverUrlInput').value = saved;

    function getCleanUrl() {
      const val = (document.getElementById('serverUrlInput').value || '').trim().replace(/\\/$/, '');
      localStorage.setItem('pb_android_server_url', val);
      return val;
    }

    async function launchFullScreenKiosk() {
      const baseUrl = getCleanUrl();
      if (!baseUrl) return alert('Masukkan URL Server terlebih dahulu');
      try {
        const el = document.documentElement;
        if (el.requestFullscreen) await el.requestFullscreen();
        else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
      } catch (e) {}

      const frame = document.getElementById('kioskFrame');
      frame.src = baseUrl + '/kiosk?app=android&fullscreen=1';
      frame.style.display = 'block';
      document.getElementById('launcherScreen').style.display = 'none';
    }

    function openDirectRedirect() {
      const baseUrl = getCleanUrl();
      if (!baseUrl) return alert('Masukkan URL Server terlebih dahulu');
      window.location.href = baseUrl + '/kiosk?app=android&fullscreen=1';
    }
  </script>
</body>
</html>`;
}

export function buildAndroidAppZip(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000') {
  const htmlContent = buildAndroidStandaloneHtml(serverUrl, lanUrl);
  const cleanLan = lanUrl.replace(/\/$/, '');

  const readmeAndroid = `======================================================================
APLIKASI PHOTOBOOTH KIOSK FULL-SCREEN — EDISI ANDROID (TABLET & HP)
======================================================================

Tersedia 2 Cara Mudah Memasang Aplikasi Full-Screen di Android:

CARA 1: INSTALL 1-KLIK WEBAPK FULL-SCREEN (PALING DIREKOMENDASIKAN)
1. Hubungkan Tablet / HP Android ke jaringan Wi-Fi (atau Hotspot) yang sama dengan
   komputer/laptop Server Photobooth.
2. Buka Google Chrome di Android, lalu scan QR Code yang ada di menu
   "Download Aplikasi" pada halaman Admin (atau buka: ${cleanLan}/kiosk?app=android&fullscreen=1).
3. Ketuk tombol "📲 Install Aplikasi Full-Screen" atau menu titik tiga Chrome (⋮)
   -> pilih "Tambahkan ke Layar Utama / Install Aplikasi (Add to Home Screen)".
4. Ikon "Photobooth Kiosk" akan muncul di layar utama Android Anda dan ketika dibuka
   akan langsung tampil 100% FULL-SCREEN tanpa bar alamat browser!

CARA 2: MENGGUNAKAN FILE PELUNCUR "Photobooth-Kiosk-Android.html"
1. Simpan file "Photobooth-Kiosk-Android.html" di dalam penyimpanan Tablet/HP Android.
2. Buka file tersebut menggunakan Chrome di Android.
3. Ketuk "BUKA KIOSK FULL-SCREEN SEKARANG".

CARA KERJA FITUR PRINT DI ANDROID:
1. Cetak Otomatis via Server (USB/Wi-Fi Printer di Laptop/PC):
   Saat tamu menekan tombol "Cetak Foto" di layar Android, perintah cetak otomatis
   dikirim melalui Wi-Fi ke printer yang terhubung di komputer Server.
2. Cetak Langsung dari Android (Mopria / Printer Wi-Fi / Bluetooth / USB OTG):
   Gunakan tombol "Cetak via Perangkat Ini (Android Print)" untuk membuka layanan
   cetak bawaan Android (HP Print Service, Epson iPrint, Canon Print, atau RawBT).
======================================================================
`;

  return createZipArchive([
    { name: 'Photobooth-Kiosk-Android.html', content: htmlContent, executable: false },
    { name: 'PANDUAN-ANDROID.txt', content: readmeAndroid, executable: false }
  ]);
}

/**
 * Paket "Mafaza Print Agent" untuk komputer studio (Windows / macOS).
 * Sudah berisi alamat server & kunci rahasia, tinggal ekstrak lalu klik 2x.
 */
export function getWindowsPrintAgentFiles(serverUrl = 'http://localhost:3000', agentKey = '') {
  const agentScript = fs.readFileSync(path.join(__dirname, '../../print-agent/mafaza-print-agent.mjs'), 'utf8');
  const configJson = JSON.stringify({ server: serverUrl, key: agentKey, intervalMs: 2000 }, null, 2);

  const startBat = `@echo off
chcp 65001 >nul
title Mafaza Print Agent
cd /d "%~dp0"

set "NODE_BIN="
where node >nul 2>nul && set "NODE_BIN=node"
if not defined NODE_BIN if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"
if not defined NODE_BIN if exist "%ProgramFiles(x86)%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles(x86)%\\nodejs\\node.exe"
if not defined NODE_BIN if exist "%LocalAppData%\\Programs\\nodejs\\node.exe" set "NODE_BIN=%LocalAppData%\\Programs\\nodejs\\node.exe"

if not defined NODE_BIN (
  echo Node.js belum terpasang. Mencoba memasang otomatis lewat winget...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"
  if not defined NODE_BIN (
    echo.
    echo Setelah instalasi Node.js selesai, TUTUP jendela ini lalu klik 2x file ini lagi.
    echo Jika gagal, pasang manual dari https://nodejs.org lalu ulangi.
    pause
    exit /b 1
  )
)

:loop
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; try { $cfg = Get-Content -Raw 'config.json' | ConvertFrom-Json; if ($cfg.server -and $cfg.key) { $u = $cfg.server.TrimEnd('/') + '/api/print-agent/script'; $txt = Invoke-RestMethod -Uri $u -Headers @{ 'x-agent-key' = $cfg.key } -TimeoutSec 4; if ($txt -and $txt.Length -gt 2000 -and $txt -match 'resolvePrinter') { Set-Content -Path 'mafaza-print-agent.mjs' -Value $txt -Encoding UTF8 } } } catch {}" >nul 2>&1
"%NODE_BIN%" mafaza-print-agent.mjs
echo.
echo Print Agent berhenti. Memulai ulang dalam 5 detik... (tutup jendela ini untuk keluar)
timeout /t 5 >nul
goto loop
`.replace(/\n/g, '\r\n');

  const autostartBat = `@echo off
chcp 65001 >nul
set "STARTUP=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
set "VBS=%STARTUP%\\Mafaza-Print-Agent.vbs"
echo Set WshShell = CreateObject("WScript.Shell") > "%VBS%"
echo WshShell.CurrentDirectory = "%~dp0" >> "%VBS%"
echo WshShell.Run """%~dp0Mafaza-Print-Agent.bat""", 7, False >> "%VBS%"
echo.
echo Berhasil! Print Agent akan otomatis menyala setiap Windows dinyalakan.
pause
`.replace(/\n/g, '\r\n');

  const readme = `MAFAZA PRINT AGENT - WINDOWS
==============================
Fungsi: mencetak OTOMATIS ke printer (Epson L8050, Canon, HP, dll) sesuai pengaturan
di menu Printer dashboard admin - TANPA dialog/popup. Cetak bisa dikirim dari
Windows, MacBook, Android maupun iPad.

CARA PAKAI
1. Ekstrak (unzip) folder ini di komputer Windows yang tersambung ke printer.
2. Klik 2x  Mafaza-Print-Agent.bat   (biarkan jendelanya terbuka / minimize).
3. (Opsional) Klik 2x  Pasang-Autostart-Windows.bat  agar menyala otomatis saat PC hidup.
4. Buka dashboard admin > menu Printer. Status akan berubah menjadi "Print Agent Online".

CATATAN
- Printer harus sudah terpasang (driver) di Windows dan jadi printer yang dipilih di menu Printer.
- Jenis kertas (glossy / matte) mengikuti pengaturan bawaan driver printer di Windows
  (Printer Preferences). Atur sekali ke "Photo Paper / Glossy" lalu simpan sebagai default.
`.replace(/\n/g, '\r\n');

  const configPrinterBat = `@echo off
chcp 65001 >nul
title Pengaturan Kertas Foto Epson 4R & 5R
echo Membuka jendela pengaturan printer Epson Anda...
start "" rundll32.exe printui.dll,PrintUIEntry /e /n "EPSON L8050 Series" 2>nul
start "" rundll32.exe printui.dll,PrintUIEntry /e /n "Epson L8050 Series" 2>nul
start "" rundll32.exe printui.dll,PrintUIEntry /e /n "EPSON L8050 Series (6-Color EcoTank Photo Printer)" 2>nul
control printers 2>nul
echo.
echo ========================================================
echo PETUNJUK PENGATURAN KERTAS FOTO EPSON (4R ^& 5R):
echo Di jendela Epson yang baru terbuka:
echo 1. Ukuran Dokumen:
echo    - Untuk 4R: pilih '10 x 15 cm (4 x 6 in)'
echo    - Untuk 5R: pilih '13 x 18 cm (5 x 7 in)' atau '2L (127 x 178 mm)'
echo 2. Beri Tanda Centang: 'Tanpa Tepi (Borderless)'
echo 3. Tipe Kertas: Pilih 'Epson Premium Glossy' atau 'Ultra Glossy'
echo 4. Kualitas: Pilih 'Tinggi (High)'
echo 5. Klik 'Terapkan (Apply)' lalu 'OK'
echo ========================================================
pause
`.replace(/\n/g, '\r\n');

  return [
    { name: 'Mafaza-Print-Agent.bat', content: startBat, executable: true },
    { name: 'Atur-Kertas-Printer-Epson.bat', content: configPrinterBat, executable: true },
    { name: 'Pasang-Autostart-Windows.bat', content: autostartBat, executable: true },
    { name: 'mafaza-print-agent.mjs', content: agentScript, executable: false },
    { name: 'config.json', content: configJson, executable: false },
    { name: 'BACA-SAYA.txt', content: readme, executable: false }
  ];
}

export function buildPrintAgentZip(targetOs = 'macos', serverUrl = 'http://localhost:3000', agentKey = '') {
  if (targetOs === 'windows') {
    return createZipArchive(getWindowsPrintAgentFiles(serverUrl, agentKey));
  }
  const agentScript = fs.readFileSync(path.join(__dirname, '../../print-agent/mafaza-print-agent.mjs'), 'utf8');
  const configJson = JSON.stringify({ server: serverUrl, key: agentKey, intervalMs: 2000 }, null, 2);

  const startCommand = `#!/bin/bash
cd "$(dirname "$0")"
xattr -dr com.apple.quarantine . 2>/dev/null

if ! command -v node >/dev/null 2>&1; then
  osascript -e 'display dialog "Node.js belum terpasang. Halaman unduhan akan dibuka. Pasang Node.js (LTS) lalu buka kembali aplikasi ini." buttons {"OK"} default button 1' >/dev/null 2>&1
  open "https://nodejs.org"
  exit 1
fi

while true; do
  node mafaza-print-agent.mjs
  echo ""
  echo "Print Agent berhenti. Memulai ulang dalam 5 detik... (tutup jendela ini untuk keluar)"
  sleep 5
done
`;

  const autostartCommand = `#!/bin/bash
cd "$(dirname "$0")"
DIR="$(pwd)"
NODE_BIN="$(command -v node)"
if [ -z "$NODE_BIN" ]; then
  echo "Node.js belum terpasang. Pasang dari https://nodejs.org lalu ulangi."
  exit 1
fi
PLIST="$HOME/Library/LaunchAgents/com.mafaza.printagent.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.mafaza.printagent</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$DIR/mafaza-print-agent.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/mafaza-print-agent.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/mafaza-print-agent.log</string>
</dict>
</plist>
PLISTEOF
launchctl unload "$PLIST" 2>/dev/null
launchctl load "$PLIST"
echo ""
echo "Berhasil! Print Agent akan otomatis menyala di latar belakang setiap Mac dinyalakan."
echo "Log: ~/Library/Logs/mafaza-print-agent.log"
`;

  const readmeMac = `MAFAZA PRINT AGENT - MACBOOK / macOS
=====================================
Fungsi: mencetak OTOMATIS ke printer (Epson L8050, Canon, HP, dll) sesuai pengaturan
di menu Printer dashboard admin - TANPA dialog/popup. Cetak bisa dikirim dari
Windows, MacBook, Android maupun iPad.

CARA PAKAI
1. Ekstrak (unzip) folder ini di MacBook yang tersambung ke printer.
2. Klik kanan  Mafaza-Print-Agent.command  > Open (pertama kali saja). Biarkan jendela Terminal terbuka.
3. (Opsional) Buka  Pasang-Autostart-Mac.command  agar menyala otomatis di latar belakang.
4. Buka dashboard admin > menu Printer. Status akan berubah menjadi "Print Agent Online".

CATATAN
- Printer harus sudah terpasang di System Settings > Printers & Scanners.
- Butuh Node.js (LTS) dari https://nodejs.org
`;

  return createZipArchive([
    { name: 'Mafaza-Print-Agent.command', content: startCommand, executable: true },
    { name: 'Pasang-Autostart-Mac.command', content: autostartCommand, executable: true },
    { name: 'mafaza-print-agent.mjs', content: agentScript, executable: false },
    { name: 'config.json', content: configJson, executable: false },
    { name: 'BACA-SAYA.txt', content: readmeMac, executable: false }
  ]);
}

export function buildCanonBridgeMacZip() {
  const rootDir = path.join(__dirname, '../../canon-bridge/mac');
  const entries = [];

  function scanDir(currentDir, relativePrefix = '') {
    if (!fs.existsSync(currentDir)) return;
    const items = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(currentDir, item.name);
      const relPath = relativePrefix ? `${relativePrefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        scanDir(fullPath, relPath);
      } else if (item.isFile()) {
        const content = fs.readFileSync(fullPath);
        const isExe = item.name.endsWith('.command') || 
                      item.name === 'canon-usb-bridge' || 
                      item.name === 'EDSDK' || 
                      item.name === 'CHHLLite' || 
                      item.name === 'EdsImage' || 
                      item.name === 'Syphon';
        entries.push({
          name: relPath,
          content,
          executable: isExe
        });
      }
    }
  }

  scanDir(rootDir);

  if (entries.length === 0) {
    throw new Error('Direktori canon-bridge/mac tidak ditemukan atau kosong.');
  }

  return createZipArchive(entries);
}

export function getCanonBridgeWindowsFiles() {
  const rootDir = path.join(__dirname, '../../canon-bridge/windows');
  const entries = [];

  function scanDir(currentDir, relativePrefix = '') {
    if (!fs.existsSync(currentDir)) return;
    const items = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(currentDir, item.name);
      const relPath = relativePrefix ? `${relativePrefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        scanDir(fullPath, relPath);
      } else if (item.isFile()) {
        const content = fs.readFileSync(fullPath);
        entries.push({
          name: relPath,
          content,
          executable: item.name.endsWith('.bat') || item.name.endsWith('.exe')
        });
      }
    }
  }

  scanDir(rootDir);

  if (entries.length === 0) {
    throw new Error('Direktori canon-bridge/windows tidak ditemukan atau kosong.');
  }

  return entries;
}

export function buildCanonBridgeWindowsZip() {
  return createZipArchive(getCanonBridgeWindowsFiles());
}

/**
 * Paket All-in-One Windows: menyatukan Kiosk/Mingle/Admin Launcher, Mafaza Print Agent,
 * Canon USB Bridge, Shortcut Desktop, dan Auto-Start Background permanen saat Windows restart.
 */
export function buildWindowsAllInOneZip(serverUrl = 'http://localhost:3000', lanUrl = 'http://localhost:3000', agentKey = '') {
  const cleanServer = serverUrl.replace(/\/+$/, '');
  const kioskFiles = getWindowsAppFiles(cleanServer, lanUrl).map((f) => ({
    ...f,
    name: `kiosk/${f.name}`
  }));
  const agentFiles = getWindowsPrintAgentFiles(cleanServer, agentKey).map((f) => ({
    ...f,
    name: `print-agent/${f.name}`
  }));
  const bridgeFiles = getCanonBridgeWindowsFiles().map((f) => ({
    ...f,
    name: `canon-bridge/${f.name}`
  }));

  const runBridgeSilentBat = `@echo off
cd /d "%~dp0"
if not exist "MafazaCanonBridge.exe" exit /b 1
:loop
MafazaCanonBridge.exe -silent
if errorlevel 1 exit /b 1
timeout /t 4 >nul
goto loop
`.replace(/\n/g, '\r\n');

  const autoStartVbs = `Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
baseDir = "C:\\MafazaPhotobooth"
If fso.FileExists(baseDir & "\\print-agent\\Mafaza-Print-Agent.bat") Then
  WshShell.CurrentDirectory = baseDir & "\\print-agent"
  WshShell.Run chr(34) & baseDir & "\\print-agent\\Mafaza-Print-Agent.bat" & chr(34), 0, False
End If
If fso.FileExists(baseDir & "\\canon-bridge\\Run-Bridge-Silent.bat") Then
  If fso.FileExists(baseDir & "\\canon-bridge\\MafazaCanonBridge.exe") Then
    WshShell.CurrentDirectory = baseDir & "\\canon-bridge"
    WshShell.Run chr(34) & baseDir & "\\canon-bridge\\Run-Bridge-Silent.bat" & chr(34), 0, False
  End If
End If
Set WshShell = Nothing
`.replace(/\n/g, '\r\n');

  const installAllBat = `@echo off
chcp 65001 >nul
title Mafaza Photobooth - Pemasang All-in-One Windows 10 / 11
color 0a

set "INSTALL_DIR=C:\\MafazaPhotobooth"
set "STARTUP_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"

echo ========================================================================
echo    MAFAZA PHOTOBOOTH - PEMASANG ALL-IN-ONE WINDOWS (SEKALI INSTAL)
echo ========================================================================
echo.

if not exist "%~dp0print-agent\\mafaza-print-agent.mjs" goto err_not_extracted

echo Paket ini otomatis memasang ke %INSTALL_DIR%:
echo  1. Aplikasi Layar Penuh - Kiosk, Mingle, Admin + Shortcut Desktop
echo  2. Mafaza Print Agent - Cetak Otomatis Epson/Canon tanpa popup
echo  3. Canon EOS USB Bridge - Live View ^& Flash kabel USB port 19898
echo  4. Auto-Start Windows - Otomatis jalan di background setelah Restart
echo.

echo [1/6] Menghentikan layanan lama ^& menyalin ke %INSTALL_DIR%...
taskkill /f /im MafazaCanonBridge.exe >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*mafaza-print-agent.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
if /i not "%~dp0"=="%INSTALL_DIR%\\" xcopy /y /e /i /q "%~dp0." "%INSTALL_DIR%" >nul 2>&1
if not exist "%INSTALL_DIR%\\print-agent\\mafaza-print-agent.mjs" goto err_copy_failed

cd /d "%INSTALL_DIR%"
powershell -NoProfile -Command "Get-ChildItem -Path '%INSTALL_DIR%' -Recurse | Unblock-File" >nul 2>&1
echo [OK] File terpasang rapi di %INSTALL_DIR%.

echo.
echo [2/6] Mengatur izin Chrome ^& Edge untuk akses USB Bridge ^& Printer Lokal...
reg add "HKCU\\Software\\Policies\\Google\\Chrome" /v InsecurePrivateNetworkRequestsAllowed /t REG_DWORD /d 1 /f >nul 2>&1
reg add "HKCU\\Software\\Policies\\Google\\Chrome\\LocalNetworkAccessAllowedForUrls" /v 1 /t REG_SZ /d "${cleanServer}" /f >nul 2>&1
reg add "HKCU\\Software\\Policies\\Google\\Chrome\\LocalNetworkAccessAllowedForUrls" /v 2 /t REG_SZ /d "http://localhost:3000" /f >nul 2>&1
reg add "HKCU\\Software\\Policies\\Google\\Chrome\\LocalNetworkAccessAllowedForUrls" /v 3 /t REG_SZ /d "http://127.0.0.1:3000" /f >nul 2>&1
reg add "HKCU\\Software\\Policies\\Microsoft\\Edge\\LocalNetworkAccessAllowedForUrls" /v 1 /t REG_SZ /d "${cleanServer}" /f >nul 2>&1
reg add "HKCU\\Software\\Policies\\Microsoft\\Edge\\LocalNetworkAccessAllowedForUrls" /v 2 /t REG_SZ /d "http://localhost:3000" /f >nul 2>&1
echo [OK] Kebijakan browser aktif.

echo.
echo [3/6] Memeriksa Node.js untuk Print Agent...
set "NODE_BIN="
where node >nul 2>nul && set "NODE_BIN=node"
if not defined NODE_BIN if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"
if not defined NODE_BIN if exist "%ProgramFiles(x86)%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles(x86)%\\nodejs\\node.exe"
if not defined NODE_BIN if exist "%LocalAppData%\\Programs\\nodejs\\node.exe" set "NODE_BIN=%LocalAppData%\\Programs\\nodejs\\node.exe"
if defined NODE_BIN goto node_ready

echo Menginstall Node.js LTS secara otomatis...
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
if exist "%ProgramFiles%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles%\\nodejs\\node.exe"
if not defined NODE_BIN if exist "%ProgramFiles(x86)%\\nodejs\\node.exe" set "NODE_BIN=%ProgramFiles(x86)%\\nodejs\\node.exe"
if defined NODE_BIN goto node_ready

echo [PERINGATAN] Node.js belum terdeteksi. Install dari https://nodejs.org lalu jalankan Jalankan-Ulang-Semua-Layanan.bat.
goto step_canon_bridge

:node_ready
echo [OK] Node.js siap: "%NODE_BIN%"

:step_canon_bridge
echo.
echo [4/6] Menyiapkan Canon USB Bridge (.NET Framework)...
set "CSC="
if exist "%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe" set "CSC=%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
if not defined CSC if exist "%SystemRoot%\\Microsoft\\NET\\Framework\\v4.0.30319\\csc.exe" set "CSC=%SystemRoot%\\Microsoft\\Framework\\v4.0.30319\\csc.exe"

set "BRIDGE_READY=0"
if not defined CSC goto bridge_skip
if not exist "%INSTALL_DIR%\\canon-bridge\\MafazaCanonBridge.cs" goto bridge_skip

pushd "%INSTALL_DIR%\\canon-bridge"
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; try { (New-Object Net.WebClient).DownloadFile('https://raw.githubusercontent.com/ridwan0354/mafaza_photobooth/main/canon-bridge/windows/MafazaCanonBridge.cs', 'MafazaCanonBridge.cs'); } catch {}" >nul 2>&1
if exist "MafazaCanonBridge.exe" del /f /q "MafazaCanonBridge.exe" >nul 2>&1
"%CSC%" /nologo /target:exe /out:MafazaCanonBridge.exe /platform:anycpu MafazaCanonBridge.cs >nul 2>&1
if not exist "MafazaCanonBridge.exe" goto bridge_compile_fail

powershell -NoProfile -Command "try { $p = Start-Process -FilePath '%INSTALL_DIR%\\canon-bridge\\MafazaCanonBridge.exe' -ArgumentList '-silent' -PassThru -WindowStyle Hidden; Start-Sleep -Milliseconds 700; if ($p.HasExited -and $p.ExitCode -ne 0) { exit 2 }; if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }; exit 0 } catch { exit 3 }" >nul 2>&1
if errorlevel 2 goto bridge_blocked

set "BRIDGE_READY=1"
echo [OK] Canon USB Bridge siap jalan!
popd
goto step_shortcuts

:bridge_blocked
echo [PERHATIAN] Windows Smart App Control / Device Guard memblokir MafazaCanonBridge.exe.
echo             Solusi jika pakai kabel USB Canon:
echo             Windows Security ^> App ^& browser control ^> Smart App Control ^> Off
echo             Lalu klik 2x %INSTALL_DIR%\\Jalankan-Ulang-Semua-Layanan.bat
echo             Tenang: Print Agent ^& Kiosk Fullscreen tetap terpasang ^& berjalan normal!
popd
goto step_shortcuts

:bridge_compile_fail
echo [PERINGATAN] Kompilasi MafazaCanonBridge.exe gagal, Print Agent ^& Kiosk tetap dilanjutkan.
popd
goto step_shortcuts

:bridge_skip
echo [INFO] Kompilasi Bridge dilewati karena csc.exe atau source tidak ditemukan.

:step_shortcuts
echo.
echo [5/6] Memasang Shortcut Desktop ^& Auto-Start Windows saat Restart...
del /f /q "%STARTUP_DIR%\\Mafaza-Print-Agent.vbs" >nul 2>&1
del /f /q "%STARTUP_DIR%\\MafazaCanonBridge.lnk" >nul 2>&1
del /f /q "%STARTUP_DIR%\\MafazaCanonBridge.vbs" >nul 2>&1
copy /y "%INSTALL_DIR%\\Mafaza-AutoStart-Services.vbs" "%STARTUP_DIR%\\Mafaza-AutoStart-Services.vbs" >nul 2>&1

powershell -NoProfile -Command "$q = [char]34; $ws = New-Object -ComObject WScript.Shell; $desk = [Environment]::GetFolderPath('Desktop'); $s1 = $ws.CreateShortcut($desk + '\\Photobooth Kiosk (Full Screen).lnk'); $s1.TargetPath = 'wscript.exe'; $s1.Arguments = $q + '%INSTALL_DIR%\\kiosk\\Photobooth-Kiosk-Aplikasi.vbs' + $q; $s1.WorkingDirectory = '%INSTALL_DIR%\\kiosk'; $s1.IconLocation = 'shell32.dll,300'; $s1.Save(); $s2 = $ws.CreateShortcut($desk + '\\Photobooth Mingle (Keliling).lnk'); $s2.TargetPath = 'wscript.exe'; $s2.Arguments = $q + '%INSTALL_DIR%\\kiosk\\Photobooth-Mingle-Aplikasi.vbs' + $q; $s2.WorkingDirectory = '%INSTALL_DIR%\\kiosk'; $s2.IconLocation = 'shell32.dll,140'; $s2.Save(); $s3 = $ws.CreateShortcut($desk + '\\Photobooth Admin Studio.lnk'); $s3.TargetPath = '%INSTALL_DIR%\\kiosk\\Photobooth-Admin-Studio.bat'; $s3.WorkingDirectory = '%INSTALL_DIR%\\kiosk'; $s3.IconLocation = 'shell32.dll,21'; $s3.Save();"
echo [OK] Shortcut Desktop ^& Auto-Start saat Restart terpasang.

echo.
echo [6/6] Menyalakan Layanan Background sekarang - Print Agent + Canon Bridge...
wscript.exe "%INSTALL_DIR%\\Mafaza-AutoStart-Services.vbs"
echo.
echo ========================================================================
echo  SELESAI! SEMUA SUDAH TERPASANG DI %INSTALL_DIR%
echo ========================================================================
echo  - Layanan Print Agent (+ Canon Bridge bila aktif) SUDAH JALAN sekarang
echo    dan OTOMATIS menyala sendiri setiap laptop di-restart!
echo  - Klik ikon "Photobooth Kiosk (Full Screen)" atau "Admin Studio" di Desktop.
echo  - Opsional: jika laptop Kiosk ingin langsung buka layar penuh saat boot,
echo    klik 2x "Pasang-AutoBuka-Layar-Kiosk-Saat-Boot.bat" di %INSTALL_DIR%.
echo ========================================================================
goto end_pause

:err_not_extracted
echo [GAGAL] Folder tidak lengkap! Anda harus EKSTRAK seluruh isi ZIP terlebih dahulu,
echo         jangan langsung jalankan dari dalam preview file ZIP.
goto end_pause

:err_copy_failed
echo [GAGAL] Tidak bisa menyalin file ke %INSTALL_DIR%.
echo         Klik kanan file ini lalu pilih "Run as administrator".
goto end_pause

:end_pause
echo.
pause
`.replace(/\n/g, '\r\n');

  const restartAllBat = `@echo off
chcp 65001 >nul
title Restart ^& Update Layanan Mafaza Photobooth
cd /d "%~dp0"
taskkill /f /im MafazaCanonBridge.exe >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*mafaza-print-agent.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; try { $cfg = Get-Content -Raw 'print-agent\\config.json' | ConvertFrom-Json; if ($cfg.server -and $cfg.key) { $u = $cfg.server.TrimEnd('/') + '/api/print-agent/script'; $txt = Invoke-RestMethod -Uri $u -Headers @{ 'x-agent-key' = $cfg.key } -TimeoutSec 6; if ($txt -and $txt.Length -gt 2000 -and $txt -match 'resolvePrinter') { Set-Content -Path 'print-agent\\mafaza-print-agent.mjs' -Value $txt -Encoding UTF8 } } } catch {}" >nul 2>&1
timeout /t 1 /nobreak >nul
wscript.exe "%~dp0Mafaza-AutoStart-Services.vbs"
echo [OK] Mafaza Print Agent ^& Canon Bridge sudah diperbarui dan dinyalakan ulang!
pause
`.replace(/\n/g, '\r\n');

  const enableAutoKioskBat = `@echo off
chcp 65001 >nul
set "STARTUP_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
copy /y "%~dp0kiosk\\Photobooth-Kiosk-Aplikasi.vbs" "%STARTUP_DIR%\\Mafaza-AutoOpen-Kiosk.vbs" >nul
echo [OK] Layar Kiosk Full-Screen akan otomatis terbuka setiap Windows menyala!
pause
`.replace(/\n/g, '\r\n');

  const disableAutoStartBat = `@echo off
chcp 65001 >nul
set "STARTUP_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"
del /f /q "%STARTUP_DIR%\\Mafaza-AutoStart-Services.vbs" >nul 2>&1
del /f /q "%STARTUP_DIR%\\Mafaza-AutoOpen-Kiosk.vbs" >nul 2>&1
taskkill /f /im MafazaCanonBridge.exe >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*mafaza-print-agent.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
echo [OK] Auto-Start saat Windows menyala telah dimatikan & layanan dihentikan.
pause
`.replace(/\n/g, '\r\n');

  const guideAllTxt = `======================================================================
MAFAZA PHOTOBOOTH — PAKET ALL-IN-ONE WINDOWS 10 / 11
======================================================================

CUKUP SEKALI INSTAL, TIDAK PERLU BUKA-BUKA LAGI SETELAH RESTART!

CARA PASANG (SEKALI SAJA):
1. Ekstrak seluruh isi ZIP ini.
2. Klik kanan "PASANG-SEMUANYA-SEKALI-KLIK.bat" -> Run as administrator.
3. Selesai! Folder otomatis dipindahkan ke C:\\MafazaPhotobooth\\ agar aman.

APA SAJA YANG OTOMATIS JALAN SETELAH RESTART?
- Mafaza Print Agent (cetak otomatis ke Epson/Canon tanpa popup)
- Canon USB Bridge (jika kamera Canon pakai kabel USB & Smart App Control Off)
- Di Desktop langsung tersedia shortcut:
  * Photobooth Kiosk (Full Screen)
  * Photobooth Mingle (Keliling)
  * Photobooth Admin Studio

CATATAN CANON USB BRIDGE (JIKA PAKAI KABEL USB LANGSUNG):
- Jika muncul error "Device Guard policy", matikan Smart App Control sekali di:
  Windows Security -> App & browser control -> Smart App Control settings -> Off
  lalu jalankan C:\\MafazaPhotobooth\\Jalankan-Ulang-Semua-Layanan.bat.
- Alternatif bebas blokir: pakai Capture Card HDMI USB di port USB laptop.
======================================================================
`.replace(/\n/g, '\r\n');

  return createZipArchive([
    { name: 'PASANG-SEMUANYA-SEKALI-KLIK.bat', content: installAllBat, executable: true },
    { name: 'Jalankan-Ulang-Semua-Layanan.bat', content: restartAllBat, executable: true },
    { name: 'Pasang-AutoBuka-Layar-Kiosk-Saat-Boot.bat', content: enableAutoKioskBat, executable: true },
    { name: 'Matikan-AutoStart.bat', content: disableAutoStartBat, executable: true },
    { name: 'Mafaza-AutoStart-Services.vbs', content: autoStartVbs, executable: false },
    { name: 'canon-bridge/Run-Bridge-Silent.bat', content: runBridgeSilentBat, executable: true },
    { name: 'PANDUAN-INSTALASI-WINDOWS.txt', content: guideAllTxt, executable: false },
    ...kioskFiles,
    ...agentFiles,
    ...bridgeFiles
  ]);
}
