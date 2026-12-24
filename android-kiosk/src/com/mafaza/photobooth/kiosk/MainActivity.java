package com.mafaza.photobooth.kiosk;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.hardware.camera2.CameraManager;
import android.hardware.display.DisplayManager;
import android.hardware.usb.UsbManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.util.Base64;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.Surface;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    private static final String PREFS_NAME = "MafazaKioskPrefs";
    private static final String KEY_KIOSK_URL = "kiosk_url";
    private static final String KEY_START_URL_MIGRATED_MINGLE = "start_url_migrated_mingle_v280";
    private static final String DEFAULT_MINGLE_URL = "https://mafaza.galipatsistem.com/mingle?fullscreen=1";
    private static final String DEFAULT_KIOSK_URL = "https://mafaza.galipatsistem.com/kiosk?fullscreen=1";
    private static final String APP_VERSION = "2.8.0";
    private static final int REQ_PERMISSIONS = 1001;

    private WebView webView;
    private TextView usbBadgeView;
    private TextView modeSwitchBtn;
    private volatile boolean isCurrentlyMinglePage = true;
    private volatile boolean triedCacheFallback = false;
    private CanonUsbPtpEngine canonEngine;
    private LocalCanonHttpServer localHttpServer;
    private CameraManager cameraManager;
    private CameraManager.AvailabilityCallback cameraAvailabilityCallback;
    private DisplayManager displayManager;
    private DisplayManager.DisplayListener displayListener;
    private int lastNotifiedDisplayDeg = -1;
    private boolean lastNotifiedPortrait = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_FULLSCREEN);
        enableImmersiveFullscreen();

        // Initialize Native Canon USB PTP Engine & Local HTTP Bridge (127.0.0.1:19898)
        canonEngine = new CanonUsbPtpEngine(this, new CanonUsbPtpEngine.Listener() {
            @Override
            public void onCameraConnected(String modelName) {
                mainHandler.post(() -> {
                    updateUsbBadge(true, modelName);
                    Toast.makeText(MainActivity.this,
                            "Kamera USB Terhubung: " + modelName, Toast.LENGTH_SHORT).show();
                });
            }

            @Override
            public void onCameraDisconnected() {
                mainHandler.post(() -> {
                    updateUsbBadge(false, "Kamera Bawaan (Siap USB OTG)");
                    notifyWebViewCameraInventoryChanged();
                });
            }

            @Override
            public void onStatusMessage(String message) {
                mainHandler.post(() -> {
                    if (!canonEngine.hasLiveFrame()) {
                        updateUsbBadge(false, message);
                    }
                });
            }

            @Override
            public void onUsbUvcChanged(boolean attached, String deviceName) {
                mainHandler.post(() -> notifyWebViewCameraInventoryChanged());
            }

            @Override
            public void onPhysicalShutterCaptured(long seq, String source) {
                mainHandler.post(() -> {
                    if (webView != null) {
                        String safeSource = source == null ? "" : source.replace("'", "");
                        String photoUrl = "http://127.0.0.1:" + LocalCanonHttpServer.PORT + "/physical_capture.jpg?seq=" + seq;
                        webView.evaluateJavascript(
                                "window.dispatchEvent(new CustomEvent('mafaza:physical-shutter', { detail: { seq: " + seq
                                        + ", source: '" + safeSource + "', url: '" + photoUrl + "' } }));",
                                null);
                    }
                });
            }
        });

        localHttpServer = new LocalCanonHttpServer(canonEngine);
        localHttpServer.start();
        canonEngine.start();
        registerCameraAvailabilityMonitor();
        registerDisplayRotationMonitor();

        // Build UI Layout
        FrameLayout rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#1A120E"));

        webView = new WebView(this);
        configureWebView(webView);
        rootLayout.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // Floating bottom-left bar: USB status badge + quick switcher button between Kiosk & Mingle Booth
        LinearLayout bottomBar = new LinearLayout(this);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);

        usbBadgeView = new TextView(this);
        usbBadgeView.setText("📷 USB kamera: Sambungkan kabel USB-C data");
        usbBadgeView.setTextColor(Color.WHITE);
        usbBadgeView.setTextSize(11f);
        usbBadgeView.setPadding(22, 10, 22, 10);
        usbBadgeView.setBackgroundColor(Color.argb(175, 28, 22, 18));
        usbBadgeView.setAlpha(0.78f);

        usbBadgeView.setOnClickListener(v -> showUsbDiagnosticsDialog());
        usbBadgeView.setOnLongClickListener(v -> {
            showOperatorConfigDialog();
            return true;
        });

        modeSwitchBtn = new TextView(this);
        modeSwitchBtn.setText("🖥️ Mode Kiosk");
        modeSwitchBtn.setTextColor(Color.WHITE);
        modeSwitchBtn.setTextSize(11.5f);
        modeSwitchBtn.setPadding(22, 10, 22, 10);
        modeSwitchBtn.setBackgroundColor(Color.argb(215, 46, 111, 105));
        LinearLayout.LayoutParams switchParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        switchParams.setMargins(12, 0, 0, 0);
        modeSwitchBtn.setOnClickListener(v -> toggleKioskOrMinglePage());

        bottomBar.addView(usbBadgeView);
        bottomBar.addView(modeSwitchBtn, switchParams);

        FrameLayout.LayoutParams badgeParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.START);
        badgeParams.setMargins(20, 20, 20, 16);

        rootLayout.addView(bottomBar, badgeParams);
        setContentView(rootLayout);

        requestRuntimeCameraPermissions();
        String initialUrl = getSavedKioskUrl();
        updateModeSwitchButton(initialUrl);
        webView.loadUrl(initialUrl);
    }

    private void showUsbDiagnosticsDialog() {
        final String report = "MAFAZA " + APP_VERSION + "\n" + canonEngine.getUsbDiagnosticsReport();
        new AlertDialog.Builder(this)
                .setTitle("Diagnostik Kamera USB")
                .setMessage(report)
                .setPositiveButton("Scan Ulang", (dialog, which) -> canonEngine.scanAndConnectIfAvailable())
                .setNeutralButton(isCurrentlyMinglePage ? "Ke Halaman Kiosk" : "Ke Halaman Mingle",
                        (dialog, which) -> toggleKioskOrMinglePage())
                .setNegativeButton("Salin & Tutup", (dialog, which) -> {
                    ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                    if (clipboard != null) {
                        clipboard.setPrimaryClip(ClipData.newPlainText("Diagnostik MAFAZA", report));
                        Toast.makeText(this, "Diagnostik disalin.", Toast.LENGTH_SHORT).show();
                    }
                })
                .show();
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void configureWebView(WebView wv) {
        WebSettings settings = wv.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setCacheMode(isNetworkConnected() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);

        // Allow HTTPS page (mafaza.galipatsistem.com) to fetch HTTP localhost bridge (http://127.0.0.1:19898)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        // Set Desktop User-Agent so public/js/kiosk.js automatically enables Canon USB 127.0.0.1:19898 polling
        // without modifying a single line of public/js/kiosk.js!
        settings.setUserAgentString(
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 MafazaKioskAPK/" + APP_VERSION);

        wv.addJavascriptInterface(new MafazaAndroidBridge(), "MafazaAndroidBridge");

        wv.setWebChromeClient(new WebChromeClient() {
            private Bitmap transparentPoster = null;

            @Override
            public Bitmap getDefaultVideoPoster() {
                if (transparentPoster == null) {
                    transparentPoster = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                }
                return transparentPoster;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                mainHandler.post(() -> {
                    try {
                        request.grant(request.getResources());
                    } catch (Exception ignored) {}
                });
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
                return super.onConsoleMessage(consoleMessage);
            }
        });

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                triedCacheFallback = false;
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isNetworkConnected()) {
                    view.getSettings().setCacheMode(WebSettings.LOAD_DEFAULT);
                }
                injectAndroidKioskBridge(view);
                updateModeSwitchButton(url);
                notifyWebViewDisplayRotation(true);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame() && !triedCacheFallback) {
                    triedCacheFallback = true;
                    String failingUrl = request.getUrl() != null ? request.getUrl().toString() : getSavedKioskUrl();
                    view.getSettings().setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                    view.loadUrl(failingUrl);
                    return;
                }
                super.onReceivedError(view, request, error);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 500 && !triedCacheFallback) {
                    triedCacheFallback = true;
                    String failingUrl = request.getUrl() != null ? request.getUrl().toString() : getSavedKioskUrl();
                    view.getSettings().setCacheMode(WebSettings.LOAD_CACHE_ELSE_NETWORK);
                    view.loadUrl(failingUrl);
                    return;
                }
                super.onReceivedHttpError(view, request, errorResponse);
            }
        });
    }

    private boolean isNetworkConnected() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            NetworkInfo info = cm.getActiveNetworkInfo();
            return info != null && info.isConnected();
        } catch (Throwable ignored) {
            return true;
        }
    }

    /**
     * Injects a lightweight runtime hook into the loaded page so that:
     * 1) When Canon USB is active on 127.0.0.1:19898, fetch('/api/camera/trigger-capture')
     *    automatically routes to http://127.0.0.1:19898/capture to fire the physical Canon EOS 1300D
     *    shutter + Godox CT-16 hotshoe flash and return the captured DSLR photo.
     * 2) window.print() invokes Android's native PrintManager so thermal/photo printers connected
     *    to Redmi Pad 2 work seamlessly.
     */
    private void injectAndroidKioskBridge(WebView view) {
        String js = "(function() {\n"
                + "  if (window.__mafazaApkBridgeInjected) return;\n"
                + "  window.__mafazaApkBridgeInjected = true;\n"
                + "  console.log('[MafazaKioskAPK v" + APP_VERSION + "] Native USB PTP & Direct Canvas LiveView Bridge Active');\n"
                + "  const TRANSPARENT_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';\n"
                + "  const origFetch = window.fetch.bind(window);\n"
                + "  window.fetch = async function(input, init) {\n"
                + "    try {\n"
                + "      const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');\n"
                + "      const isCanonActive = Boolean(window.kiosk && window.kiosk.canonUsbStreamActive && !window.kiosk.__mafazaPreferWebCamera);\n"
                + "      if (urlStr.indexOf('/api/camera/trigger-capture') !== -1 && isCanonActive) {\n"
                + "        return await origFetch('http://127.0.0.1:19898/capture', { method: 'POST', cache: 'no-store' });\n"
                + "      }\n"
                + "    } catch (e) {}\n"
                + "    return origFetch(input, init);\n"
                + "  };\n"
                + "  window.print = function() {\n"
                + "    if (window.MafazaAndroidBridge) {\n"
                + "      if (typeof window.MafazaAndroidBridge.printPageWithOptions === 'function') {\n"
                + "        let paper = '4x6'; let isLand = false;\n"
                + "        try {\n"
                + "          const st = document.getElementById('pbPageStyle');\n"
                + "          const txt = st ? (st.textContent || '') : '';\n"
                + "          const m = txt.match(/size:\\s*([0-9.]+)in\\s+([0-9.]+)in/i);\n"
                + "          if (m) {\n"
                + "            const w = parseFloat(m[1]) || 4; const h = parseFloat(m[2]) || 6;\n"
                + "            isLand = w > h;\n"
                + "            const mn = Math.min(w, h); const mx = Math.max(w, h);\n"
                + "            if (mn >= 4.9 && mx >= 6.9 && mx <= 7.2) paper = '5x7';\n"
                + "            else if (mx >= 10) paper = 'A4';\n"
                + "          }\n"
                + "        } catch (e) {}\n"
                + "        window.MafazaAndroidBridge.printPageWithOptions(paper, isLand);\n"
                + "        return;\n"
                + "      }\n"
                + "      if (typeof window.MafazaAndroidBridge.printPage === 'function') {\n"
                + "        window.MafazaAndroidBridge.printPage();\n"
                + "      }\n"
                + "    }\n"
                + "  };\n"
                + "  // Direct Canvas LiveView Overlay & Poster Suppressor for Android WebView\n"
                + "  setInterval(function() {\n"
                + "    const v = document.getElementById('videoFeed');\n"
                + "    const qv = document.getElementById('qrVideoFeed');\n"
                + "    if (v && v.getAttribute('poster') !== TRANSPARENT_GIF) v.setAttribute('poster', TRANSPARENT_GIF);\n"
                + "    if (qv && qv.getAttribute('poster') !== TRANSPARENT_GIF) qv.setAttribute('poster', TRANSPARENT_GIF);\n"
                + "    if (v && v.srcObject && v.paused) {\n"
                + "      v.play().catch(function(){});\n"
                + "    }\n"
                + "    const k = window.kiosk;\n"
                + "    const frame = document.getElementById('cameraRetroFrame');\n"
                + "    if (k && k.canonUsbCanvas && frame) {\n"
                + "      const c = k.canonUsbCanvas;\n"
                + "      if (k.canonUsbStreamActive) {\n"
                + "        if (c.parentElement !== frame) {\n"
                + "          c.id = 'canonUsbDirectCanvas';\n"
                + "          c.style.position = 'absolute';\n"
                + "          c.style.inset = '0';\n"
                + "          c.style.width = '100%';\n"
                + "          c.style.height = '100%';\n"
                + "          c.style.pointerEvents = 'none';\n"
                + "          c.style.zIndex = '2';\n"
                + "          frame.insertBefore(c, frame.firstChild);\n"
                + "        }\n"
                + "        c.style.display = 'block';\n"
                + "        if (v) {\n"
                + "          c.style.objectFit = v.style.objectFit || 'contain';\n"
                + "          c.style.transform = v.style.transform || 'scaleX(-1)';\n"
                + "          c.style.filter = v.style.filter || 'none';\n"
                + "        }\n"
                + "      } else if (c.parentElement) {\n"
                + "        c.style.display = 'none';\n"
                + "      }\n"
                + "    }\n"
                + "  }, 250);\n"
                + "})();";
        view.evaluateJavascript(js, null);
        // Ship the capture guard inside the APK so an older server page also receives
        // the fix immediately after updating the app.
        try (InputStream input = getAssets().open("usb-capture-guard.js")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int n;
            while ((n = input.read(buffer)) > 0) bytes.write(buffer, 0, n);
            view.evaluateJavascript(new String(bytes.toByteArray(), StandardCharsets.UTF_8), null);
        } catch (Exception error) {
            Toast.makeText(this, "Perbaikan pengambilan foto gagal dimuat. Buka ulang aplikasi.", Toast.LENGTH_LONG).show();
        }
    }

    public class MafazaAndroidBridge {
        @JavascriptInterface
        public String getCameraStatus() {
            return localHttpServer.buildStatusJson();
        }

        @JavascriptInterface
        public String getLiveViewFrame() {
            if (!canonEngine.hasLiveFrame()) return "";
            byte[] jpeg = canonEngine.getLatestLiveViewJpeg();
            if (jpeg == null) return "";
            return "data:image/jpeg;base64," + Base64.encodeToString(jpeg, Base64.NO_WRAP);
        }

        @JavascriptInterface
        public void printPage() {
            printPageWithOptions("4x6", false);
        }

        @JavascriptInterface
        public void printPageWithOptions(String paperSize, boolean landscape) {
            mainHandler.post(() -> {
                if (webView == null) return;
                PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                if (printManager != null) {
                    String jobName = "Mafaza_Photobooth_" + System.currentTimeMillis();
                    PrintDocumentAdapter printAdapter = webView.createPrintDocumentAdapter(jobName);
                    PrintAttributes.Builder builder = new PrintAttributes.Builder();
                    String key = paperSize == null ? "4x6" : paperSize.trim().toLowerCase();
                    PrintAttributes.MediaSize mediaSize = PrintAttributes.MediaSize.NA_INDEX_4X6;
                    if (key.contains("5r") || key.contains("5x7")) {
                        mediaSize = new PrintAttributes.MediaSize("MAFAZA_5R_5X7", "5R (5x7 in)", 5000, 7000);
                    } else if (key.contains("a4")) {
                        mediaSize = PrintAttributes.MediaSize.ISO_A4;
                    }
                    builder.setMediaSize(landscape ? mediaSize.asLandscape() : mediaSize.asPortrait());
                    builder.setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                    printManager.print(jobName, printAdapter, builder.build());
                }
            });
        }

        @JavascriptInterface
        public void rescanCanonUsb() {
            if (canonEngine != null) {
                canonEngine.scanAndConnectIfAvailable();
            }
        }

        @JavascriptInterface
        public int getDisplayRotationDegrees() {
            return MainActivity.this.getDisplayRotationDegrees();
        }

        @JavascriptInterface
        public boolean isDisplayPortrait() {
            return MainActivity.this.isDisplayCurrentlyPortrait();
        }
    }

    private int getDisplayRotationDegrees() {
        try {
            int rot = getWindowManager().getDefaultDisplay().getRotation();
            switch (rot) {
                case Surface.ROTATION_90: return 90;
                case Surface.ROTATION_180: return 180;
                case Surface.ROTATION_270: return 270;
                default: return 0;
            }
        } catch (Throwable ignored) {
            return 0;
        }
    }

    private boolean isDisplayCurrentlyPortrait() {
        try {
            return getResources().getConfiguration().orientation == Configuration.ORIENTATION_PORTRAIT;
        } catch (Throwable ignored) {
            int deg = getDisplayRotationDegrees();
            return deg == 90 || deg == 270;
        }
    }

    private void applyOrientationForPage(boolean isMingle) {
        try {
            int desired = isMingle
                    ? ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
                    : ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
            if (getRequestedOrientation() != desired) {
                setRequestedOrientation(desired);
            }
        } catch (Throwable ignored) {}
    }

    private void registerDisplayRotationMonitor() {
        try {
            displayManager = (DisplayManager) getSystemService(Context.DISPLAY_SERVICE);
            if (displayManager != null) {
                displayListener = new DisplayManager.DisplayListener() {
                    @Override
                    public void onDisplayAdded(int displayId) {}

                    @Override
                    public void onDisplayRemoved(int displayId) {}

                    @Override
                    public void onDisplayChanged(int displayId) {
                        notifyWebViewDisplayRotation(false);
                    }
                };
                displayManager.registerDisplayListener(displayListener, mainHandler);
            }
        } catch (Throwable ignored) {}
    }

    private void notifyWebViewDisplayRotation(boolean force) {
        mainHandler.post(() -> {
            if (webView == null) return;
            int deg = getDisplayRotationDegrees();
            boolean isPort = isDisplayCurrentlyPortrait();
            if (!force && deg == lastNotifiedDisplayDeg && isPort == lastNotifiedPortrait) {
                return;
            }
            lastNotifiedDisplayDeg = deg;
            lastNotifiedPortrait = isPort;
            webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('mafaza:display-rotation', { detail: { degrees: " + deg
                            + ", isPortrait: " + isPort + " } }));",
                    null);
        });
    }

    private void updateUsbBadge(boolean connected, String label) {
        if (usbBadgeView == null) return;
        if (connected) {
            usbBadgeView.setText("🟢 USB DSLR: " + label);
            usbBadgeView.setBackgroundColor(Color.argb(200, 22, 101, 52));
        } else {
            usbBadgeView.setText("📷 " + label);
            usbBadgeView.setBackgroundColor(Color.argb(175, 28, 22, 18));
        }
    }

    private void updateModeSwitchButton(String currentUrl) {
        mainHandler.post(() -> {
            isCurrentlyMinglePage = currentUrl != null && currentUrl.contains("/mingle");
            applyOrientationForPage(isCurrentlyMinglePage);
            if (modeSwitchBtn == null) return;
            if (isCurrentlyMinglePage) {
                modeSwitchBtn.setText("🖥️ Mode Kiosk");
                modeSwitchBtn.setBackgroundColor(Color.argb(215, 46, 111, 105));
            } else {
                modeSwitchBtn.setText("📸 Buka Mingle");
                modeSwitchBtn.setBackgroundColor(Color.argb(215, 212, 92, 78));
            }
        });
    }

    private String buildTargetModeUrl(boolean toMingle) {
        String raw = (webView != null && webView.getUrl() != null && webView.getUrl().startsWith("http"))
                ? webView.getUrl()
                : getSavedKioskUrl();
        try {
            URI u = new URI(raw);
            String origin = u.getScheme() + "://" + u.getAuthority();
            return origin + (toMingle ? "/mingle?fullscreen=1" : "/kiosk?fullscreen=1");
        } catch (Exception e) {
            return toMingle ? DEFAULT_MINGLE_URL : DEFAULT_KIOSK_URL;
        }
    }

    private void toggleKioskOrMinglePage() {
        if (webView == null) return;
        boolean goMingle = !isCurrentlyMinglePage;
        if (canonEngine != null) {
            canonEngine.setMingleListenMode(goMingle, false);
        }
        String target = buildTargetModeUrl(goMingle);
        updateModeSwitchButton(target);
        webView.loadUrl(target);
    }

    private void showOperatorConfigDialog() {
        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setText(getSavedKioskUrl());

        new AlertDialog.Builder(this)
                .setTitle("MAFAZA " + APP_VERSION + " · Pengaturan Kamera & USB")
                .setMessage(canonEngine.getUsbDiagnosticsReport() + "\n\nURL Halaman Awal (Default: Mingle):")
                .setView(input)
                .setPositiveButton("Simpan & Muat Ulang", (dialog, which) -> {
                    String newUrl = input.getText().toString().trim();
                    if (!newUrl.isEmpty()) {
                        saveKioskUrl(newUrl);
                        updateModeSwitchButton(newUrl);
                        webView.clearCache(true);
                        webView.loadUrl(newUrl);
                    }
                })
                .setNeutralButton(isCurrentlyMinglePage ? "Buka Kiosk (/kiosk)" : "Buka Mingle (/mingle)",
                        (dialog, which) -> toggleKioskOrMinglePage())
                .setNegativeButton("Batal", null)
                .show();
    }

    private String getSavedKioskUrl() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (!prefs.contains(KEY_KIOSK_URL)) {
            prefs.edit().putBoolean(KEY_START_URL_MIGRATED_MINGLE, true).apply();
            return DEFAULT_MINGLE_URL;
        }
        String saved = prefs.getString(KEY_KIOSK_URL, DEFAULT_MINGLE_URL);
        if (saved == null || saved.trim().isEmpty()) {
            return DEFAULT_MINGLE_URL;
        }
        if (!prefs.getBoolean(KEY_START_URL_MIGRATED_MINGLE, false)) {
            String trimmed = saved.trim();
            String migrated = trimmed;
            try {
                URI u = new URI(trimmed);
                String p = u.getPath() == null ? "" : u.getPath();
                if (p.isEmpty() || "/".equals(p) || "/kiosk".equals(p) || "/kiosk.html".equals(p)) {
                    migrated = u.getScheme() + "://" + u.getAuthority() + "/mingle?fullscreen=1";
                }
            } catch (Exception ignored) {
                if (trimmed.contains("/kiosk")) {
                    migrated = DEFAULT_MINGLE_URL;
                }
            }
            prefs.edit()
                    .putString(KEY_KIOSK_URL, migrated)
                    .putBoolean(KEY_START_URL_MIGRATED_MINGLE, true)
                    .apply();
            return migrated;
        }
        return saved;
    }

    private void saveKioskUrl(String url) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        prefs.edit()
                .putString(KEY_KIOSK_URL, url)
                .putBoolean(KEY_START_URL_MIGRATED_MINGLE, true)
                .apply();
    }

    private void requestRuntimeCameraPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            String[] perms = new String[]{
                    Manifest.permission.CAMERA,
                    Manifest.permission.RECORD_AUDIO
            };
            boolean needReq = false;
            for (String p : perms) {
                if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) {
                    needReq = true;
                    break;
                }
            }
            if (needReq) {
                requestPermissions(perms, REQ_PERMISSIONS);
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERMISSIONS) {
            notifyWebViewCameraInventoryChanged();
        }
    }

    private void registerCameraAvailabilityMonitor() {
        try {
            cameraManager = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
            if (cameraManager != null) {
                cameraAvailabilityCallback = new CameraManager.AvailabilityCallback() {
                    @Override
                    public void onCameraAvailable(String cameraId) {
                        notifyWebViewCameraInventoryChanged();
                    }

                    @Override
                    public void onCameraUnavailable(String cameraId) {
                        // Refresh list only on attach/detach transitions via WebView helper
                    }
                };
                cameraManager.registerAvailabilityCallback(cameraAvailabilityCallback, mainHandler);
            }
        } catch (Throwable ignored) {}
    }

    private void notifyWebViewCameraInventoryChanged() {
        mainHandler.post(() -> {
            if (webView != null) {
                webView.evaluateJavascript(
                        "if (window.kiosk && typeof window.kiosk.onNativeCameraInventoryChanged === 'function') { window.kiosk.onNativeCameraInventoryChanged(); } "
                                + "else if (window.kiosk && typeof window.kiosk.startCamera === 'function') { window.kiosk.startCamera(null, true); } "
                                + "if (window.mingle && typeof window.mingle.syncViewfinderForReadyScreen === 'function') { window.mingle.syncViewfinderForReadyScreen(); }",
                        null);
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        enableImmersiveFullscreen();
        notifyWebViewDisplayRotation(true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(intent.getAction())) {
            if (canonEngine != null) {
                canonEngine.scanAndConnectIfAvailable();
            }
            notifyWebViewCameraInventoryChanged();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        enableImmersiveFullscreen();
        notifyWebViewDisplayRotation(true);
        if (canonEngine != null && !canonEngine.isActive()) {
            canonEngine.scanAndConnectIfAvailable();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) enableImmersiveFullscreen();
    }

    private void enableImmersiveFullscreen() {
        View decorView = getWindow().getDecorView();
        decorView.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
                return true;
            }
            return true; // Lock back button in Kiosk mode
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        try {
            if (displayManager != null && displayListener != null) {
                displayManager.unregisterDisplayListener(displayListener);
            }
        } catch (Throwable ignored) {}
        try {
            if (cameraManager != null && cameraAvailabilityCallback != null) {
                cameraManager.unregisterAvailabilityCallback(cameraAvailabilityCallback);
            }
        } catch (Throwable ignored) {}
        if (localHttpServer != null) {
            localHttpServer.stop();
        }
        if (canonEngine != null) {
            canonEngine.stop();
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
