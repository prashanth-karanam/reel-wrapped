package com.reelwrapped.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.widget.FrameLayout;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_ORIGIN = "https://" + APP_HOST;
    private static final String IG_WEB_APP_ID = "936619743392459";
    private static final String IG_ASBD_ID = "359341";
    private static final String IG_ANDROID_UA =
            "Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; panther; gs201; en_US; 571888687)";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final String TAG = "ReelWrappedLogin";
    private static final long LOGIN_TIMEOUT_MS = 5 * 60 * 1000L;
    private static final long POLL_INTERVAL_MS = 400L;

    private WebView mainWebView;
    private Button updateBubble;
    private String pendingUpdateUrl = "";
    private volatile String pendingUpdateJson = "";
    private ValueCallback<Uri[]> filePathCallback;
    private Dialog loginDialog;
    private LoginSession activeLoginSession;
    private final java.util.concurrent.ConcurrentHashMap<String, String> asyncResults =
            new java.util.concurrent.ConcurrentHashMap<>();
    private String cachedMobileWebUa =
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        mainWebView = new WebView(this);

        // Keep a small update bubble above the web content.
        FrameLayout root = new FrameLayout(this);
        root.addView(mainWebView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        updateBubble = new Button(this);
        updateBubble.setText("Update available");
        updateBubble.setAllCaps(false);
        updateBubble.setVisibility(View.GONE);
        FrameLayout.LayoutParams bubbleParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bubbleParams.gravity = Gravity.BOTTOM | Gravity.END;
        bubbleParams.setMargins(0, 0, 24, 96);
        updateBubble.setLayoutParams(bubbleParams);
        updateBubble.setOnClickListener(v -> {
            if (pendingUpdateUrl != null && !pendingUpdateUrl.isEmpty()) {
                startUpdateDownload(pendingUpdateUrl);
            }
        });
        root.addView(updateBubble);
        setContentView(root);

        WebSettings settings = mainWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        String rawUa = settings.getUserAgentString();
        if (rawUa != null && !rawUa.isEmpty()) {
            cachedMobileWebUa = rawUa.replace("; wv)", ")");
        }

        mainWebView.addJavascriptInterface(new AndroidBridge(), "AndroidReelWrapped");

        mainWebView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null) path = "/";
                    if ("/api/ig/media-proxy".equals(path)) {
                        return handleMediaProxy(uri.getQueryParameter("url"), request.getRequestHeaders());
                    }
                    if (path.startsWith("/api/android-async/")) {
                        String reqId = path.substring("/api/android-async/".length());
                        String json = asyncResults.remove(reqId);
                        if (json == null) json = "";
                        return new WebResourceResponse(
                                "application/json",
                                "UTF-8",
                                200,
                                "OK",
                                null,
                                new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8))
                        );
                    }
                    return serveBundledAsset(path);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                String pending = pendingUpdateJson;
                if (pending != null && !pending.isEmpty()) {
                    String js = "window.__onNativeUpdateManifest && window.__onNativeUpdateManifest("
                            + JSONObject.quote(pending) + ");";
                    view.evaluateJavascript(js, null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    openExternally(uri);
                    return true;
                }
                return false;
            }
        });

        mainWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m != null && m.message() != null) {
                    String msg = m.message();
                    if (msg.contains("[RW]")
                            || m.messageLevel() == ConsoleMessage.MessageLevel.ERROR
                            || m.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
                        Log.i(TAG, "JS[" + m.messageLevel() + "]: " + msg);
                    }
                }
                return super.onConsoleMessage(m);
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams fileChooserParams
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(Intent.createChooser(intent, "Select ZIP or JSON export"), FILE_CHOOSER_REQ);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        mainWebView.loadUrl(APP_ORIGIN + "/index.html");
    }

    private long lastUpdateCheckMs = 0L;
    private File pendingInstallApk = null;
    private final AtomicBoolean updateDownloadRunning = new AtomicBoolean(false);

    @Override
    protected void onResume() {
        super.onResume();
        if (pendingInstallApk != null && pendingInstallApk.exists()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                File toInstall = pendingInstallApk;
                pendingInstallApk = null;
                launchApkInstaller(toInstall);
            }
        }
        long now = System.currentTimeMillis();
        if (lastUpdateCheckMs == 0L || now - lastUpdateCheckMs > 60 * 1000L) {
            checkForAppUpdate();
            if (mainWebView != null) {
                mainWebView.post(() -> mainWebView.evaluateJavascript(
                        "window.__rwCheckForUpdate && window.__rwCheckForUpdate();", null));
            }
        }
    }

    private int compareVersionNames(String remote, String local) {
        String[] a = (remote == null ? "" : remote).trim().replaceFirst("^[vV]", "").split("\\.");
        String[] b = (local == null ? "" : local).trim().replaceFirst("^[vV]", "").split("\\.");
        int len = Math.max(a.length, b.length);
        for (int i = 0; i < len; i++) {
            int av = 0;
            int bv = 0;
            try {
                if (i < a.length) {
                    String digits = a[i].replaceAll("^(\\d+).*$", "$1");
                    if (!digits.isEmpty() && Character.isDigit(digits.charAt(0))) av = Integer.parseInt(digits);
                }
            } catch (Exception ignored) {
            }
            try {
                if (i < b.length) {
                    String digits = b[i].replaceAll("^(\\d+).*$", "$1");
                    if (!digits.isEmpty() && Character.isDigit(digits.charAt(0))) bv = Integer.parseInt(digits);
                }
            } catch (Exception ignored) {
            }
            if (av != bv) return av > bv ? 1 : -1;
        }
        return 0;
    }

    private String httpGetJsonFollowingRedirects(String initialUrl) {
        HttpURLConnection conn = null;
        try {
            String currentUrl = initialUrl;
            for (int hop = 0; hop < 5; hop++) {
                URL u = new URL(currentUrl);
                conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setUseCaches(false);
                conn.setConnectTimeout(9000);
                conn.setReadTimeout(9000);
                conn.setRequestProperty("User-Agent", "InstaOne-Updater");
                conn.setRequestProperty("Accept", "application/json");
                conn.setRequestProperty("Cache-Control", "no-cache");
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || loc.isEmpty()) return null;
                    currentUrl = new URL(u, loc).toString();
                    continue;
                }
                if (code < 200 || code >= 300) return null;
                String body = readStreamUtf8(conn.getInputStream());
                if (body == null || body.isEmpty()) return null;
                new JSONObject(body);
                return body;
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    private String fetchUpdateManifestBody() {
        long t = System.currentTimeMillis();
        String[] urls = new String[]{
                "https://raw.githubusercontent.com/prashanth-karanam/reel-wrapped/main/update.json?t=" + t,
                "https://github.com/prashanth-karanam/reel-wrapped/raw/main/update.json?t=" + t,
                "https://api.github.com/repos/prashanth-karanam/reel-wrapped/releases/latest"
        };
        for (String url : urls) {
            String body = httpGetJsonFollowingRedirects(url);
            if (body != null && !body.isEmpty()) {
                return body;
            }
        }
        return null;
    }

    // Single editable update source: update.json in the GitHub repo (with /releases/latest fallback).
    private void checkForAppUpdate() {
        lastUpdateCheckMs = System.currentTimeMillis();
        new Thread(() -> {
            try {
                String body = fetchUpdateManifestBody();
                if (body == null || body.isEmpty()) return;
                JSONObject json = new JSONObject(body);
                int remoteCode = json.optInt("versionCode", 0);
                String apkUrl = json.optString("apkUrl", "");
                if (apkUrl.isEmpty()) apkUrl = json.optString("latestApkUrl", "");
                String versionName = json.optString("versionName", "");
                if (apkUrl.isEmpty() && json.has("assets")) {
                    versionName = json.optString("tag_name", "").replaceFirst("^[vV]", "");
                    String relBody = json.optString("body", "");
                    java.util.regex.Matcher m = java.util.regex.Pattern
                            .compile("versionCode\\s*[:=]\\s*(\\d+)", java.util.regex.Pattern.CASE_INSENSITIVE)
                            .matcher(relBody);
                    if (m.find()) {
                        try {
                            remoteCode = Integer.parseInt(m.group(1));
                        } catch (Exception ignored) {
                        }
                    }
                    org.json.JSONArray assets = json.optJSONArray("assets");
                    if (assets != null) {
                        for (int i = 0; i < assets.length(); i++) {
                            JSONObject asset = assets.optJSONObject(i);
                            if (asset == null) continue;
                            String aName = asset.optString("name", "");
                            String dl = asset.optString("browser_download_url", "");
                            if (aName.endsWith(".apk") && !dl.isEmpty()) {
                                apkUrl = dl;
                                if (aName.startsWith("instaone-v")) break;
                            }
                        }
                    }
                }
                android.content.pm.PackageInfo pkgInfo = getPackageManager()
                        .getPackageInfo(getPackageName(), 0);
                int localCode = pkgInfo.versionCode;
                String localName = pkgInfo.versionName != null ? pkgInfo.versionName : "";
                boolean newerByCode = remoteCode > localCode;
                boolean newerByName = remoteCode <= 0
                        && !versionName.isEmpty()
                        && compareVersionNames(versionName, localName) > 0;
                if ((!newerByCode && !newerByName) || apkUrl.isEmpty()) return;
                pendingUpdateUrl = apkUrl;
                pendingUpdateJson = body;
                final String finalVersionName = versionName;
                final String finalBody = body;
                runOnUiThread(() -> {
                    if (isFinishing()) return;
                    if (mainWebView != null) {
                        mainWebView.evaluateJavascript(
                                "window.__onNativeUpdateManifest && window.__onNativeUpdateManifest("
                                        + JSONObject.quote(finalBody) + ");",
                                null);
                        mainWebView.evaluateJavascript(
                                "window.__rwCheckForUpdate && window.__rwCheckForUpdate();", null);
                    } else {
                        if (!finalVersionName.isEmpty()) {
                            updateBubble.setText("Update v" + finalVersionName);
                        }
                        updateBubble.setVisibility(View.VISIBLE);
                    }
                });
            } catch (Exception ignored) {
            }
        }).start();
    }

    private void openUrl(String url) {
        if (url == null || url.isEmpty()) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
    }

    private void emitUpdateProgress(String status, int progress, String message) {
        if (mainWebView == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("status", status);
            obj.put("progress", progress);
            if (message != null && !message.isEmpty()) obj.put("message", message);
            String js = "window.__onAndroidUpdateProgress && window.__onAndroidUpdateProgress("
                    + JSONObject.quote(obj.toString()) + ");";
            mainWebView.post(() -> mainWebView.evaluateJavascript(js, null));
        } catch (Exception ignored) {
        }
    }

    private void launchApkInstaller(File apkFile) {
        if (apkFile == null || !apkFile.exists()) {
            emitUpdateProgress("error", 0, "Downloaded APK file is missing.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            pendingInstallApk = apkFile;
            emitUpdateProgress("permission_required", 100,
                    "Allow InstaOne to install unknown apps, then come back to continue.");
            try {
                Intent permIntent = new Intent(
                        android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())
                );
                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(permIntent);
            } catch (Exception e) {
                emitUpdateProgress("error", 0, "Enable 'Install unknown apps' for InstaOne in Settings.");
            }
            return;
        }
        try {
            Uri contentUri = Uri.parse("content://" + getPackageName() + ".apkprovider/" + ApkFileProvider.UPDATE_FILE_NAME);
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(installIntent);
            emitUpdateProgress("installing", 100, "Installer opened. Tap Update to finish.");
        } catch (Exception e) {
            emitUpdateProgress("error", 0, "Could not open installer: " + e.getMessage());
        }
    }

    private void startUpdateDownload(String apkUrl) {
        if (apkUrl == null || !apkUrl.startsWith("https://")) {
            emitUpdateProgress("error", 0, "Invalid update URL.");
            return;
        }
        if (!updateDownloadRunning.compareAndSet(false, true)) return;
        emitUpdateProgress("downloading", 0, "Connecting to GitHub...");
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String currentUrl = apkUrl;
                for (int hop = 0; hop < 6; hop++) {
                    URL u = new URL(currentUrl);
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "InstaOne-Updater");
                    int code = conn.getResponseCode();
                    if (code >= 300 && code < 400) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (loc == null || loc.isEmpty()) throw new Exception("Empty redirect");
                        currentUrl = new URL(u, loc).toString();
                        continue;
                    }
                    if (code >= 400) {
                        throw new Exception("HTTP " + code);
                    }
                    break;
                }
                if (conn == null) throw new Exception("Download failed");

                long totalBytes = conn.getContentLengthLong();
                File dir = new File(getCacheDir(), "updates");
                if (!dir.exists()) dir.mkdirs();
                File tempFile = new File(dir, ApkFileProvider.UPDATE_FILE_NAME + ".part");
                File finalFile = new File(dir, ApkFileProvider.UPDATE_FILE_NAME);
                if (tempFile.exists()) tempFile.delete();

                long downloaded = 0L;
                int lastPct = -1;
                byte[] buf = new byte[16384];
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                        downloaded += n;
                        if (totalBytes > 0) {
                            int pct = (int) Math.min(99, (downloaded * 100L) / totalBytes);
                            if (pct != lastPct && (pct % 4 == 0 || pct >= 98)) {
                                lastPct = pct;
                                emitUpdateProgress("downloading", pct, "Downloading update (" + pct + "%)...");
                            }
                        }
                    }
                }
                if (downloaded < 100_000L) {
                    throw new Exception("Downloaded file too small");
                }
                if (finalFile.exists()) finalFile.delete();
                if (!tempFile.renameTo(finalFile)) {
                    throw new Exception("Could not save update file");
                }
                runOnUiThread(() -> launchApkInstaller(finalFile));
            } catch (Exception e) {
                emitUpdateProgress("error", 0, e.getMessage() != null ? e.getMessage() : "Download failed.");
            } finally {
                if (conn != null) conn.disconnect();
                updateDownloadRunning.set(false);
            }
        }).start();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_CHOOSER_REQ || filePathCallback == null) return;

        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clipData = data.getClipData();
            if (clipData != null && clipData.getItemCount() > 0) {
                results = new Uri[clipData.getItemCount()];
                for (int i = 0; i < clipData.getItemCount(); i++) {
                    results[i] = clipData.getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (loginDialog != null && loginDialog.isShowing()) {
            if (activeLoginSession != null) {
                activeLoginSession.cancel();
            } else {
                loginDialog.dismiss();
            }
            return;
        }
        if (mainWebView != null && mainWebView.canGoBack()) {
            mainWebView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        destroyFeedWebView();
        destroyCommentsWebView();
        destroyWatchWebView();
        destroyFollowWebView();
        if (activeLoginSession != null) {
            activeLoginSession.dismissSilently();
            activeLoginSession = null;
        }
        if (loginDialog != null && loginDialog.isShowing()) {
            loginDialog.dismiss();
        }
        loginDialog = null;
        super.onDestroy();
    }

    private void openExternally(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
            Toast.makeText(this, "No app can open this link.", Toast.LENGTH_SHORT).show();
        }
    }

    private WebResourceResponse serveBundledAsset(String reqPath) {
        String cleanPath = reqPath.startsWith("/") ? reqPath.substring(1) : reqPath;
        if (cleanPath.isEmpty()) cleanPath = "index.html";
        if (cleanPath.contains("..")) {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null,
                    new ByteArrayInputStream("Forbidden".getBytes(StandardCharsets.UTF_8)));
        }

        String assetPath = "web/" + cleanPath;
        InputStream stream = null;
        try {
            stream = getAssets().open(assetPath);
        } catch (Exception e) {
            try {
                cleanPath = "index.html";
                stream = getAssets().open("web/index.html");
            } catch (Exception e2) {
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                        new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
            }
        }
        return new WebResourceResponse(guessMimeType(cleanPath), "UTF-8", stream);
    }

    private String guessMimeType(String filePath) {
        String lower = filePath.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private boolean isAllowedMediaHost(String host) {
        if (host == null) return false;
        String lower = host.toLowerCase(Locale.US);
        return lower.equals("cdninstagram.com") || lower.endsWith(".cdninstagram.com")
                || lower.equals("fbcdn.net") || lower.endsWith(".fbcdn.net")
                || lower.equals("instagram.com") || lower.endsWith(".instagram.com");
    }

    private WebResourceResponse handleMediaProxy(String targetUrl, Map<String, String> reqHeaders) {
        if (targetUrl == null || !targetUrl.startsWith("https://")) {
            return new WebResourceResponse("text/plain", "UTF-8", 400, "Bad Request", null,
                    new ByteArrayInputStream(new byte[0]));
        }
        String rangeHeader = null;
        if (reqHeaders != null) {
            for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                if ("range".equalsIgnoreCase(e.getKey())) {
                    rangeHeader = e.getValue();
                    break;
                }
            }
        }
        try {
            String currentUrl = targetUrl;
            for (int depth = 0; depth < 4; depth++) {
                URL u = new URL(currentUrl);
                if (!"https".equalsIgnoreCase(u.getProtocol()) || !isAllowedMediaHost(u.getHost())) {
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null,
                            new ByteArrayInputStream(new byte[0]));
                }
                HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(20000);
                conn.setRequestProperty("User-Agent", cachedMobileWebUa);
                conn.setRequestProperty("Referer", "https://www.instagram.com/");
                if (rangeHeader != null && !rangeHeader.isEmpty()) {
                    conn.setRequestProperty("Range", rangeHeader);
                }
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null) break;
                    currentUrl = new URL(u, loc).toString();
                    continue;
                }
                String contentType = conn.getContentType();
                if (contentType == null) contentType = "application/octet-stream";
                int semi = contentType.indexOf(';');
                if (semi > 0) contentType = contentType.substring(0, semi).trim();
                Map<String, String> respHeaders = new LinkedHashMap<>();
                respHeaders.put("Access-Control-Allow-Origin", "*");
                String acceptRanges = conn.getHeaderField("Accept-Ranges");
                respHeaders.put("Accept-Ranges", acceptRanges != null ? acceptRanges : "bytes");
                String contentRange = conn.getHeaderField("Content-Range");
                if (contentRange != null && !contentRange.isEmpty()) {
                    respHeaders.put("Content-Range", contentRange);
                }
                String contentLength = conn.getHeaderField("Content-Length");
                if (contentLength != null && !contentLength.isEmpty()) {
                    respHeaders.put("Content-Length", contentLength);
                }
                String reason = code == 206 ? "Partial Content" : "OK";
                InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                return new WebResourceResponse(contentType, null, code, reason, respHeaders, in);
            }
        } catch (Exception ignored) {
        }
        return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway", null,
                new ByteArrayInputStream(new byte[0]));
    }

    private static String shortcodeToMediaId(String shortcode) {
        if (shortcode == null || shortcode.isEmpty()) return "";
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        java.math.BigInteger id = java.math.BigInteger.ZERO;
        java.math.BigInteger base = java.math.BigInteger.valueOf(64);
        for (int i = 0; i < shortcode.length(); i++) {
            int idx = alphabet.indexOf(shortcode.charAt(i));
            if (idx < 0) return "";
            id = id.multiply(base).add(java.math.BigInteger.valueOf(idx));
        }
        return id.toString();
    }

    private static String firstVideoUrlFromMediaItem(JSONObject item) {
        if (item == null) return "";
        org.json.JSONArray videos = item.optJSONArray("video_versions");
        if (videos != null && videos.length() > 0) {
            JSONObject v = videos.optJSONObject(0);
            if (v != null && !v.optString("url", "").isEmpty()) {
                return v.optString("url", "");
            }
        }
        org.json.JSONArray carousel = item.optJSONArray("carousel_media");
        if (carousel != null) {
            for (int i = 0; i < carousel.length(); i++) {
                String nested = firstVideoUrlFromMediaItem(carousel.optJSONObject(i));
                if (!nested.isEmpty()) return nested;
            }
        }
        return item.optString("video_url", "");
    }

    private static String unescapeJsonUrl(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        return raw.replace("\\/", "/").replace("\\u0026", "&").replace("&amp;", "&");
    }

    private String resolveReelVideoUrl(String shortcode, String cookies) {
        String cleanCode = shortcode == null ? "" : shortcode.replaceAll("[^A-Za-z0-9_-]", "");
        if (cleanCode.isEmpty()) return "";
        String mediaId = shortcodeToMediaId(cleanCode);
        if (!mediaId.isEmpty() && cookies != null && !cookies.isEmpty()) {
            String[] hosts = new String[]{"https://www.instagram.com/", "https://i.instagram.com/"};
            for (String host : hosts) {
                ApiResult r = fetchApi(host, "api/v1/media/" + mediaId + "/info/", cookies);
                if (r.status == 200 && r.isJson()) {
                    try {
                        JSONObject root = new JSONObject(r.body);
                        org.json.JSONArray items = root.optJSONArray("items");
                        if (items != null && items.length() > 0) {
                            String vUrl = firstVideoUrlFromMediaItem(items.optJSONObject(0));
                            if (vUrl.startsWith("https://")) return vUrl;
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
        }
        // Fallback: embed / reel page HTML with signed-in cookies when available.
        String[] pageUrls = new String[]{
                "https://www.instagram.com/reel/" + cleanCode + "/embed/captioned/",
                "https://www.instagram.com/reel/" + cleanCode + "/"
        };
        for (String pageUrl : pageUrls) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(pageUrl).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(12000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", cachedMobileWebUa);
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
                conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }
                int status = conn.getResponseCode();
                if (status >= 400) continue;
                String html = readStreamUtf8(conn.getInputStream());
                String found = firstGroup("\"video_url\"\\s*:\\s*\"(https:[^\"]+)\"", html);
                if (found == null) {
                    found = firstGroup("\"playback_url\"\\s*:\\s*\"(https:[^\"]+)\"", html);
                }
                if (found == null) {
                    found = firstGroup("<meta[^>]+property=\"og:video(?::secure_url)?\"[^>]+content=\"(https:[^\"]+)\"", html);
                }
                if (found != null) {
                    String unescaped = unescapeJsonUrl(found);
                    if (unescaped.startsWith("https://")) return unescaped;
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return "";
    }

    private static String extractCookieValue(String cookieHeader, String targetName) {
        if (cookieHeader == null) return "";
        for (String part : cookieHeader.split(";")) {
            int eq = part.indexOf('=');
            if (eq <= 0) continue;
            String k = part.substring(0, eq).trim();
            if (targetName.equals(k)) {
                return part.substring(eq + 1).trim();
            }
        }
        return "";
    }

    private static String cookieNamesOnly(String header) {
        if (header == null || header.isEmpty()) return "(none)";
        StringBuilder sb = new StringBuilder();
        for (String part : header.split(";")) {
            int eq = part.indexOf('=');
            if (eq <= 0) continue;
            if (sb.length() > 0) sb.append(",");
            sb.append(part.substring(0, eq).trim());
        }
        return sb.length() == 0 ? "(none)" : sb.toString();
    }

    private static void mergeCookieHeader(Map<String, String> into, String header) {
        if (header == null || header.isEmpty()) return;
        for (String part : header.split(";")) {
            int eq = part.indexOf('=');
            if (eq <= 0) continue;
            String k = part.substring(0, eq).trim();
            String v = part.substring(eq + 1).trim();
            if (k.isEmpty() || v.isEmpty()) continue;
            into.put(k, v);
        }
    }

    private String readInstagramCookies() {
        LinkedHashMap<String, String> jar = new LinkedHashMap<>();
        CookieManager cm = CookieManager.getInstance();
        // Mobile host first, web host last so the web values win.
        mergeCookieHeader(jar, cm.getCookie("https://i.instagram.com"));
        mergeCookieHeader(jar, cm.getCookie("https://www.instagram.com"));
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : jar.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append('=').append(e.getValue());
        }
        return sb.toString();
    }

    private static boolean isInstagramHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.US);
        return h.equals("instagram.com") || h.endsWith(".instagram.com");
    }

    private static boolean isFacebookHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.US);
        return h.equals("facebook.com") || h.endsWith(".facebook.com")
                || h.equals("fb.com") || h.endsWith(".fb.com")
                || h.equals("fbcdn.net") || h.endsWith(".fbcdn.net")
                || h.equals("cdninstagram.com") || h.endsWith(".cdninstagram.com");
    }

    private static boolean isAuthenticatedInstagramUrl(String urlStr) {
        try {
            Uri uri = Uri.parse(urlStr);
            String host = uri.getHost();
            if (host == null) return false;
            String lowerHost = host.toLowerCase(Locale.US);
            if (!lowerHost.equals("www.instagram.com") && !lowerHost.equals("instagram.com")
                    && !lowerHost.equals("m.instagram.com")) {
                return false;
            }
            String p = uri.getPath();
            if (p == null) p = "/";
            String lowerPath = p.toLowerCase(Locale.US);
            if (lowerPath.contains("/two_factor")
                    || lowerPath.contains("/two-factor")
                    || lowerPath.startsWith("/accounts/login")
                    || lowerPath.startsWith("/accounts/emailsignup")
                    || lowerPath.startsWith("/accounts/password")
                    || lowerPath.startsWith("/accounts/signup")
                    || lowerPath.startsWith("/challenge")
                    || lowerPath.startsWith("/checkpoint")
                    || lowerPath.startsWith("/accounts/suspended")
                    || lowerPath.startsWith("/consent")
                    || lowerPath.startsWith("/privacy/checks")
                    || lowerPath.equals("/login")
                    || lowerPath.equals("/login/")) {
                return false;
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void emitLoginResultToJs(JSONObject payload) {
        final String js = "window.__onAndroidInstagramLoginResult && window.__onAndroidInstagramLoginResult("
                + JSONObject.quote(payload.toString()) + ");";
        runOnUiThread(() -> {
            if (mainWebView != null) {
                mainWebView.evaluateJavascript(js, null);
            }
        });
    }

    private void applyWebHeaders(HttpURLConnection conn, String cookies, String csrf) {
        conn.setRequestProperty("User-Agent", cachedMobileWebUa);
        conn.setRequestProperty("Accept", "*/*");
        conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
        conn.setRequestProperty("X-IG-App-ID", IG_WEB_APP_ID);
        conn.setRequestProperty("X-ASBD-ID", IG_ASBD_ID);
        conn.setRequestProperty("X-IG-WWW-Claim", "0");
        conn.setRequestProperty("X-Requested-With", "XMLHttpRequest");
        conn.setRequestProperty("Referer", "https://www.instagram.com/");
        conn.setRequestProperty("Sec-Fetch-Dest", "empty");
        conn.setRequestProperty("Sec-Fetch-Mode", "cors");
        conn.setRequestProperty("Sec-Fetch-Site", "same-origin");
        conn.setRequestProperty("Cookie", cookies);
        if (csrf != null && !csrf.isEmpty()) {
            conn.setRequestProperty("X-CSRFToken", csrf);
        }
        try {
            conn.setRequestProperty("Origin", "https://www.instagram.com");
        } catch (Exception ignored) {
        }
    }

    private static final class ApiResult {
        final int status;
        final String body;

        ApiResult(int status, String body) {
            this.status = status;
            this.body = body;
            Log.i(TAG, "API status=" + status + " body=" + (body == null ? "" : body.substring(0, Math.min(body.length(), 160))));
        }

        boolean isJson() {
            return body != null && body.trim().startsWith("{");
        }
    }

    private void applyAndroidApiHeaders(HttpURLConnection conn, String cookies, String csrf) {
        conn.setRequestProperty("User-Agent", IG_ANDROID_UA);
        conn.setRequestProperty("Accept", "*/*");
        conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
        conn.setRequestProperty("X-IG-App-ID", IG_WEB_APP_ID);
        conn.setRequestProperty("X-ASBD-ID", IG_ASBD_ID);
        conn.setRequestProperty("X-IG-WWW-Claim", "0");
        conn.setRequestProperty("Sec-Fetch-Dest", "empty");
        conn.setRequestProperty("Sec-Fetch-Mode", "cors");
        conn.setRequestProperty("Sec-Fetch-Site", "none");
        conn.setRequestProperty("Cookie", cookies);
        if (csrf != null && !csrf.isEmpty()) {
            conn.setRequestProperty("X-CSRFToken", csrf);
        }
    }

    private ApiResult fetchApi(String base, String path, String cookies) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(base + path);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(15000);
            conn.setInstanceFollowRedirects(true);
            String csrf = extractCookieValue(cookies, "csrftoken");
            if (base != null && base.contains("i.instagram.com")) {
                applyAndroidApiHeaders(conn, cookies, csrf);
            } else {
                applyWebHeaders(conn, cookies, csrf);
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            return new ApiResult(status, readStreamUtf8(in));
        } catch (Exception e) {
            return new ApiResult(0, e.getMessage() != null ? e.getMessage() : "");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // ---- Instagram web GraphQL transport ---------------------------------
    // Instagram removed the legacy /api/v1/direct_v2/* REST routes for logged-in
    // web sessions: www.instagram.com answers 404 and i.instagram.com answers
    // 400 "Prompt has contribution" (mobile-app clients only). The web client
    // now reads DMs through persisted Relay GraphQL queries served from
    // www.instagram.com/api/graphql, so the inbox has to be fetched the same way.
    private static final String IG_GRAPHQL_URL = "https://www.instagram.com/api/graphql";
    private static final String IG_INBOX_PAGE_URL = "https://www.instagram.com/direct/inbox/";
    private static final long GRAPHQL_TOKEN_TTL_MS = 10 * 60 * 1000L;

    private JSONObject graphqlTokens;
    private long graphqlTokensFetchedAt;
    private String graphqlTokensCookie;
    private String graphqlViewerName = "";

    private static String firstGroup(String pattern, String text) {
        if (text == null || text.isEmpty()) return null;
        try {
            java.util.regex.Matcher m = java.util.regex.Pattern.compile(pattern).matcher(text);
            if (m.find()) return m.group(1);
        } catch (Exception ignored) {
        }
        return null;
    }

    /**
     * The GraphQL endpoint needs page-scoped tokens that only exist in the HTML of
     * the signed-in inbox page. They are cached for ten minutes.
     */
    private synchronized JSONObject ensureGraphqlTokens(String cookies, boolean force) {
        if (!force && graphqlTokens != null && cookies.equals(graphqlTokensCookie)
                && System.currentTimeMillis() - graphqlTokensFetchedAt < GRAPHQL_TOKEN_TTL_MS) {
            return graphqlTokens;
        }
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(IG_INBOX_PAGE_URL).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(15000);
            conn.setInstanceFollowRedirects(true);
            applyWebHeaders(conn, cookies, extractCookieValue(cookies, "csrftoken"));
            conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String html = readStreamUtf8(in);
            if (html == null || html.isEmpty()) {
                Log.w(TAG, "graphql tokens: empty inbox page, status=" + status);
                return null;
            }

            String dtsg = firstGroup("\"DTSGInitialData\",\\[\\],\\{\"token\":\"([^\"]+)\"", html);
            String lsd = firstGroup("\"LSD\",\\[\\],\\{\"token\":\"([^\"]+)\"", html);
            if (dtsg == null || lsd == null) {
                Log.w(TAG, "graphql tokens: page did not contain DTSG/LSD (status=" + status
                        + ", len=" + html.length() + ")");
                return null;
            }

            JSONObject tokens = new JSONObject();
            tokens.put("dtsg", dtsg);
            tokens.put("lsd", lsd);
            tokens.put("actor", nullToEmpty(firstGroup("\"actorID\":\"(\\d+)\"", html)));
            tokens.put("rev", nullToEmpty(firstGroup("\"server_revision\":(\\d+)", html)));
            tokens.put("hs", nullToEmpty(firstGroup("\"haste_session\":\"([^\"]+)\"", html)));
            tokens.put("hsi", nullToEmpty(firstGroup("\"hsi\":\"([^\"]+)\"", html)));
            tokens.put("spinT", nullToEmpty(firstGroup("\"__spin_t\":(\\d+)", html)));
            String viewer = firstGroup("\"username\":\"([^\"]+)\",\"is_supervised_user\"", html);
            if (viewer != null) graphqlViewerName = viewer;

            graphqlTokens = tokens;
            graphqlTokensCookie = cookies;
            graphqlTokensFetchedAt = System.currentTimeMillis();
            Log.i(TAG, "graphql tokens ready (viewer=" + graphqlViewerName + ")");
            return tokens;
        } catch (Exception e) {
            Log.w(TAG, "graphql tokens failed: " + e);
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String nullToEmpty(String v) {
        return v == null ? "" : v;
    }

    private static void appendForm(StringBuilder sb, String key, String value) {
        if (value == null) value = "";
        if (sb.length() > 0) sb.append('&');
        try {
            sb.append(java.net.URLEncoder.encode(key, "UTF-8"))
                    .append('=')
                    .append(java.net.URLEncoder.encode(value, "UTF-8"));
        } catch (Exception ignored) {
        }
    }

    private String postGraphql(String friendlyName, String docId, String variablesJson,
                               String cookies, boolean refreshTokens) {
        JSONObject tokens = ensureGraphqlTokens(cookies, refreshTokens);
        if (tokens == null) return null;

        String dtsg = tokens.optString("dtsg");
        int jazoestSum = 0;
        for (int i = 0; i < dtsg.length(); i++) jazoestSum += dtsg.charAt(i);

        StringBuilder form = new StringBuilder();
        appendForm(form, "av", tokens.optString("actor"));
        appendForm(form, "__d", "www");
        appendForm(form, "__user", "0");
        appendForm(form, "__a", "1");
        appendForm(form, "__req", Integer.toHexString(1 + (int) (Math.random() * 900)));
        appendForm(form, "__hs", tokens.optString("hs"));
        appendForm(form, "dpr", "1");
        appendForm(form, "__ccg", "EXCELLENT");
        appendForm(form, "__rev", tokens.optString("rev"));
        appendForm(form, "__hsi", tokens.optString("hsi"));
        appendForm(form, "__comet_req", "7");
        appendForm(form, "fb_dtsg", dtsg);
        appendForm(form, "jazoest", "2" + jazoestSum);
        appendForm(form, "lsd", tokens.optString("lsd"));
        appendForm(form, "__spin_r", tokens.optString("rev"));
        appendForm(form, "__spin_b", "trunk");
        appendForm(form, "__spin_t", tokens.optString("spinT"));
        appendForm(form, "fb_api_caller_class", "RelayModern");
        appendForm(form, "fb_api_req_friendly_name", friendlyName);
        appendForm(form, "server_timestamps", "true");
        appendForm(form, "variables", variablesJson);
        appendForm(form, "doc_id", docId);

        HttpURLConnection conn = null;
        try {
            byte[] body = form.toString().getBytes(StandardCharsets.UTF_8);
            conn = (HttpURLConnection) new URL(IG_GRAPHQL_URL).openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(15000);
            // A deep thread page carries the whole message history (several MB), so
            // this needs more headroom than the small inbox query.
            conn.setReadTimeout(60000);
            conn.setInstanceFollowRedirects(true);
            applyWebHeaders(conn, cookies, extractCookieValue(cookies, "csrftoken"));
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            conn.setRequestProperty("X-FB-Friendly-Name", friendlyName);
            conn.setRequestProperty("X-FB-LSD", tokens.optString("lsd"));
            conn.setRequestProperty("X-IG-D", "www");
            conn.setRequestProperty("X-ASBD-ID", "359341");
            conn.setRequestProperty("Referer", IG_INBOX_PAGE_URL);
            conn.setRequestProperty("Accept", "*/*");
            // Without these the endpoint answers for (;;);{"error":1357054}
            // instead of JSON, even with valid page tokens.
            conn.setRequestProperty("Sec-Fetch-Dest", "empty");
            conn.setRequestProperty("Sec-Fetch-Mode", "cors");
            conn.setRequestProperty("Sec-Fetch-Site", "same-origin");
            try (OutputStream out = conn.getOutputStream()) {
                out.write(body);
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String response = readStreamUtf8(in);
            String diagLine = "graphql " + friendlyName + " status=" + status + " len="
                    + (response == null ? 0 : response.length()) + " head="
                    + (response == null ? "" : response.substring(0, Math.min(response.length(), 120)));
            Log.i(TAG, diagLine);
            appendDiag(diagLine);
            return response == null ? "" : response;
        } catch (Exception e) {
            Log.w(TAG, "graphql " + friendlyName + " failed: " + e);
            appendDiag("graphql " + friendlyName + " failed: " + e);
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String igGraphql(String friendlyName, String docId, String variablesJson, String cookies) {
        String response = postGraphql(friendlyName, docId, variablesJson, cookies, false);
        boolean stale = response == null || response.isEmpty()
                || response.contains("\"error\":1357054")
                || response.contains("1357054");
        if (stale) {
            Log.i(TAG, "graphql " + friendlyName + " retrying with fresh page tokens");
            response = postGraphql(friendlyName, docId, variablesJson, cookies, true);
        }
        return response == null ? "" : response;
    }

    private boolean verifySessionNatively(String cookies) {
        String[][] probes = new String[][]{
                {"https://www.instagram.com", "api/v1/direct_v2/inbox/?limit=1"},
                {"https://www.instagram.com", "api/v1/accounts/current_user/?edit=true"},
                {"https://i.instagram.com", "api/v1/accounts/current_user/?edit=true"},
        };
        for (String[] probe : probes) {
            ApiResult r = fetchApi(probe[0], probe[1], cookies);
            if (r.status == 200 && r.isJson()
                    && (r.body.contains("\"inbox\"") || r.body.contains("\"user\"")
                    || r.body.contains("\"viewer\""))) {
                return true;
            }
        }
        return false;
    }

    private class AndroidBridge {
        @JavascriptInterface
        public void startOfficialInstagramLogin() {
            Log.i(TAG, "JS requested Instagram login");
            runOnUiThread(() -> openInstagramLoginDialog());
        }

        @JavascriptInterface
        public void startFeedScan(int targetCount) {
            Log.i(TAG, "JS requested feed scan target=" + targetCount);
            runOnUiThread(() -> openFeedScanDialog(targetCount));
        }

        @JavascriptInterface
        public void startCommentsActivityScan() {
            Log.i(TAG, "JS requested comments activity scan");
            appendDiag("startCommentsActivityScan");
            runOnUiThread(() -> openCommentsActivityScan());
        }

        @JavascriptInterface
        public void startFollowListsScan(String reqId, String viewerPk) {
            runOnUiThread(() -> openFollowListsScan(reqId, viewerPk, "", false, null));
        }

        @JavascriptInterface
        public void startFollowListsScan(String reqId, String viewerPk, String viewerUsername) {
            runOnUiThread(() -> openFollowListsScan(reqId, viewerPk, viewerUsername, false, null));
        }

        @JavascriptInterface
        public void startFollowListsInteractiveScan(String reqId, String viewerPk, String viewerUsername) {
            runOnUiThread(() -> openFollowListsScan(reqId, viewerPk, viewerUsername, true, null));
        }

        @JavascriptInterface
        public void startFollowListsResumeScan(String reqId, String viewerPk, String viewerUsername,
                                               String resumeJson, boolean interactive) {
            runOnUiThread(() -> openFollowListsScan(reqId, viewerPk, viewerUsername, interactive, resumeJson));
        }

        @JavascriptInterface
        public String getPendingUpdateManifest() {
            return pendingUpdateJson != null ? pendingUpdateJson : "";
        }

        @JavascriptInterface
        public void fetchUpdateManifestAsync(String reqId) {
            new Thread(() -> {
                String body = fetchUpdateManifestBody();
                try {
                    JSONObject out = new JSONObject();
                    if (body != null && !body.isEmpty()) {
                        out.put("ok", true);
                        out.put("body", body);
                    } else {
                        out.put("ok", false);
                    }
                    deliverAsyncResult(reqId, out.toString());
                } catch (Exception e) {
                    deliverAsyncResult(reqId, "{\"ok\":false}");
                }
            }).start();
        }

        @JavascriptInterface
        public void startWatchHistoryScan() {
            Log.i(TAG, "JS requested watch history scan");
            runOnUiThread(() -> openWatchHistoryScan());
        }

        @JavascriptInterface
        public boolean isBackgroundUsageAllowed() {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    android.os.PowerManager pm =
                            (android.os.PowerManager) getSystemService(POWER_SERVICE);
                    return pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());
                }
            } catch (Exception ignored) {
            }
            return true;
        }

        @JavascriptInterface
        public void requestBackgroundUsage() {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        android.os.PowerManager pm =
                                (android.os.PowerManager) getSystemService(POWER_SERVICE);
                        if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) {
                            Toast.makeText(MainActivity.this,
                                    "Background usage is already allowed.", Toast.LENGTH_SHORT).show();
                            return;
                        }
                        Intent intent = new Intent(
                                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        try {
                            startActivity(intent);
                        } catch (Exception e) {
                            startActivity(new Intent(
                                    android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                        }
                        return;
                    }
                    Toast.makeText(MainActivity.this,
                            "This Android version already allows background use.", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(
                                android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void logDiag(String message) {
            if (message != null && !message.isEmpty()) {
                Log.w(TAG, message);
                appendDiag(message);
            }
        }

        @JavascriptInterface
        public void cancelOfficialInstagramLogin() {
            runOnUiThread(() -> {
                if (activeLoginSession != null) {
                    activeLoginSession.cancel();
                } else if (loginDialog != null && loginDialog.isShowing()) {
                    loginDialog.dismiss();
                }
            });
        }

        @JavascriptInterface
        public String getSavedInstagramCookies() {
            try {
                String cookies = readInstagramCookies();
                Log.i(TAG, "saved cookies names=" + cookieNamesOnly(cookies));
                if (cookies != null && cookies.contains("sessionid=")) {
                    return cookies;
                }
            } catch (Exception ignored) {
            }
            return "";
        }

        @JavascriptInterface
        public void fetchInstagramGraphQLAsync(String reqId, String friendlyName, String docId,
                                               String variablesJson, String cookieHeader) {
            new Thread(() -> {
                String result = fetchInstagramGraphQL(friendlyName, docId, variablesJson, cookieHeader);
                deliverAsyncResult(reqId, result);
            }).start();
        }

        @JavascriptInterface
        public void fetchInstagramGraphQLBatchAsync(String reqId, String requestsJson, String cookieHeader) {
            new Thread(() -> {
                String result = fetchInstagramGraphQLBatch(requestsJson, cookieHeader);
                deliverAsyncResult(reqId, result);
            }).start();
        }

        @JavascriptInterface
        public String getInstagramViewer(String cookieHeader) {
            ensureGraphqlTokens(cookieHeader == null ? "" : cookieHeader, false);
            return graphqlViewerName == null ? "" : graphqlViewerName;
        }

        @JavascriptInterface
        public String fetchInstagramGraphQL(String friendlyName, String docId,
                                            String variablesJson, String cookieHeader) {
            String body = igGraphql(
                    friendlyName == null ? "" : friendlyName,
                    docId == null ? "" : docId,
                    variablesJson == null ? "{}" : variablesJson,
                    cookieHeader == null ? "" : cookieHeader
            );
            try {
                JSONObject res = new JSONObject();
                res.put("status", body.isEmpty() ? 502 : 200);
                res.put("body", body);
                return res.toString();
            } catch (Exception e) {
                return "{\"status\":500,\"body\":\"\"}";
            }
        }

        /**
         * Runs several GraphQL operations in parallel so reading 15 thread details
         * does not serialize into 15 blocking round trips on the JS thread.
         */
        @JavascriptInterface
        public String fetchInstagramGraphQLBatch(String requestsJson, String cookieHeader) {
            final String cookies = cookieHeader == null ? "" : cookieHeader;
            try {
                org.json.JSONArray requests = new org.json.JSONArray(requestsJson == null ? "[]" : requestsJson);
                ensureGraphqlTokens(cookies, false);
                final String[] bodies = new String[requests.length()];
                java.util.List<java.util.concurrent.Future<?>> futures = new java.util.ArrayList<>();
                // Two at a time, staggered: wide simultaneous bursts are what
                // Instagram reads as scraping and answers by killing the session.
                java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
                for (int i = 0; i < requests.length(); i++) {
                    final int index = i;
                    final JSONObject req = requests.getJSONObject(i);
                    final long staggerMs = 250L + (long) (Math.random() * 350) + index * 120L;
                    futures.add(pool.submit(() -> {
                        try {
                            Thread.sleep(staggerMs);
                        } catch (InterruptedException ignored) {
                        }
                        bodies[index] = postGraphql(
                                req.optString("op"),
                                req.optString("docId"),
                                req.optString("variables", "{}"),
                                cookies,
                                false
                        );
                    }));
                }
                for (java.util.concurrent.Future<?> f : futures) {
                    try {
                        f.get(30, java.util.concurrent.TimeUnit.SECONDS);
                    } catch (Exception ignored) {
                    }
                }
                pool.shutdown();

                org.json.JSONArray out = new org.json.JSONArray();
                for (String body : bodies) {
                    JSONObject item = new JSONObject();
                    item.put("status", body == null || body.isEmpty() ? 502 : 200);
                    item.put("body", body == null ? "" : body);
                    out.put(item);
                }
                JSONObject res = new JSONObject();
                res.put("results", out);
                return res.toString();
            } catch (Exception e) {
                Log.w(TAG, "graphql batch failed: " + e);
                return "{\"results\":[]}";
            }
        }

        @JavascriptInterface
        public void fetchInstagramApiAsync(String reqId, String apiPathAndQuery, String cookieHeader) {
            new Thread(() -> {
                String result = fetchInstagramApi(apiPathAndQuery, cookieHeader);
                deliverAsyncResult(reqId, result);
            }).start();
        }

        @JavascriptInterface
        public String fetchInstagramApi(String apiPathAndQuery, String cookieHeader) {
            String path = apiPathAndQuery == null ? "" : apiPathAndQuery;
            Log.i(TAG, "bridge fetch: " + path);
            while (path.startsWith("/")) path = path.substring(1);
            String cookies = cookieHeader == null ? "" : cookieHeader;
            String[] hosts = new String[]{"https://www.instagram.com/", "https://i.instagram.com/"};
            ApiResult last = null;
            for (String host : hosts) {
                ApiResult r = fetchApi(host, path, cookies);
                last = r;
                boolean uaMismatch = r.body != null
                        && r.body.toLowerCase(Locale.US).contains("useragent mismatch");
                if (r.status == 200 && r.isJson() && !uaMismatch) {
                    break;
                }
                if (r.status == 401 || r.status == 429) {
                    break;
                }
            }
            if (last == null) last = new ApiResult(500, "");
            try {
                JSONObject res = new JSONObject();
                res.put("status", last.status);
                res.put("body", last.body != null ? last.body : "");
                return res.toString();
            } catch (Exception e) {
                return "{\"status\":500,\"body\":\"\"}";
            }
        }

        @JavascriptInterface
        public void fetchInstagramApiBatchAsync(String reqId, String pathsJson, String cookieHeader) {
            new Thread(() -> {
                String result = fetchInstagramApiBatch(pathsJson, cookieHeader);
                deliverAsyncResult(reqId, result);
            }).start();
        }

        /**
         * Runs several authenticated GET requests in parallel. Used by the comment
         * check, which needs one request per post comment section.
         */
        @JavascriptInterface
        public String fetchInstagramApiBatch(String pathsJson, String cookieHeader) {
            final String cookies = cookieHeader == null ? "" : cookieHeader;
            try {
                org.json.JSONArray paths = new org.json.JSONArray(pathsJson == null ? "[]" : pathsJson);
                final ApiResult[] results = new ApiResult[paths.length()];
                java.util.List<java.util.concurrent.Future<?>> futures = new java.util.ArrayList<>();
                java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
                for (int i = 0; i < paths.length(); i++) {
                    final int index = i;
                    final String path = paths.getString(i);
                    final long staggerMs = 200L + (long) (Math.random() * 300) + index * 150L;
                    futures.add(pool.submit(() -> {
                        try {
                            Thread.sleep(staggerMs);
                        } catch (InterruptedException ignored) {
                        }
                        ApiResult r = fetchApi("https://www.instagram.com/", path, cookies);
                        if (r.status != 200 || !r.isJson()) {
                            ApiResult alt = fetchApi("https://i.instagram.com/", path, cookies);
                            if (alt.status == 200 && alt.isJson()) r = alt;
                        }
                        results[index] = r;
                    }));
                }
                for (java.util.concurrent.Future<?> f : futures) {
                    try {
                        f.get(30, java.util.concurrent.TimeUnit.SECONDS);
                    } catch (Exception ignored) {
                    }
                }
                pool.shutdown();

                org.json.JSONArray out = new org.json.JSONArray();
                for (ApiResult r : results) {
                    JSONObject item = new JSONObject();
                    item.put("status", r == null ? 0 : r.status);
                    item.put("body", r == null || r.body == null ? "" : r.body);
                    out.put(item);
                }
                JSONObject res = new JSONObject();
                res.put("results", out);
                return res.toString();
            } catch (Exception e) {
                Log.w(TAG, "api batch failed: " + e);
                return "{\"results\":[]}";
            }
        }

        @JavascriptInterface
        public void resolveReelVideoAsync(String reqId, String shortcode, String cookieHeader) {
            new Thread(() -> {
                String cookies = (cookieHeader == null || cookieHeader.isEmpty())
                        ? readInstagramCookies()
                        : cookieHeader;
                String videoUrl = resolveReelVideoUrl(shortcode, cookies);
                try {
                    JSONObject res = new JSONObject();
                    res.put("videoUrl", videoUrl);
                    deliverAsyncResult(reqId, res.toString());
                } catch (Exception e) {
                    deliverAsyncResult(reqId, "{\"videoUrl\":\"\"}");
                }
            }).start();
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            if (url == null) return;
            String trimmed = url.trim();
            if (!trimmed.startsWith("https://")) return;
            runOnUiThread(() -> openUrl(trimmed));
        }

        @JavascriptInterface
        public void downloadAndInstallUpdate(String apkUrl) {
            if (apkUrl == null) return;
            String trimmed = apkUrl.trim();
            if (!trimmed.startsWith("https://")) return;
            startUpdateDownload(trimmed);
        }

        @JavascriptInterface
        public boolean savePngDataUrl(String dataUrl, String filename) {
            try {
                int comma = dataUrl.indexOf(',');
                if (comma < 0) return false;
                byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                String safeName = filename.replaceAll("[^a-zA-Z0-9._-]", "_");

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/InstaOne");
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) return false;
                        out.write(bytes);
                    }
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "InstaOne");
                    if (!dir.exists()) dir.mkdirs();
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream out = new FileOutputStream(outFile)) {
                        out.write(bytes);
                    }
                }
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Saved PNG to Pictures/InstaOne", Toast.LENGTH_SHORT).show());
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    /**
     * One login attempt. Owns the dialog lifetime, the cookie-clear race, polling,
     * verification and every terminal path so a result is emitted exactly once.
     */
    private final class LoginSession {
        final Dialog dialog;
        final WebView webView;
        final Handler handler;
        final AtomicBoolean finished = new AtomicBoolean(false);
        final AtomicBoolean verifying = new AtomicBoolean(false);
        final AtomicBoolean loaded = new AtomicBoolean(false);

        LoginSession(Dialog dialog, WebView webView, Handler handler) {
            this.dialog = dialog;
            this.webView = webView;
            this.handler = handler;
        }

        boolean isFinished() {
            return finished.get();
        }

        void complete() {
            if (!finished.compareAndSet(false, true)) return;
            handler.removeCallbacksAndMessages(null);
            CookieManager.getInstance().flush();
            final String cookies = readInstagramCookies();
            Log.i(TAG, "login complete, cookie names=" + cookieNamesOnly(cookies));
            runOnUiThread(() -> {
                if (dialog.isShowing()) dialog.dismiss();
            });
            if (cookies == null || !cookies.contains("sessionid=")) {
                emitError("Instagram did not set a session cookie. Please sign in again.");
                return;
            }
            try {
                JSONObject out = new JSONObject();
                out.put("status", "ok");
                out.put("sessionCookie", cookies);
                emitLoginResultToJs(out);
            } catch (Exception ignored) {
            }
        }

        void fail(String message) {
            if (!finished.compareAndSet(false, true)) return;
            Log.w(TAG, "login failed: " + message);
            handler.removeCallbacksAndMessages(null);
            runOnUiThread(() -> {
                if (dialog.isShowing()) dialog.dismiss();
            });
            emitError(message);
        }

        void cancel() {
            if (!finished.compareAndSet(false, true)) return;
            Log.i(TAG, "login cancelled by user");
            handler.removeCallbacksAndMessages(null);
            runOnUiThread(() -> {
                if (dialog.isShowing()) dialog.dismiss();
            });
            try {
                JSONObject obj = new JSONObject();
                obj.put("status", "cancelled");
                obj.put("message", "Instagram login was cancelled.");
                emitLoginResultToJs(obj);
            } catch (Exception ignored) {
            }
        }

        void dismissSilently() {
            handler.removeCallbacksAndMessages(null);
            finished.set(true);
        }

        private void emitError(String message) {
            try {
                JSONObject obj = new JSONObject();
                obj.put("status", "error");
                obj.put("message", message);
                emitLoginResultToJs(obj);
            } catch (Exception ignored) {
            }
        }

        void checkAuth() {
            if (isFinished() || verifying.get()) return;
            String currentUrl = webView.getUrl();
            if (currentUrl == null) {
                Log.d(TAG, "checkAuth: no url yet");
                return;
            }
            if (!isAuthenticatedInstagramUrl(currentUrl)) {
                Log.d(TAG, "checkAuth: not an authenticated page yet: " + currentUrl);
                return;
            }

            String cookies = readInstagramCookies();
            if (!cookies.contains("sessionid=")) {
                Log.d(TAG, "checkAuth: page ok but no sessionid cookie yet: " + currentUrl);
                return;
            }

            // The session is already set at this point: hand it back immediately so the
            // dialog closes on the same second the user finishes signing in. Inbox
            // verification happens afterwards, inside the app.
            Log.i(TAG, "checkAuth: sessionid present, completing immediately at " + currentUrl);
            complete();
        }

        void verifyNativelyAsync(String cookies) {
            new Thread(() -> {
                boolean ok = false;
                try {
                    ok = verifySessionNatively(cookies);
                } catch (Exception ignored) {
                }
                Log.i(TAG, "native verification result=" + ok);
                if (ok) {
                    complete();
                } else {
                    verifying.set(false);
                }
            }).start();
        }

        void onPageStartedReset() {
            verifying.set(false);
        }

        void start() {
            handler.postDelayed(() -> fail("Instagram sign-in timed out. Please try again."), LOGIN_TIMEOUT_MS);
            final Runnable pollTask = new Runnable() {
                @Override
                public void run() {
                    if (isFinished() || !dialog.isShowing()) return;
                    checkAuth();
                    handler.postDelayed(this, POLL_INTERVAL_MS);
                }
            };
            handler.postDelayed(pollTask, 400);
        }
    }

    private void openInstagramLoginDialog() {
        if (loginDialog != null && loginDialog.isShowing()) {
            // Never silently restart and wipe cookies of an in-flight sign-in.
            return;
        }

        final Dialog dialog = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        loginDialog = dialog;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(36, 24, 24, 24);
        header.setBackgroundColor(Color.parseColor("#F8FAFC"));

        final TextView title = new TextView(this);
        title.setText("Official Instagram Sign-In");
        title.setTextSize(15);
        title.setTextColor(Color.parseColor("#0F172A"));
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        header.addView(title, titleParams);

        final WebView loginWebView = new WebView(this);
        final Handler pollHandler = new Handler(Looper.getMainLooper());
        final LoginSession session = new LoginSession(dialog, loginWebView, pollHandler);

        Button cancelBtn = new Button(this);
        cancelBtn.setText("Cancel");
        cancelBtn.setAllCaps(false);
        cancelBtn.setOnClickListener(v -> session.cancel());
        header.addView(cancelBtn);

        WebSettings ws = loginWebView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setUserAgentString(cachedMobileWebUa);
        ws.setMediaPlaybackRequiresUserGesture(true);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(loginWebView, true);
        cm.setAcceptThirdPartyCookies(mainWebView, true);

        loginWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("OK", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("OK", (d, w) -> result.confirm())
                        .setNegativeButton("Cancel", (d, w) -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue == null ? "" : defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setView(input)
                        .setPositiveButton("OK", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("Cancel", (d, w) -> result.cancel())
                        .show();
                return true;
            }
        });

        loginWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String host = uri.getHost();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
                if (!"http".equals(scheme) && !"https".equals(scheme)) {
                    openExternally(uri);
                    return true;
                }
                if (isInstagramHost(host) || isFacebookHost(host)) {
                    return false;
                }
                if (host != null && host.toLowerCase(Locale.US).contains("google.com")) {
                    Toast.makeText(MainActivity.this,
                            "Google sign-in does not work inside apps. Use your Instagram username and password.",
                            Toast.LENGTH_LONG).show();
                    return true;
                }
                Toast.makeText(MainActivity.this,
                        "That page cannot complete the sign-in. Use your Instagram username and password.",
                        Toast.LENGTH_LONG).show();
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                Log.d(TAG, "page started: " + url);
                session.onPageStartedReset();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                Log.d(TAG, "page finished: " + url);
                session.checkAuth();
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                session.checkAuth();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    String desc = error != null && error.getDescription() != null
                            ? String.valueOf(error.getDescription()) : "network error";
                    session.fail("Could not load Instagram (" + desc + "). Check your connection and try again.");
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, android.net.http.SslError error) {
                handler.cancel();
                session.fail("Instagram's secure connection could not be verified. Try again on a different network.");
            }
        });

        dialog.setOnDismissListener(d -> pollHandler.removeCallbacksAndMessages(null));

        dialog.setOnCancelListener(d -> session.cancel());

        dialog.setOnKeyListener((d, keyCode, event) -> {
            if (keyCode == KeyEvent.KEYCODE_BACK) {
                // Consume both DOWN and UP so the dialog is never cancelled by the
                // default back handling before our navigation/cancel decision runs.
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    if (loginWebView.canGoBack()) {
                        loginWebView.goBack();
                    } else {
                        session.cancel();
                    }
                }
                return true;
            }
            return false;
        });

        root.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(loginWebView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dialog.setContentView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        activeLoginSession = session;
        dialog.setOnDismissListener(d -> {
            pollHandler.removeCallbacksAndMessages(null);
            if (activeLoginSession == session) {
                activeLoginSession = null;
            }
        });

        dialog.show();
        Window win = dialog.getWindow();
        if (win != null) {
            win.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                    | WindowManager.LayoutParams.SOFT_INPUT_STATE_UNSPECIFIED);
        }

        session.start();

        // Clear cookies only after the WebView reports completion, so a stale session
        // cookie can never race the login page load.
        final AtomicBoolean loadStarted = new AtomicBoolean(false);
        final Runnable loadLogin = () -> {
            if (!loadStarted.compareAndSet(false, true) || session.isFinished()) return;
            Log.i(TAG, "cookies cleared, loading Instagram login page");
            loginWebView.loadUrl("https://www.instagram.com/accounts/login/");
        };
        try {
            cm.removeAllCookies(done -> {
                cm.flush();
                loadLogin.run();
            });
        } catch (Exception e) {
            cm.flush();
            loadLogin.run();
        }
        // Safety net if the callback never fires on older WebView builds.
        pollHandler.postDelayed(loadLogin, 1200);
    }

    // ---------------------------------------------------------------------
    // Feed check: opens instagram.com in a dedicated WebView, scrolls it a few
    // screens, and hands the post metadata back to the web app for scoring.
    // ---------------------------------------------------------------------

    private WebView feedWebView;
    private Handler feedHandler;
    private boolean feedScanFinished;

    private void destroyFeedWebView() {
        if (feedHandler != null) {
            feedHandler.removeCallbacksAndMessages(null);
            feedHandler = null;
        }
        if (feedWebView != null) {
            try {
                if (feedWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) feedWebView.getParent()).removeView(feedWebView);
                }
                feedWebView.stopLoading();
                feedWebView.destroy();
            } catch (Exception ignored) {
            }
            feedWebView = null;
        }
    }

    private void openFeedScanDialog(int requestedCount) {
        final int targetCount = Math.max(50, Math.min(200, requestedCount));
        if (feedWebView != null) return;
        if (mainWebView == null || !(mainWebView.getParent() instanceof ViewGroup)) {
            deliverFeedScan("{\"status\":\"error\",\"message\":\"Feed scanner unavailable.\"}");
            return;
        }
        feedScanFinished = false;
        final WebView webView = createSilentInstagramWebView();
        if (webView == null) {
            deliverFeedScan("{\"status\":\"error\",\"message\":\"Feed scanner unavailable.\"}");
            return;
        }
        feedWebView = webView;

        webView.addJavascriptInterface(new FeedBridge(), "RWFeed");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m != null && m.message() != null && m.message().contains("[FeedDOM]")) {
                    Log.i(TAG, "FeedJS: " + m.message());
                }
                return super.onConsoleMessage(m);
            }
        });

        final Handler handler = new Handler(Looper.getMainLooper());
        feedHandler = handler;
        final AtomicBoolean settled = new AtomicBoolean(false);
        final AtomicBoolean loopStarted = new AtomicBoolean(false);
        final int maxScrolls = Math.max(28, Math.min(70, targetCount / 4 + 12));

        final Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (settled.get() || feedWebView != webView) return;
                webView.evaluateJavascript(
                        "(function(){ if(!window.__rwFeed) return -1; return window.__rwFeed.collect(); })()",
                        value -> {
                            if (settled.get() || feedWebView != webView) return;
                            int count = -1;
                            try {
                                count = Integer.parseInt(String.valueOf(value).replace("\"", ""));
                            } catch (Exception ignored) {
                                count = -1;
                            }
                            if (count < 0) return;
                            webView.evaluateJavascript(
                                    "(function(){ if(!window.__rwFeed) return; if (window.__rwFeed.loginRequired) { window.RWFeed.finish(JSON.stringify({status:'login_required'})); return; } if (window.__rwFeed.items.length >= " + targetCount + " || window.__rwFeed.scrolls >= " + maxScrolls + ") { window.RWFeed.finish(JSON.stringify({status:'ok', items: window.__rwFeed.items, scrolls: window.__rwFeed.scrolls, tookMs: Date.now() - window.__rwFeed.startedAt})); } })()",
                                    null
                            );
                        }
                );
                handler.postDelayed(this, 850);
            }
        };

        final Runnable timeout = () -> {
            if (settled.get() || feedWebView != webView) return;
            settled.set(true);
            handler.removeCallbacksAndMessages(null);
            webView.evaluateJavascript(
                    "(function(){ if(!window.__rwFeed) { window.RWFeed.finish(JSON.stringify({status:'error', message:'The feed never loaded. Check your connection.'})); return; } window.RWFeed.finish(JSON.stringify({status: window.__rwFeed.items.length > 0 ? 'ok' : 'error', items: window.__rwFeed.items, scrolls: window.__rwFeed.scrolls, tookMs: Date.now() - window.__rwFeed.startedAt, message:'Feed scan timed out.'})); })()",
                    null
            );
        };

        webView.setWebViewClient(createSilentInstagramClient(new SilentPageCallbacks() {
            @Override
            public void onPageStarted(WebView view, String url) {
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Log.i(TAG, "feed page finished url=" + url);
                if (settled.get() || feedWebView != webView) return;
                view.evaluateJavascript(FEED_COLLECTOR_JS, null);
                if (loopStarted.compareAndSet(false, true)) {
                    handler.postDelayed(poll, 700);
                }
            }

            @Override
            public void onMainFrameError() {
                if (!settled.get() && feedWebView == webView) {
                    settled.set(true);
                    feedScanFinished = true;
                    destroyFeedWebView();
                    deliverFeedScan("{\"status\":\"error\",\"message\":\"Could not open Instagram. Check your connection.\"}");
                }
            }
        }));

        handler.postDelayed(timeout, 45000L + targetCount * 900L);
        webView.loadUrl("https://www.instagram.com/reels/");
    }

    private interface SilentPageCallbacks {
        void onPageStarted(WebView view, String url);
        void onPageFinished(WebView view, String url);
        void onMainFrameError();
    }

    /** Creates an off-screen INVISIBLE WebView sharing the signed-in Instagram session. */
    private WebView createSilentInstagramWebView() {
        ViewGroup host = mainWebView != null && mainWebView.getParent() instanceof ViewGroup
                ? (ViewGroup) mainWebView.getParent() : null;
        if (host == null) return null;

        WebView webView = new WebView(this);
        webView.setVisibility(android.view.View.INVISIBLE);
        host.addView(webView, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setUserAgentString(cachedMobileWebUa);
        ws.setMediaPlaybackRequiresUserGesture(true);
        ws.setBlockNetworkImage(true);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);
        return webView;
    }

    private WebViewClient createSilentInstagramClient(SilentPageCallbacks callbacks) {
        return new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null) {
                    String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.US);
                    if (path.endsWith(".mp4") || path.endsWith(".m4s") || path.endsWith(".webm") || path.endsWith(".m4a")) {
                        return new WebResourceResponse("video/mp4", null, 200, "OK", null, new ByteArrayInputStream(new byte[0]));
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return true;
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
                String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.US);
                if (("https".equals(scheme) || "http".equals(scheme))
                        && (host.equals("instagram.com") || host.endsWith(".instagram.com"))) {
                    return false;
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                callbacks.onPageStarted(view, url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                callbacks.onPageFinished(view, url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    callbacks.onMainFrameError();
                }
            }
        };
    }

    // ---------------------------------------------------------------------
    // Activity comments check: silently loads /your_activity/interactions/comments/
    // in an INVISIBLE WebView and intercepts Bloks/GraphQL/DOM comment entries.
    // ---------------------------------------------------------------------

    private WebView commentsWebView;
    private Handler commentsHandler;
    private boolean commentsScanFinished;

    private void destroyCommentsWebView() {
        if (commentsHandler != null) {
            commentsHandler.removeCallbacksAndMessages(null);
            commentsHandler = null;
        }
        if (commentsWebView != null) {
            try {
                if (commentsWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) commentsWebView.getParent()).removeView(commentsWebView);
                }
                commentsWebView.stopLoading();
                commentsWebView.destroy();
            } catch (Exception ignored) {
            }
            commentsWebView = null;
        }
    }

    private void openCommentsActivityScan() {
        if (commentsWebView != null) return;
        final WebView webView = createSilentInstagramWebView();
        if (webView == null) {
            deliverCommentsScan("{\"status\":\"error\",\"message\":\"Comments scanner unavailable.\"}");
            return;
        }
        commentsWebView = webView;
        commentsScanFinished = false;
        webView.addJavascriptInterface(new CommentsBridge(), "RWComments");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m != null && m.message() != null && m.message().contains("[CommentsDOM]")) {
                    Log.i(TAG, "CommentsJS: " + m.message());
                    appendDiag("CommentsJS: " + m.message());
                }
                return super.onConsoleMessage(m);
            }
        });

        final Handler handler = new Handler(Looper.getMainLooper());
        commentsHandler = handler;
        final AtomicBoolean settled = new AtomicBoolean(false);
        final AtomicBoolean loopStarted = new AtomicBoolean(false);
        final int maxScrolls = 7;

        final Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (settled.get() || commentsWebView != webView) return;
                webView.evaluateJavascript(
                        "(function(){ if(!window.__rwComments) return -1; return window.__rwComments.collect(); })()",
                        value -> {
                            if (settled.get() || commentsWebView != webView) return;
                            int count = -1;
                            try {
                                count = Integer.parseInt(String.valueOf(value).replace("\"", ""));
                            } catch (Exception ignored) {
                                count = -1;
                            }
                            if (count < 0) return;
                            webView.evaluateJavascript(
                                    "(function(){ var c = window.__rwComments; if(!c) return; if (c.loginRequired) { window.RWComments.finish(JSON.stringify({status:'login_required'})); return; } if ((c.empty && c.scrolls >= 2) || (c.items.length >= 25 && c.scrolls >= 3) || c.scrolls >= " + maxScrolls + ") { window.RWComments.finish(JSON.stringify({status:'ok', items: c.items, empty: c.empty, scrolls: c.scrolls, rawPayloads: c.rawCount})); } })()",
                                    null
                            );
                        }
                );
                handler.postDelayed(this, 900);
            }
        };

        final Runnable timeout = () -> {
            if (settled.get() || commentsWebView != webView) return;
            settled.set(true);
            handler.removeCallbacksAndMessages(null);
            webView.evaluateJavascript(
                    "(function(){ var c = window.__rwComments; if(!c) { window.RWComments.finish(JSON.stringify({status:'error', message:'Your Activity comments page did not finish loading.'})); return; } c.collect(); window.RWComments.finish(JSON.stringify({status: (c.items.length > 0 || c.empty) ? 'ok' : 'error', items: c.items, empty: c.empty, scrolls: c.scrolls, rawPayloads: c.rawCount, message:'Comment activity scan timed out.'})); })()",
                    null
            );
        };

        webView.setWebViewClient(createSilentInstagramClient(new SilentPageCallbacks() {
            @Override
            public void onPageStarted(WebView view, String url) {
                view.evaluateJavascript(COMMENTS_HOOK_JS, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Log.i(TAG, "comments activity finished url=" + url);
                if (settled.get() || commentsWebView != webView) return;
                view.evaluateJavascript(COMMENTS_HOOK_JS + "\n" + COMMENTS_COLLECTOR_JS, null);
                if (loopStarted.compareAndSet(false, true)) {
                    handler.postDelayed(poll, 1200);
                }
            }

            @Override
            public void onMainFrameError() {
                if (!settled.get() && commentsWebView == webView) {
                    settled.set(true);
                    commentsScanFinished = true;
                    destroyCommentsWebView();
                    deliverCommentsScan("{\"status\":\"error\",\"message\":\"Could not open Instagram comment activity. Check your connection.\"}");
                }
            }
        }));

        handler.postDelayed(timeout, 38000);
        webView.loadUrl("https://www.instagram.com/your_activity/interactions/comments/");
    }

    private class CommentsBridge {
        @JavascriptInterface
        public void finish(String payload) {
            runOnUiThread(() -> {
                if (!commentsScanFinished) {
                    commentsScanFinished = true;
                    destroyCommentsWebView();
                    deliverCommentsScan(payload == null ? "{\"status\":\"error\"}" : payload);
                }
            });
        }
    }

    private void deliverCommentsScan(String payload) {
        if (mainWebView == null) return;
        try {
            String quoted = JSONObject.quote(payload);
            mainWebView.post(() -> mainWebView.evaluateJavascript(
                    "window.__onAndroidCommentsScanResult && window.__onAndroidCommentsScanResult(" + quoted + ")",
                    null
            ));
        } catch (Exception e) {
            Log.w(TAG, "comments scan delivery failed: " + e);
        }
    }

    private static final String COMMENTS_HOOK_JS = """
            (function(){
              if (window.__rwCommentsHooked) return;
              window.__rwCommentsHooked = true;
              window.__rwCommentNetItems = [];
              window.__rwCommentRawCount = 0;
              function addItem(it){
                if (!it || !it.text) return;
                var cleanText = String(it.text).replace(/\\s+/g, ' ').trim();
                if (cleanText.length < 1 || cleanText.length > 260) return;
                window.__rwCommentNetItems.push({
                  commentId: it.commentId ? String(it.commentId) : '',
                  mediaId: it.mediaId ? String(it.mediaId).split('_')[0] : '',
                  shortcode: it.shortcode ? String(it.shortcode) : '',
                  text: cleanText.substring(0, 180),
                  likes: Number(it.likes || 0) || 0,
                  postAuthor: it.postAuthor ? String(it.postAuthor) : ''
                });
              }
              function inspectText(url, txt){
                if (!txt || typeof txt !== 'string') return;
                if (url.indexOf('/bloks/apps/') < 0 && url.indexOf('/graphql') < 0 && url.indexOf('/interactions/') < 0 && url.indexOf('/comments/') < 0) return;
                window.__rwCommentRawCount += 1;
                try {
                  var json = JSON.parse(txt);
                  var stack = [json];
                  var steps = 0;
                  while (stack.length > 0 && steps < 4000) {
                    steps++;
                    var cur = stack.pop();
                    if (!cur || typeof cur !== 'object') continue;
                    if (Array.isArray(cur)) {
                      for (var i = 0; i < cur.length; i++) stack.push(cur[i]);
                      continue;
                    }
                    var t = cur.comment_text || '';
                    var mid = cur.media_id || cur.target_media_id || cur.media_pk || (cur.media && (cur.media.pk || cur.media.id)) || '';
                    var sc = cur.media_code || cur.shortcode || cur.code || (cur.media && cur.media.code) || '';
                    var cid = cur.comment_id || '';
                    var lc = cur.comment_like_count;
                    if (typeof t === 'string' && t && (mid || sc || cid)) {
                      addItem({ commentId: cid, mediaId: mid, shortcode: sc, text: t, likes: lc || 0, postAuthor: cur.media_owner_username || '' });
                    }
                    for (var k in cur) {
                      if (Object.prototype.hasOwnProperty.call(cur, k) && cur[k] && typeof cur[k] === 'object') {
                        stack.push(cur[k]);
                      }
                    }
                  }
                } catch(e) {}
                // Also inspect Bloks action layout strings containing media/comment ids or post links.
                var pairs = txt.match(/\\{(?:[^{}]{0,400})(?:comment_id|media_id|shortcode|code)[^{}]{0,400}\\}/g);
                if (pairs) {
                  for (var p = 0; p < pairs.length && p < 60; p++) {
                    var seg = pairs[p];
                    var tm = seg.match(/"(?:comment_text|text)"\\s*:\\s*"([^"\\\\]{1,180})"/);
                    if (!tm) continue;
                    var mm = seg.match(/"(?:media_id|media_pk|target_media_id)"\\s*:\\s*"?(\\d{10,24})"?/);
                    var cm = seg.match(/"(?:comment_id|pk)"\\s*:\\s*"?(\\d{10,24})"?/);
                    var sm = seg.match(/"(?:media_code|shortcode|code)"\\s*:\\s*"([A-Za-z0-9_-]{5,24})"/);
                    var lm = seg.match(/"(?:comment_like_count|like_count)"\\s*:\\s*(\\d+)/);
                    if (mm || cm || sm) {
                      addItem({
                        commentId: cm ? cm[1] : '',
                        mediaId: mm ? mm[1] : '',
                        shortcode: sm ? sm[1] : '',
                        text: tm[1],
                        likes: lm ? Number(lm[1]) : 0
                      });
                    }
                  }
                }
              }
              if (window.fetch) {
                var origFetch = window.fetch;
                window.fetch = function(input){
                  var url = typeof input === 'string' ? input : (input && input.url) || '';
                  return origFetch.apply(this, arguments).then(function(res){
                    try {
                      if (url && (url.indexOf('/bloks/') >= 0 || url.indexOf('/graphql') >= 0 || url.indexOf('/api/v1/') >= 0)) {
                        res.clone().text().then(function(t){ inspectText(url, t); }).catch(function(){});
                      }
                    } catch(e) {}
                    return res;
                  });
                };
              }
              if (window.XMLHttpRequest && XMLHttpRequest.prototype) {
                var origOpen = XMLHttpRequest.prototype.open;
                var origSend = XMLHttpRequest.prototype.send;
                XMLHttpRequest.prototype.open = function(m, u){
                  this.__rwUrl = String(u || '');
                  return origOpen.apply(this, arguments);
                };
                XMLHttpRequest.prototype.send = function(){
                  var xhr = this;
                  xhr.addEventListener('load', function(){
                    try { inspectText(xhr.__rwUrl || '', xhr.responseText || ''); } catch(e) {}
                  });
                  return origSend.apply(this, arguments);
                };
              }
            })();
            """;

    private static final String COMMENTS_COLLECTOR_JS = """
            (function(){
              if (window.__rwComments) return;
              window.__rwComments = { items: [], seen: {}, scrolls: 0, rawCount: 0, empty: false, loginRequired: false };
              var IGNORE = {
                'Your activity': 1, 'Interactions': 1, 'Comments': 1, 'Likes': 1, 'Story replies': 1,
                'Reviews': 1, 'Select': 1, 'Sort & filter': 1, 'Newest to oldest': 1,
                'Oldest to newest': 1, 'Apply': 1, 'Cancel': 1, 'Delete': 1, 'Loading...': 1
              };
              function clean(s){
                return String(s || '').replace(/\\s+/g, ' ').trim();
              }
              function codeFromHref(href){
                if (!href) return '';
                var parts = String(href).split('?')[0].split('/');
                for (var i = 0; i < parts.length - 1; i++) {
                  if ((parts[i] === 'reel' || parts[i] === 'reels' || parts[i] === 'p' || parts[i] === 'tv') && parts[i + 1]) return parts[i + 1];
                }
                return '';
              }
              function pushItem(it){
                var text = clean(it.text || '');
                if (!text || text.length < 1 || IGNORE[text]) return;
                text = text.replace(/\\s+(?:\\d+[smhdwy]|just now|yesterday)$/i, '').trim();
                if (!text || IGNORE[text]) return;
                var key = (it.mediaId || it.shortcode || '') + '|' + text.toLowerCase();
                if (window.__rwComments.seen[key]) return;
                window.__rwComments.seen[key] = 1;
                window.__rwComments.items.push({
                  commentId: it.commentId || '',
                  mediaId: it.mediaId || '',
                  shortcode: it.shortcode || '',
                  text: text.substring(0, 180),
                  likes: Number(it.likes || 0) || 0,
                  postAuthor: it.postAuthor || ''
                });
              }
              window.__rwComments.collect = function(){
                window.__rwComments.rawCount = window.__rwCommentRawCount || 0;
                var netItems = window.__rwCommentNetItems || [];
                for (var n = 0; n < netItems.length; n++) pushItem(netItems[n]);

                var bodyText = clean(document.body ? document.body.innerText : '');
                if (!document.querySelector('[role="main"]') && document.querySelector('input[type="password"]')) {
                  window.__rwComments.loginRequired = true;
                }
                if (bodyText.indexOf("haven't commented") >= 0 || bodyText.indexOf('You have not commented') >= 0) {
                  window.__rwComments.empty = true;
                }

                var links = document.querySelectorAll('a[href*="/reel/"], a[href*="/p/"], a[href*="/tv/"]');
                for (var l = 0; l < links.length; l++) {
                  var a = links[l];
                  var sc = codeFromHref(a.getAttribute('href') || '');
                  var row = a.closest('[role="button"], li, div[data-bloks-name]') || a.parentElement;
                  var rowText = clean(row ? row.innerText : a.innerText);
                  var lm = rowText.match(/(\\d+)\\s+like/i);
                  rowText = rowText.replace(/\\b\\d+\\s+likes?\\b/gi, '').trim();
                  if (rowText && rowText.length <= 220) {
                    pushItem({ shortcode: sc, text: rowText, likes: lm ? Number(lm[1]) : 0 });
                  }
                }

                // Always scan WebBloks button/container DOM rows too (not just when netItems is empty),
                // because Instagram renders comments inside div[role="button"] rows without <a> links.
                var buttons = document.querySelectorAll('[role="main"] [role="button"], div[data-bloks-name*="Row"], div[data-bloks-name*="Container"]');
                for (var b = 0; b < buttons.length; b++) {
                  var el = buttons[b];
                  if (el.querySelectorAll('[role="button"]').length > 1) continue;
                  var spans = el.querySelectorAll('span[dir="auto"], span');
                  var best = '';
                  for (var sp = 0; sp < spans.length; sp++) {
                    var t = clean(spans[sp].innerText);
                    if (!t || IGNORE[t] || /^\\d+[smhdwy]$/i.test(t) || /^[a-z0-9._]{2,30}$/.test(t)) continue;
                    if (t.length > best.length && t.length <= 200) best = t;
                  }
                  if (best && el.querySelector('img')) {
                    pushItem({ text: best, likes: 0 });
                  }
                }

                console.warn('[CommentsDOM] path=' + window.location.pathname + ' net=' + netItems.length + ' items=' + window.__rwComments.items.length + ' scrolls=' + window.__rwComments.scrolls + ' raw=' + window.__rwComments.rawCount);

                var main = document.querySelector('[role="main"]') || document.body;
                var scroller = null;
                var divs = main ? main.querySelectorAll('div') : [];
                for (var d = 0; d < divs.length; d++) {
                  var st = window.getComputedStyle(divs[d]);
                  if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && divs[d].scrollHeight > divs[d].clientHeight + 30) {
                    scroller = divs[d];
                    break;
                  }
                }
                if (scroller) {
                  scroller.scrollBy(0, Math.round(scroller.clientHeight * 0.9));
                } else {
                  window.scrollBy(0, 850);
                }
                if (window.__rwComments.items.length > 0 || window.__rwComments.empty || window.__rwComments.rawCount >= 2) {
                  window.__rwComments.scrolls += 1;
                }
                return window.__rwComments.items.length;
              };
            })();
            """;

    // ---------------------------------------------------------------------
    // Follow lists check: opens a real Instagram profile/followers/following
    // page sharing the active session, intercepts GraphQL/REST payloads AND
    // scrapes rendered DOM rows as the list scrolls. Supports silent + visible
    // interactive page modes.
    // ---------------------------------------------------------------------

    private WebView followWebView;
    private Handler followHandler;
    private Dialog followDialog;
    private TextView followStatusView;
    private Button followAutoBtn;
    private boolean followScanFinished;
    private boolean followAutoScroll = true;
    private volatile String followPhase = "followers";
    private volatile String followUsername = "";
    private volatile String followViewerPk = "";
    private volatile boolean followTransitioning = false;
    private volatile boolean followFollowersComplete = false;
    private volatile boolean followFollowingComplete = false;
    private volatile int followExpectedFollowers = 0;
    private volatile int followExpectedFollowing = 0;
    private volatile boolean followRateLimited = false;
    private volatile String followRateMessage = "";
    private volatile String followStatusNote = "";
    private volatile String followErrorMessage = "";
    private volatile int followCurrentPage = 0;
    private volatile String followFollowersNextMaxId = "";
    private volatile String followFollowingNextMaxId = "";
    private volatile long lastFollowEmitMs = 0L;
    private final Map<String, JSONObject> followFollowersMap = new LinkedHashMap<>();
    private final Map<String, JSONObject> followFollowingMap = new LinkedHashMap<>();

    private void destroyFollowWebView() {
        if (followHandler != null) {
            followHandler.removeCallbacksAndMessages(null);
            followHandler = null;
        }
        if (followDialog != null) {
            try {
                if (followDialog.isShowing()) followDialog.dismiss();
            } catch (Exception ignored) {
            }
            followDialog = null;
        }
        followStatusView = null;
        followAutoBtn = null;
        if (followWebView != null) {
            try {
                if (followWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) followWebView.getParent()).removeView(followWebView);
                }
                followWebView.stopLoading();
                followWebView.destroy();
            } catch (Exception ignored) {
            }
            followWebView = null;
        }
    }

    private org.json.JSONArray mapValuesToArray(Map<String, JSONObject> map) {
        org.json.JSONArray arr = new org.json.JSONArray();
        synchronized (map) {
            for (JSONObject u : map.values()) {
                arr.put(u);
            }
        }
        return arr;
    }

    private void mergeFollowUsersBatch(String kind, String usersJson) {
        if (usersJson == null || usersJson.isEmpty()) return;
        Map<String, JSONObject> target = "following".equals(kind) ? followFollowingMap : followFollowersMap;
        boolean changed = false;
        try {
            org.json.JSONArray arr = new org.json.JSONArray(usersJson);
            synchronized (target) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject u = arr.optJSONObject(i);
                    if (u == null) continue;
                    String rawName = u.optString("username", "").replace("@", "").trim();
                    if (rawName.isEmpty()) continue;
                    if (!followUsername.isEmpty() && rawName.equalsIgnoreCase(followUsername)) continue;
                    String key = rawName.toLowerCase(Locale.US);
                    JSONObject prev = target.get(key);
                    String fullName = u.optString("fullName", "").trim();
                    String avatar = u.optString("avatar", "").trim();
                    String pk = u.optString("pk", "").trim();
                    if (prev == null) {
                        JSONObject item = new JSONObject();
                        item.put("username", "@" + rawName);
                        item.put("fullName", fullName);
                        item.put("avatar", avatar);
                        item.put("pk", pk);
                        target.put(key, item);
                        changed = true;
                    } else {
                        if (prev.optString("fullName", "").isEmpty() && !fullName.isEmpty()) {
                            prev.put("fullName", fullName);
                            changed = true;
                        }
                        if (prev.optString("avatar", "").isEmpty() && !avatar.isEmpty()) {
                            prev.put("avatar", avatar);
                            changed = true;
                        }
                        if (prev.optString("pk", "").isEmpty() && !pk.isEmpty()) {
                            prev.put("pk", pk);
                            changed = true;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        if (changed) {
            emitFollowPartialToMain(false);
            updateFollowDialogStatus(null);
        }
    }

    private void emitFollowPartialToMain() {
        emitFollowPartialToMain(true);
    }

    private void emitFollowPartialToMain(boolean force) {
        if (followScanFinished || mainWebView == null) return;
        long now = System.currentTimeMillis();
        if (!force && (now - lastFollowEmitMs) < 250L) return;
        lastFollowEmitMs = now;
        try {
            int fc;
            int gc;
            synchronized (followFollowersMap) {
                fc = followFollowersMap.size();
            }
            synchronized (followFollowingMap) {
                gc = followFollowingMap.size();
            }
            JSONObject obj = new JSONObject();
            obj.put("followers", mapValuesToArray(followFollowersMap));
            obj.put("following", mapValuesToArray(followFollowingMap));
            obj.put("followersLoaded", fc);
            obj.put("followingLoaded", gc);
            obj.put("phase", followPhase != null ? followPhase : "followers");
            obj.put("note", followStatusNote != null ? followStatusNote : "");
            obj.put("page", followCurrentPage);
            obj.put("complete", followFollowersComplete && followFollowingComplete);
            obj.put("followersComplete", followFollowersComplete);
            obj.put("followingComplete", followFollowingComplete);
            obj.put("followersNextMaxId", followFollowersNextMaxId != null ? followFollowersNextMaxId : "");
            obj.put("followingNextMaxId", followFollowingNextMaxId != null ? followFollowingNextMaxId : "");
            if (followExpectedFollowers > 0) obj.put("expectedFollowers", followExpectedFollowers);
            if (followExpectedFollowing > 0) obj.put("expectedFollowing", followExpectedFollowing);
            String js = "window.__onFollowProgress && window.__onFollowProgress("
                    + JSONObject.quote(obj.toString()) + ");";
            mainWebView.post(() -> mainWebView.evaluateJavascript(js, null));
        } catch (Exception ignored) {
        }
    }

    private void updateFollowDialogStatus(String note) {
        runOnUiThread(() -> {
            if (followStatusView == null) return;
            int fc;
            int gc;
            synchronized (followFollowersMap) {
                fc = followFollowersMap.size();
            }
            synchronized (followFollowingMap) {
                gc = followFollowingMap.size();
            }
            String fText = followExpectedFollowers > 0 ? fc + "/" + followExpectedFollowers : String.valueOf(fc);
            String gText = followExpectedFollowing > 0 ? gc + "/" + followExpectedFollowing : String.valueOf(gc);
            String base = fText + " followers · " + gText + " following";
            if (note != null && !note.isEmpty()) {
                followStatusView.setText(base + " — " + note);
            } else {
                String phaseLabel = "following".equals(followPhase) ? "Scanning Following"
                        : "followers".equals(followPhase) ? "Scanning Followers"
                        : "Opening profile";
                followStatusView.setText(base + " · " + phaseLabel);
            }
        });
    }

    private String buildFollowFinalPayload(String status, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("status", status);
            obj.put("followers", mapValuesToArray(followFollowersMap));
            obj.put("following", mapValuesToArray(followFollowingMap));
            boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
            obj.put("complete", followFollowersComplete && followFollowingComplete && !followRateLimited);
            obj.put("followersComplete", followFollowersComplete && !followRateLimited);
            obj.put("followingComplete", followFollowingComplete && !followRateLimited);
            obj.put("followersNextMaxId", followFollowersNextMaxId != null ? followFollowersNextMaxId : "");
            obj.put("followingNextMaxId", followFollowingNextMaxId != null ? followFollowingNextMaxId : "");
            if (followExpectedFollowers > 0) obj.put("expectedFollowers", followExpectedFollowers);
            if (followExpectedFollowing > 0) obj.put("expectedFollowing", followExpectedFollowing);
            if (message != null && !message.isEmpty()) {
                obj.put("message", message);
                if (hasAny && "ok".equals(status)) obj.put("error", message);
            }
            return obj.toString();
        } catch (Exception e) {
            return "{\"status\":\"error\",\"message\":\"Could not serialize follow results.\"}";
        }
    }

    private void injectFollowCollector(WebView view) {
        if (view == null || followScanFinished) return;
        String resumeCursor = "following".equals(followPhase)
                ? (followFollowingNextMaxId != null ? followFollowingNextMaxId : "")
                : (followFollowersNextMaxId != null ? followFollowersNextMaxId : "");
        int seedCount;
        Map<String, JSONObject> seedMap = "following".equals(followPhase) ? followFollowingMap : followFollowersMap;
        synchronized (seedMap) {
            seedCount = seedMap.size();
        }
        String init = "window.__rwFollowPhase = " + JSONObject.quote(followPhase)
                + "; window.__rwFollowUsername = " + JSONObject.quote(followUsername)
                + "; window.__rwFollowPk = " + JSONObject.quote(followViewerPk)
                + "; window.__rwFollowAutoScroll = " + (followAutoScroll ? "true" : "false")
                + "; window.__rwFollowResumeMaxId = " + JSONObject.quote(resumeCursor)
                + "; window.__rwFollowSeedCount = " + seedCount
                + "; window.__rwFollowSeedExpectedF = " + followExpectedFollowers
                + "; window.__rwFollowSeedExpectedG = " + followExpectedFollowing
                + ";\n" + FOLLOW_PAGE_HOOK_JS + "\n" + FOLLOW_PAGE_COLLECTOR_JS;
        view.evaluateJavascript(init, null);
    }

    private void openFollowListsScan(String reqId, String viewerPk, String viewerUsername,
                                     boolean interactive, String resumeJson) {
        if (followWebView != null) {
            deliverAsyncResult(reqId, "{\"status\":\"error\",\"message\":\"Follow check already running.\"}");
            return;
        }
        String cleanUser = viewerUsername == null ? "" : viewerUsername.replace("@", "").trim();
        if (cleanUser.isEmpty() && graphqlViewerName != null) {
            cleanUser = graphqlViewerName.replace("@", "").trim();
        }
        String cookies = readInstagramCookies();
        String resolvedPk = (viewerPk != null && !viewerPk.trim().isEmpty())
                ? viewerPk.trim()
                : extractCookieValue(cookies, "ds_user_id");
        if (resolvedPk == null) resolvedPk = "";
        followUsername = cleanUser;
        followViewerPk = resolvedPk;
        followTransitioning = false;
        followAutoScroll = true;
        followFollowersComplete = false;
        followFollowingComplete = false;
        followExpectedFollowers = 0;
        followExpectedFollowing = 0;
        followFollowersNextMaxId = "";
        followFollowingNextMaxId = "";
        followRateLimited = false;
        followRateMessage = "";
        followErrorMessage = "";
        followCurrentPage = 0;
        lastFollowEmitMs = 0L;
        synchronized (followFollowersMap) {
            followFollowersMap.clear();
        }
        synchronized (followFollowingMap) {
            followFollowingMap.clear();
        }
        if (resumeJson != null && !resumeJson.isEmpty()) {
            try {
                JSONObject resume = new JSONObject(resumeJson);
                followFollowersComplete = resume.optBoolean("followersComplete", false);
                followFollowingComplete = resume.optBoolean("followingComplete", false);
                followExpectedFollowers = Math.max(0, resume.optInt("expectedFollowers", 0));
                followExpectedFollowing = Math.max(0, resume.optInt("expectedFollowing", 0));
                followFollowersNextMaxId = resume.optString("followersNextMaxId", "").trim();
                followFollowingNextMaxId = resume.optString("followingNextMaxId", "").trim();
                org.json.JSONArray rf = resume.optJSONArray("followers");
                if (rf != null && rf.length() > 0) {
                    mergeFollowUsersBatch("followers", rf.toString());
                }
                org.json.JSONArray rg = resume.optJSONArray("following");
                if (rg != null && rg.length() > 0) {
                    mergeFollowUsersBatch("following", rg.toString());
                }
            } catch (Exception ignored) {
            }
        }
        if (followFollowersComplete && followFollowingComplete) {
            String payload = buildFollowFinalPayload("ok", "");
            deliverAsyncResult(reqId, payload);
            return;
        }
        boolean startOnFollowing = !cleanUser.isEmpty() && followFollowersComplete;
        followPhase = cleanUser.isEmpty() ? "resolve_user" : (startOnFollowing ? "following" : "followers");
        followStatusNote = cleanUser.isEmpty()
                ? "Opening Instagram profile..."
                : startOnFollowing
                ? "Resuming @" + cleanUser + "'s following from " + followFollowingMap.size() + "..."
                : followFollowersMap.size() > 0
                ? "Resuming @" + cleanUser + "'s followers from " + followFollowersMap.size() + "..."
                : "Opening @" + cleanUser + "'s followers...";

        final WebView webView;
        final Dialog dialog;
        if (interactive) {
            dialog = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
            dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
            followDialog = dialog;

            LinearLayout root = new LinearLayout(this);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setBackgroundColor(Color.WHITE);

            LinearLayout header = new LinearLayout(this);
            header.setOrientation(LinearLayout.HORIZONTAL);
            header.setGravity(Gravity.CENTER_VERTICAL);
            header.setPadding(28, 20, 18, 20);
            header.setBackgroundColor(Color.parseColor("#F8FAFC"));

            LinearLayout titleCol = new LinearLayout(this);
            titleCol.setOrientation(LinearLayout.VERTICAL);
            TextView title = new TextView(this);
            title.setText("Instagram Follow Check");
            title.setTextSize(14);
            title.setTextColor(Color.parseColor("#0F172A"));
            titleCol.addView(title);

            TextView subtitle = new TextView(this);
            subtitle.setText("0 followers · 0 following · Opening profile");
            subtitle.setTextSize(11);
            subtitle.setTextColor(Color.parseColor("#64748B"));
            followStatusView = subtitle;
            titleCol.addView(subtitle);
            header.addView(titleCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            Button autoBtn = new Button(this);
            autoBtn.setText("Pause");
            autoBtn.setAllCaps(false);
            followAutoBtn = autoBtn;
            header.addView(autoBtn);

            Button doneBtn = new Button(this);
            doneBtn.setText("Use lists");
            doneBtn.setAllCaps(false);
            header.addView(doneBtn);

            Button cancelBtn = new Button(this);
            cancelBtn.setText("Close");
            cancelBtn.setAllCaps(false);
            header.addView(cancelBtn);

            webView = new WebView(this);
            WebSettings ws = webView.getSettings();
            ws.setJavaScriptEnabled(true);
            ws.setDomStorageEnabled(true);
            ws.setDatabaseEnabled(true);
            ws.setUserAgentString(cachedMobileWebUa);
            ws.setMediaPlaybackRequiresUserGesture(true);
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(webView, true);

            root.addView(header, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            root.addView(webView, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            dialog.setContentView(root, new ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

            autoBtn.setOnClickListener(v -> {
                followAutoScroll = !followAutoScroll;
                autoBtn.setText(followAutoScroll ? "Pause" : "Auto");
                webView.evaluateJavascript("window.__rwFollowAutoScroll = " + (followAutoScroll ? "true" : "false") + ";", null);
            });
            doneBtn.setOnClickListener(v -> {
                if (followScanFinished) return;
                followScanFinished = true;
                String msg = followRateLimited ? followRateMessage : "";
                String payload = buildFollowFinalPayload("ok", msg);
                destroyFollowWebView();
                deliverAsyncResult(reqId, payload);
            });
            cancelBtn.setOnClickListener(v -> {
                if (followScanFinished) return;
                followScanFinished = true;
                boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
                String payload = buildFollowFinalPayload(hasAny ? "ok" : "error",
                        hasAny ? "" : "Follow check closed before lists finished loading.");
                destroyFollowWebView();
                deliverAsyncResult(reqId, payload);
            });
            dialog.setOnCancelListener(d -> {
                if (followScanFinished) return;
                followScanFinished = true;
                boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
                String payload = buildFollowFinalPayload(hasAny ? "ok" : "error",
                        hasAny ? "" : "Follow check closed before lists finished loading.");
                destroyFollowWebView();
                deliverAsyncResult(reqId, payload);
            });
            dialog.setOnKeyListener((d, keyCode, event) -> {
                if (keyCode == KeyEvent.KEYCODE_BACK) {
                    if (event.getAction() == KeyEvent.ACTION_DOWN) {
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            d.cancel();
                        }
                    }
                    return true;
                }
                return false;
            });
            dialog.show();
        } else {
            dialog = null;
            webView = createSilentInstagramWebView();
        }

        if (webView == null) {
            deliverAsyncResult(reqId, "{\"status\":\"error\",\"message\":\"Follow scanner unavailable.\"}");
            return;
        }
        followWebView = webView;
        followScanFinished = false;

        final AtomicBoolean settled = new AtomicBoolean(false);
        final Handler handler = new Handler(Looper.getMainLooper());
        followHandler = handler;

        final Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (settled.get() || followScanFinished || followWebView != webView) return;
                if (!followTransitioning) {
                    webView.evaluateJavascript(
                            "window.__rwFollowPoll && window.__rwFollowPoll();",
                            null
                    );
                }
                handler.postDelayed(this, 700L);
            }
        };

        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void addUsers(String kind, String usersJson) {
                if (settled.get() || followScanFinished) return;
                mergeFollowUsersBatch(kind, usersJson);
            }

            @JavascriptInterface
            public void setExpectedCounts(int followersCount, int followingCount) {
                if (settled.get() || followScanFinished) return;
                boolean changed = false;
                if (followersCount > 0 && followExpectedFollowers <= 0) {
                    followExpectedFollowers = followersCount;
                    changed = true;
                }
                if (followingCount > 0 && followExpectedFollowing <= 0) {
                    followExpectedFollowing = followingCount;
                    changed = true;
                }
                if (changed) {
                    emitFollowPartialToMain();
                    updateFollowDialogStatus(null);
                }
            }

            @JavascriptInterface
            public void setExactExpectedCounts(int followersCount, int followingCount) {
                if (settled.get() || followScanFinished) return;
                boolean changed = false;
                if (followersCount > 0 && followExpectedFollowers != followersCount) {
                    followExpectedFollowers = followersCount;
                    changed = true;
                }
                if (followingCount > 0 && followExpectedFollowing != followingCount) {
                    followExpectedFollowing = followingCount;
                    changed = true;
                }
                if (changed) {
                    emitFollowPartialToMain();
                    updateFollowDialogStatus(null);
                }
            }

            @JavascriptInterface
            public void reportProgress(String phase, String note, int page) {
                if (settled.get() || followScanFinished) return;
                if (phase != null && !phase.isEmpty()) followPhase = phase;
                if (note != null && !note.isEmpty()) followStatusNote = note;
                if (page >= 0) followCurrentPage = page;
                emitFollowPartialToMain();
                updateFollowDialogStatus(note);
            }

            @JavascriptInterface
            public void setCursor(String kind, String nextMaxId, boolean hasMore) {
                if (settled.get() || followScanFinished) return;
                String val = (hasMore && nextMaxId != null) ? nextMaxId.trim() : "";
                if ("following".equals(kind)) {
                    followFollowingNextMaxId = val;
                } else {
                    followFollowersNextMaxId = val;
                }
            }

            @JavascriptInterface
            public int getLoadedCount(String kind) {
                Map<String, JSONObject> map = "following".equals(kind) ? followFollowingMap : followFollowersMap;
                synchronized (map) {
                    return map.size();
                }
            }

            @JavascriptInterface
            public void setUsername(String resolvedName) {
                if (resolvedName == null) return;
                String cleaned = resolvedName.replace("@", "").trim();
                if (cleaned.isEmpty()) return;
                runOnUiThread(() -> {
                    if (settled.get() || followScanFinished || followWebView != webView) return;
                    if (!followUsername.equalsIgnoreCase(cleaned) || "resolve_user".equals(followPhase)) {
                        followUsername = cleaned;
                        followPhase = "followers";
                        followCurrentPage = 0;
                        followStatusNote = "Opening @" + cleaned + "'s followers...";
                        emitFollowPartialToMain();
                        updateFollowDialogStatus(followStatusNote);
                        webView.loadUrl("https://www.instagram.com/" + Uri.encode(cleaned) + "/followers/");
                    }
                });
            }

            @JavascriptInterface
            public void phaseDone(String kind, boolean complete, boolean rateLimited, String message) {
                runOnUiThread(() -> {
                    if (settled.get() || followScanFinished || followWebView != webView) return;
                    if (rateLimited) {
                        followRateLimited = true;
                        followRateMessage = (message != null && !message.isEmpty())
                                ? message
                                : "Instagram rate-limited this page (HTTP 429). Wait 2 minutes or tap Open IG page.";
                    }
                    if ("followers".equals(kind)) {
                        followFollowersComplete = complete;
                        if (complete) followFollowersNextMaxId = "";
                        if (message != null && !message.isEmpty() && followErrorMessage.isEmpty()) {
                            followErrorMessage = message;
                        }
                        if (rateLimited && followFollowersMap.isEmpty()) {
                            if (interactive) {
                                followAutoScroll = false;
                                if (followAutoBtn != null) followAutoBtn.setText("Auto");
                                updateFollowDialogStatus("Rate-limited — scroll manually or tap Use lists");
                                return;
                            }
                            settled.set(true);
                            followScanFinished = true;
                            String payload = buildFollowFinalPayload("rate_limited", followRateMessage);
                            destroyFollowWebView();
                            deliverAsyncResult(reqId, payload);
                            return;
                        }
                        if (followFollowingComplete) {
                            followPhase = "comparing";
                            followStatusNote = "Comparing " + followFollowersMap.size() + " followers vs " + followFollowingMap.size() + " following...";
                            emitFollowPartialToMain(true);
                            settled.set(true);
                            followScanFinished = true;
                            String payload = buildFollowFinalPayload("ok", followRateLimited ? followRateMessage : followErrorMessage);
                            destroyFollowWebView();
                            deliverAsyncResult(reqId, payload);
                            return;
                        }
                        if (!"following".equals(followPhase)) {
                            followPhase = "following";
                            followCurrentPage = 0;
                            followStatusNote = followFollowingMap.size() > 0
                                    ? "Followers done (" + followFollowersMap.size() + ") — resuming following from " + followFollowingMap.size() + "..."
                                    : "Followers done (" + followFollowersMap.size() + ") — opening following...";
                            followTransitioning = true;
                            emitFollowPartialToMain(true);
                            updateFollowDialogStatus("Switching to Following...");
                            handler.postDelayed(() -> {
                                if (settled.get() || followScanFinished || followWebView != webView) return;
                                String targetUrl = followUsername.isEmpty()
                                        ? "https://www.instagram.com/"
                                        : "https://www.instagram.com/" + Uri.encode(followUsername) + "/following/";
                                webView.loadUrl(targetUrl);
                            }, 650L);
                        }
                        return;
                    }
                    if ("following".equals(kind)) {
                        followFollowingComplete = complete;
                        if (complete) followFollowingNextMaxId = "";
                        if (message != null && !message.isEmpty() && followErrorMessage.isEmpty()) {
                            followErrorMessage = message;
                        }
                        boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
                        if (interactive && (rateLimited || !hasAny)) {
                            followAutoScroll = false;
                            if (followAutoBtn != null) followAutoBtn.setText("Auto");
                            updateFollowDialogStatus(rateLimited
                                    ? "Rate-limited — scroll manually or tap Use lists"
                                    : "Scroll to load, then tap Use lists");
                            return;
                        }
                        followPhase = "comparing";
                        followStatusNote = "Comparing " + followFollowersMap.size() + " followers vs " + followFollowingMap.size() + " following...";
                        emitFollowPartialToMain();
                        settled.set(true);
                        followScanFinished = true;
                        String status = hasAny ? "ok" : (followRateLimited ? "rate_limited" : "error");
                        String finalMsg = followRateLimited ? followRateMessage
                                : (!followErrorMessage.isEmpty()
                                        ? followErrorMessage
                                        : (!hasAny ? "Could not read followers or following from Instagram page." : ""));
                        String payload = buildFollowFinalPayload(status, finalMsg);
                        if (interactive) {
                            updateFollowDialogStatus("Done!");
                            handler.postDelayed(() -> {
                                destroyFollowWebView();
                                deliverAsyncResult(reqId, payload);
                            }, 400L);
                        } else {
                            destroyFollowWebView();
                            deliverAsyncResult(reqId, payload);
                        }
                    }
                });
            }

            @JavascriptInterface
            public void reportError(String status, String message) {
                runOnUiThread(() -> {
                    if (settled.get() || followScanFinished || followWebView != webView) return;
                    if ("rate_limited".equals(status)) {
                        followRateLimited = true;
                        followRateMessage = (message != null && !message.isEmpty())
                                ? message
                                : "Instagram rate-limited this page (HTTP 429).";
                        if (interactive) {
                            followAutoScroll = false;
                            if (followAutoBtn != null) followAutoBtn.setText("Auto");
                            updateFollowDialogStatus("Rate-limited — scroll manually or tap Use lists");
                            return;
                        }
                    }
                    if (interactive && !"login_required".equals(status)) {
                        updateFollowDialogStatus(message);
                        return;
                    }
                    settled.set(true);
                    followScanFinished = true;
                    boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
                    String outStatus = "login_required".equals(status) ? "login_required" : (hasAny ? "ok" : status);
                    String payload = buildFollowFinalPayload(outStatus, message);
                    destroyFollowWebView();
                    deliverAsyncResult(reqId, payload);
                });
            }
        }, "RWFollow");

        final Runnable timeout = () -> {
            if (settled.get() || followScanFinished || followWebView != webView) return;
            settled.set(true);
            followScanFinished = true;
            boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
            String payload = buildFollowFinalPayload(
                    hasAny ? "ok" : (followRateLimited ? "rate_limited" : "error"),
                    followRateLimited ? followRateMessage
                            : (hasAny ? "Partial list loaded before timeout." : "Follow check timed out.")
            );
            destroyFollowWebView();
            deliverAsyncResult(reqId, payload);
        };

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m != null && m.message() != null && m.message().contains("[FollowDOM]")) {
                    Log.i(TAG, "FollowJS: " + m.message());
                }
                return super.onConsoleMessage(m);
            }
        });

        final AtomicBoolean loopStarted = new AtomicBoolean(false);
        webView.setWebViewClient(createSilentInstagramClient(new SilentPageCallbacks() {
            @Override
            public void onPageStarted(WebView view, String url) {
                if (settled.get() || followScanFinished || followWebView != webView) return;
                String hookInit = "window.__rwFollowPhase = " + JSONObject.quote(followPhase)
                        + "; window.__rwFollowUsername = " + JSONObject.quote(followUsername)
                        + "; window.__rwFollowPk = " + JSONObject.quote(followViewerPk)
                        + ";\n" + FOLLOW_PAGE_HOOK_JS;
                view.evaluateJavascript(hookInit, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (settled.get() || followScanFinished || followWebView != webView) return;
                followTransitioning = false;
                if (url != null && url.contains("/accounts/login")) {
                    settled.set(true);
                    followScanFinished = true;
                    String payload = buildFollowFinalPayload("login_required",
                            "Instagram session expired. Sign in again.");
                    destroyFollowWebView();
                    deliverAsyncResult(reqId, payload);
                    return;
                }
                injectFollowCollector(view);
                if (loopStarted.compareAndSet(false, true)) {
                    handler.postDelayed(poll, 700L);
                }
            }

            @Override
            public void onMainFrameError() {
                if (!settled.get() && !followScanFinished && followWebView == webView) {
                    settled.set(true);
                    followScanFinished = true;
                    boolean hasAny = !followFollowersMap.isEmpty() || !followFollowingMap.isEmpty();
                    String payload = buildFollowFinalPayload(
                            hasAny ? "ok" : "error",
                            "Could not reach Instagram. Check your connection."
                    );
                    destroyFollowWebView();
                    deliverAsyncResult(reqId, payload);
                }
            }
        }));

        handler.postDelayed(timeout, interactive ? 360000L : 240000L);
        emitFollowPartialToMain(true);
        String startUrl = cleanUser.isEmpty()
                ? "https://www.instagram.com/"
                : "https://www.instagram.com/" + Uri.encode(cleanUser) + (startOnFollowing ? "/following/" : "/followers/");
        webView.loadUrl(startUrl);
    }

    private static final String FOLLOW_PAGE_HOOK_JS = """
            (function(){
              if (window.__rwFollowHooked) return;
              window.__rwFollowHooked = true;
              window.__rwFollowNet = {
                followersHasMore: null,
                followingHasMore: null,
                followersNextMaxId: '',
                followingNextMaxId: '',
                followersSeen: {},
                followingSeen: {},
                followersCount: 0,
                followingCount: 0,
                followersApiPages: 0,
                followingApiPages: 0,
                expectedFollowers: 0,
                expectedFollowing: 0,
                expectedExact: false,
                headers: {
                  appId: '936619743392459',
                  asbdId: '359341',
                  claim: ''
                },
                rateLimited: false,
                rateMsg: ''
              };
              function captureHeaderValue(name, val){
                if (!name || !val) return;
                var n = String(name).toLowerCase();
                var v = String(val).trim();
                if (!v) return;
                var h = window.__rwFollowNet.headers;
                if (n === 'x-ig-app-id') h.appId = v;
                else if (n === 'x-asbd-id') h.asbdId = v;
                else if (n === 'x-ig-www-claim' && v !== '0') h.claim = v;
              }
              function captureHeadersObj(headers){
                if (!headers) return;
                try {
                  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
                    headers.forEach(function(v, k){ captureHeaderValue(k, v); });
                  } else if (Array.isArray(headers)) {
                    for (var i = 0; i < headers.length; i++) {
                      if (headers[i] && headers[i].length >= 2) captureHeaderValue(headers[i][0], headers[i][1]);
                    }
                  } else if (typeof headers === 'object') {
                    for (var k in headers) {
                      if (Object.prototype.hasOwnProperty.call(headers, k)) captureHeaderValue(k, headers[k]);
                    }
                  }
                } catch (e) {}
              }
              function captureClaimFromResponse(res){
                try {
                  if (!res || !res.headers || !res.headers.get) return;
                  var c = res.headers.get('x-ig-set-www-claim');
                  if (c && c.trim() && c.trim() !== '0') {
                    window.__rwFollowNet.headers.claim = c.trim();
                  }
                } catch (e) {}
              }
              function mapUser(u){
                if (!u || typeof u !== 'object') return null;
                var username = String(u.username || '').replace(/^@/, '').trim();
                if (!username || !/^[A-Za-z0-9._]{1,35}$/.test(username)) return null;
                var viewer = String(window.__rwFollowUsername || '').replace(/^@/, '').toLowerCase();
                if (viewer && username.toLowerCase() === viewer) return null;
                return {
                  username: username,
                  fullName: String(u.full_name || u.fullName || ''),
                  avatar: String(u.profile_pic_url || u.profile_pic_url_hd || ''),
                  pk: String(u.pk || u.id || '')
                };
              }
              function pushUsers(kind, arr){
                if (!Array.isArray(arr) || arr.length === 0) return 0;
                var net = window.__rwFollowNet;
                var seen = kind === 'following' ? net.followingSeen : net.followersSeen;
                var mapped = [];
                for (var i = 0; i < arr.length; i++) {
                  var raw = arr[i];
                  var node = (raw && typeof raw === 'object' && raw.node) ? raw.node : raw;
                  var u = mapUser(node);
                  if (!u) continue;
                  var key = u.username.toLowerCase();
                  if (seen[key]) continue;
                  seen[key] = 1;
                  mapped.push(u);
                }
                if (kind === 'following') net.followingCount = Object.keys(seen).length;
                else net.followersCount = Object.keys(seen).length;
                if (mapped.length > 0 && window.RWFollow && window.RWFollow.addUsers) {
                  try { window.RWFollow.addUsers(kind, JSON.stringify(mapped)); } catch (e) {}
                }
                return mapped.length;
              }
              function reportExpected(fc, gc, exact){
                var net = window.__rwFollowNet;
                var changed = false;
                if (fc > 0 && (exact || !net.expectedFollowers)) {
                  net.expectedFollowers = fc;
                  changed = true;
                }
                if (gc > 0 && (exact || !net.expectedFollowing)) {
                  net.expectedFollowing = gc;
                  changed = true;
                }
                if (exact && (fc > 0 || gc > 0)) net.expectedExact = true;
                if (changed && window.RWFollow) {
                  try {
                    if (exact && window.RWFollow.setExactExpectedCounts) {
                      window.RWFollow.setExactExpectedCounts(net.expectedFollowers, net.expectedFollowing);
                    } else if (window.RWFollow.setExpectedCounts) {
                      window.RWFollow.setExpectedCounts(net.expectedFollowers, net.expectedFollowing);
                    }
                  } catch (e) {}
                }
              }
              window.__rwFollowPushUsers = pushUsers;
              window.__rwFollowReportExpected = reportExpected;
              function extractFriendlyName(body){
                if (!body) return '';
                if (typeof body === 'string') {
                  var m = body.match(/(?:^|&)fb_api_req_friendly_name=([^&]+)/);
                  return m ? decodeURIComponent(m[1]) : '';
                }
                if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
                  return String(body.get('fb_api_req_friendly_name') || '');
                }
                return '';
              }
              function inspectResponse(url, status, text, friendlyName){
                var u = String(url || '');
                if (u.indexOf('/friendships/') < 0 && u.indexOf('/graphql') < 0 && u.indexOf('/users/web_profile_info') < 0) return;
                if (status === 429) {
                  window.__rwFollowNet.rateLimited = true;
                  window.__rwFollowNet.rateMsg = 'Instagram rate-limited this page (HTTP 429). Wait 2 minutes or tap Open IG page.';
                  return;
                }
                if (!text || typeof text !== 'string') return;
                if (text.indexOf('Please wait a few minutes') >= 0 && text.indexOf('"status"') >= 0) {
                  window.__rwFollowNet.rateLimited = true;
                  window.__rwFollowNet.rateMsg = 'Instagram asked to wait a few minutes before loading more.';
                }
                var json = null;
                try { json = JSON.parse(text); } catch (e) { return; }
                if (!json || typeof json !== 'object') return;

                if (u.indexOf('/users/web_profile_info') >= 0) {
                  var pu = json.data && json.data.user;
                  if (pu && typeof pu === 'object') {
                    var efc = pu.edge_followed_by && typeof pu.edge_followed_by.count === 'number' ? pu.edge_followed_by.count : Number(pu.follower_count || 0);
                    var egc = pu.edge_follow && typeof pu.edge_follow.count === 'number' ? pu.edge_follow.count : Number(pu.following_count || 0);
                    if (efc > 0 || egc > 0) reportExpected(efc, egc, true);
                  }
                  return;
                }

                // Exact REST friendships endpoint: /api/v1/friendships/<pk>/(followers|following)/
                var restMatch = u.match(/\\/api\\/v1\\/friendships\\/(\\d+)\\/(followers|following)(?:\\/|\\?|$)/i);
                if (restMatch) {
                  var reqPk = restMatch[1];
                  var viewerPk = String(window.__rwFollowPk || '').trim();
                  if (viewerPk && reqPk && reqPk !== viewerPk) return;
                  var kind = restMatch[2].toLowerCase();
                  if (status !== 200 || json.status === 'fail' || !Array.isArray(json.users)) return;
                  if (kind === 'followers') window.__rwFollowNet.followersApiPages += 1;
                  else window.__rwFollowNet.followingApiPages += 1;
                  pushUsers(kind, json.users);
                  var prevMaxId = kind === 'followers'
                    ? window.__rwFollowNet.followersNextMaxId
                    : window.__rwFollowNet.followingNextMaxId;
                  var nextId = (json.next_max_id !== undefined && json.next_max_id !== null)
                    ? String(json.next_max_id).trim()
                    : '';
                  var more = Boolean(nextId)
                    && json.big_list !== false
                    && json.has_more !== false
                    && json.users.length > 0
                    && nextId !== prevMaxId;
                  if (kind === 'followers') {
                    window.__rwFollowNet.followersHasMore = more;
                    window.__rwFollowNet.followersNextMaxId = more ? nextId : '';
                  } else {
                    window.__rwFollowNet.followingHasMore = more;
                    window.__rwFollowNet.followingNextMaxId = more ? nextId : '';
                  }
                  if (window.RWFollow && window.RWFollow.setCursor) {
                    try { window.RWFollow.setCursor(kind, more ? nextId : '', more); } catch (e) {}
                  }
                  return;
                }
                if (u.indexOf('/graphql') < 0) return;

                var fn = String(friendlyName || '').toLowerCase();
                if (fn && (
                  fn.indexOf('suggest') >= 0 || fn.indexOf('chaining') >= 0 || fn.indexOf('mutual') >= 0
                  || fn.indexOf('discover') >= 0 || fn.indexOf('similar') >= 0 || fn.indexOf('recommended') >= 0
                  || fn.indexOf('ayml') >= 0 || fn.indexOf('comment') >= 0 || fn.indexOf('reel') >= 0
                  || fn.indexOf('storie') >= 0 || fn.indexOf('feed') >= 0
                )) {
                  return;
                }

                var vname = String(window.__rwFollowUsername || '').replace(/^@/, '').toLowerCase();
                var vpk = String(window.__rwFollowPk || '').trim();
                var stack = [{ obj: json, hint: '' }];
                var steps = 0;
                while (stack.length > 0 && steps < 3000) {
                  steps++;
                  var cur = stack.pop();
                  var o = cur.obj;
                  if (!o || typeof o !== 'object') continue;
                  if (Array.isArray(o)) {
                    for (var i = 0; i < o.length; i++) {
                      if (o[i] && typeof o[i] === 'object') stack.push({ obj: o[i], hint: cur.hint });
                    }
                    continue;
                  }
                  var uname = String(o.username || '').toLowerCase();
                  var opk = String(o.pk || o.id || '');
                  var isViewerObj = (vname && uname === vname) || (vpk && opk === vpk);
                  if (isViewerObj) {
                    var fc = typeof o.follower_count === 'number'
                      ? o.follower_count
                      : (o.edge_followed_by && typeof o.edge_followed_by.count === 'number' ? o.edge_followed_by.count : 0);
                    var gc = typeof o.following_count === 'number'
                      ? o.following_count
                      : (o.edge_follow && typeof o.edge_follow.count === 'number' ? o.edge_follow.count : 0);
                    if (fc > 0 || gc > 0) reportExpected(fc, gc, true);
                  }
                  for (var k in o) {
                    if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
                    var lk = k.toLowerCase();
                    if (lk.indexOf('suggest') >= 0 || lk.indexOf('chaining') >= 0 || lk.indexOf('discover') >= 0 || lk.indexOf('ayml') >= 0 || lk.indexOf('mutual') >= 0 || lk.indexOf('similar') >= 0) continue;
                    var v = o[k];
                    if (!v || typeof v !== 'object') continue;
                    var nextHint = cur.hint;
                    if (lk === 'edge_followed_by' || lk === 'xdt_api__v1__friendships__followers' || lk === 'xdt_api__v1__friendships__followers_v2') {
                      nextHint = 'followers';
                    } else if (lk === 'edge_follow' || lk === 'xdt_api__v1__friendships__following' || lk === 'xdt_api__v1__friendships__following_v2') {
                      nextHint = 'following';
                    }
                    if (k === 'edges' && Array.isArray(v) && nextHint) {
                      pushUsers(nextHint, v);
                    } else if (k === 'users' && Array.isArray(v) && nextHint) {
                      pushUsers(nextHint, v);
                    } else if (k === 'page_info' && v && typeof v.has_next_page === 'boolean' && nextHint) {
                      if (nextHint === 'followers') window.__rwFollowNet.followersHasMore = v.has_next_page;
                      else window.__rwFollowNet.followingHasMore = v.has_next_page;
                    } else {
                      stack.push({ obj: v, hint: nextHint });
                    }
                  }
                }
              }
              if (window.fetch) {
                var origFetch = window.fetch;
                window.fetch = function(input, init){
                  var isInternal = Boolean(init && init.__rwInternal);
                  var url = typeof input === 'string' ? input : (input && input.url) || '';
                  if (!isInternal) {
                    if (init && init.headers) captureHeadersObj(init.headers);
                    if (input && input.headers) captureHeadersObj(input.headers);
                  }
                  var fn = extractFriendlyName(init && init.body);
                  if (!fn && init && init.headers && typeof init.headers === 'object') {
                    fn = init.headers['X-FB-Friendly-Name'] || init.headers['x-fb-friendly-name'] || '';
                  }
                  return origFetch.apply(this, arguments).then(function(res){
                    try {
                      captureClaimFromResponse(res);
                      if (!isInternal && url && (url.indexOf('/friendships/') >= 0 || url.indexOf('/graphql') >= 0 || url.indexOf('/users/web_profile_info') >= 0)) {
                        var st = res.status;
                        res.clone().text().then(function(t){ inspectResponse(url, st, t, fn); }).catch(function(){});
                      }
                    } catch (e) {}
                    return res;
                  });
                };
              }
              if (window.XMLHttpRequest && XMLHttpRequest.prototype) {
                var origOpen = XMLHttpRequest.prototype.open;
                var origSend = XMLHttpRequest.prototype.send;
                var origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
                XMLHttpRequest.prototype.open = function(m, u){
                  this.__rwFollowUrl = String(u || '');
                  this.__rwFollowFn = '';
                  return origOpen.apply(this, arguments);
                };
                XMLHttpRequest.prototype.setRequestHeader = function(k, v){
                  captureHeaderValue(k, v);
                  if (k && String(k).toLowerCase() === 'x-fb-friendly-name') {
                    this.__rwFollowFn = String(v || '');
                  }
                  return origSetHeader.apply(this, arguments);
                };
                XMLHttpRequest.prototype.send = function(body){
                  var xhr = this;
                  if (!xhr.__rwFollowFn && body) {
                    xhr.__rwFollowFn = extractFriendlyName(body);
                  }
                  xhr.addEventListener('load', function(){
                    try {
                      var claim = xhr.getResponseHeader && xhr.getResponseHeader('x-ig-set-www-claim');
                      if (claim && claim.trim() && claim.trim() !== '0') {
                        window.__rwFollowNet.headers.claim = claim.trim();
                      }
                      var url = xhr.__rwFollowUrl || '';
                      if (url.indexOf('/friendships/') >= 0 || url.indexOf('/graphql') >= 0 || url.indexOf('/users/web_profile_info') >= 0) {
                        inspectResponse(url, xhr.status, xhr.responseText || '', xhr.__rwFollowFn || '');
                      }
                    } catch (e) {}
                  });
                  return origSend.apply(this, arguments);
                };
              }
            })();
            """;

    private static final String FOLLOW_PAGE_COLLECTOR_JS = """
            (function(){
              var RESERVED = {
                explore:1, reels:1, reel:1, p:1, tv:1, stories:1, direct:1, accounts:1,
                your_activity:1, about:1, legal:1, privacy:1, terms:1, developer:1,
                api:1, graphql:1, static:1, session:1, challenge:1, consent:1, oauth:1,
                download:1, directory:1, nametag:1, archive:1, notifications:1, create:1
              };
              var ROW_ACTION_WORDS = { follow:1, following:1, 'follow back':1, requested:1, remove:1 };
              var IGNORE_NAME_WORDS = { follow:1, following:1, 'follow back':1, requested:1, remove:1, message:1, verified:1 };
              if (!window.__rwFollowDomState) {
                window.__rwFollowDomState = {
                  seenFollowers: {},
                  seenFollowing: {},
                  followersCount: 0,
                  followingCount: 0,
                  noGrowthTicks: 0,
                  scrolls: 0,
                  clickedTab: false,
                  expectedFetched: false,
                  cursorBusy: false,
                  cursorLoopStarted: false,
                  cursorPageSize: 100,
                  cursorSeen: {},
                  cursorAttempts: {},
                  cursorFails: 0,
                  cursorDone: false,
                  cursorFailed: false,
                  cursorErrorMsg: '',
                  cursorNextAt: 0,
                  cursorResumedResetDone: false,
                  doneSent: false
                };
              }
              if (window.__rwFollowNet) {
                if (window.__rwFollowSeedExpectedF > 0 && !window.__rwFollowNet.expectedFollowers) {
                  window.__rwFollowNet.expectedFollowers = window.__rwFollowSeedExpectedF;
                }
                if (window.__rwFollowSeedExpectedG > 0 && !window.__rwFollowNet.expectedFollowing) {
                  window.__rwFollowNet.expectedFollowing = window.__rwFollowSeedExpectedG;
                }
              }
              function clean(s){ return String(s || '').replace(/\\s+/g, ' ').trim(); }
              function ck(n){
                var parts = String(document.cookie || '').split(';');
                for (var i = 0; i < parts.length; i++) {
                  var p = parts[i].trim();
                  if (p.indexOf(n + '=') === 0) return decodeURIComponent(p.substring(n.length + 1));
                }
                return '';
              }
              function parseHumanCount(text){
                var m = String(text || '').replace(/,/g, '').match(/(\\d+(?:\\.\\d+)?)\\s*([kKmM])?/);
                if (!m) return 0;
                var val = Number(m[1] || 0);
                if (!Number.isFinite(val) || val <= 0) return 0;
                if (m[2] && m[2].toLowerCase() === 'k') val *= 1000;
                else if (m[2] && m[2].toLowerCase() === 'm') val *= 1000000;
                return Math.round(val);
              }
              function readProfileCounts(){
                var net = window.__rwFollowNet || {};
                if (net.expectedExact) return;
                var fc = 0;
                var gc = 0;
                var fLink = document.querySelector('a[href*="/followers"]');
                var gLink = document.querySelector('a[href*="/following"]');
                if (fLink) fc = parseHumanCount(fLink.innerText || fLink.textContent || '');
                if (gLink) gc = parseHumanCount(gLink.innerText || gLink.textContent || '');
                if (fc <= 0 || gc <= 0) {
                  var metaDesc = document.querySelector('meta[name="description"]');
                  var md = metaDesc ? String(metaDesc.getAttribute('content') || '') : '';
                  if (md) {
                    if (fc <= 0) {
                      var fm = md.match(/([0-9.,]+[kKmM]?)\\s+Followers?/i);
                      if (fm) fc = parseHumanCount(fm[1]);
                    }
                    if (gc <= 0) {
                      var gm = md.match(/([0-9.,]+[kKmM]?)\\s+Following/i);
                      if (gm) gc = parseHumanCount(gm[1]);
                    }
                  }
                }
                if ((fc > 0 || gc > 0) && window.__rwFollowReportExpected) {
                  window.__rwFollowReportExpected(fc, gc, false);
                }
              }
              function igApiHeaders(){
                var netHeaders = (window.__rwFollowNet && window.__rwFollowNet.headers) || {};
                var claim = netHeaders.claim || '';
                if (!claim) {
                  try { claim = sessionStorage.getItem('www-claim-v2') || '0'; } catch (e) { claim = '0'; }
                }
                return {
                  'accept': '*/*',
                  'x-ig-app-id': netHeaders.appId || '936619743392459',
                  'x-asbd-id': netHeaders.asbdId || '359341',
                  'x-ig-www-claim': claim || '0',
                  'x-requested-with': 'XMLHttpRequest',
                  'x-csrftoken': ck('csrftoken')
                };
              }
              async function fetchExpectedCountsIfMissing(){
                var st = window.__rwFollowDomState;
                var net = window.__rwFollowNet || {};
                if (st.expectedFetched || net.expectedExact) return;
                var uname = String(window.__rwFollowUsername || '').replace(/^@/, '').trim();
                var pk = ck('ds_user_id') || window.__rwFollowPk || '';
                if (!uname && !pk) return;
                st.expectedFetched = true;
                try {
                  var url = uname
                    ? '/api/v1/users/web_profile_info/?username=' + encodeURIComponent(uname)
                    : '/api/v1/users/' + encodeURIComponent(pk) + '/info/';
                  var res = await fetch(url, { method: 'GET', credentials: 'include', headers: igApiHeaders(), __rwInternal: true });
                  // Never poison net.rateLimited from this optional profile-count lookup:
                  // Instagram aggressively 429s web_profile_info even when friendships/ works.
                  if (!res.ok) return;
                  var json = await res.json();
                  var pu = (json && json.data && json.data.user) || (json && json.user) || null;
                  if (pu && typeof pu === 'object') {
                    var fc = pu.edge_followed_by && typeof pu.edge_followed_by.count === 'number'
                      ? pu.edge_followed_by.count
                      : Number(pu.follower_count || 0);
                    var gc = pu.edge_follow && typeof pu.edge_follow.count === 'number'
                      ? pu.edge_follow.count
                      : Number(pu.following_count || 0);
                    if ((fc > 0 || gc > 0) && window.__rwFollowReportExpected) {
                      window.__rwFollowReportExpected(fc, gc, true);
                    }
                  }
                } catch (e) {}
              }
              function findOwnUsername(){
                var links = document.querySelectorAll('a[href^="/"]');
                for (var i = 0; i < links.length; i++) {
                  var a = links[i];
                  var href = a.getAttribute('href') || '';
                  var m = href.match(/^\\/([A-Za-z0-9._]{1,35})\\/?$/);
                  if (!m || RESERVED[m[1].toLowerCase()]) continue;
                  var lbl = clean(a.getAttribute('aria-label') || a.innerText || '');
                  var img = a.querySelector('img[alt]');
                  var alt = img ? clean(img.getAttribute('alt') || '') : '';
                  if (/profile/i.test(lbl) || /profile picture/i.test(alt)) return m[1];
                }
                var html = document.documentElement ? document.documentElement.innerHTML : '';
                var vm = html.match(/"viewer"\\s*:\\s*\\{[^}]*"username"\\s*:\\s*"([A-Za-z0-9._]{1,35})"/);
                if (vm) return vm[1];
                return '';
              }
              function findSuggestedBoundary(root){
                var els = root.querySelectorAll('h1, h2, h3, h4, span, div');
                for (var i = 0; i < els.length; i++) {
                  if (els[i].children.length > 1) continue;
                  var t = clean(els[i].textContent || '');
                  if (/^(Suggested(?: for you)?|Suggestions(?: for you)?|Discover people|People you may know|Similar accounts|Suggested accounts)$/i.test(t)) {
                    return els[i];
                  }
                }
                return null;
              }
              function findScrollable(container){
                if (!container) return null;
                var best = null;
                var bestHeight = 0;
                var divs = container.querySelectorAll('div');
                for (var i = 0; i < divs.length; i++) {
                  var d = divs[i];
                  if (d.scrollHeight <= d.clientHeight + 25) continue;
                  var st = window.getComputedStyle(d);
                  if (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') {
                    if (d.scrollHeight > bestHeight) {
                      bestHeight = d.scrollHeight;
                      best = d;
                    }
                  }
                }
                return best;
              }
              function detectVisibleListKind(fallbackKind){
                var p = String(window.location.pathname || '').toLowerCase();
                if (p.indexOf('/following') >= 0) return 'following';
                if (p.indexOf('/followers') >= 0) return 'followers';
                var dialog = document.querySelector('[role="dialog"]');
                if (dialog) {
                  var heads = dialog.querySelectorAll('h1, h2, h3, [role="heading"], header, span');
                  for (var i = 0; i < heads.length && i < 12; i++) {
                    var t = clean(heads[i].textContent || '').toLowerCase();
                    if (t === 'following') return 'following';
                    if (t === 'followers') return 'followers';
                  }
                }
                return fallbackKind;
              }
              function hasFollowRowActionButton(row){
                if (!row) return false;
                var btns = row.querySelectorAll('button, [role="button"]');
                for (var i = 0; i < btns.length; i++) {
                  var txt = clean(btns[i].innerText || btns[i].textContent || '').toLowerCase();
                  if (ROW_ACTION_WORDS[txt]) return true;
                }
                return false;
              }
              function scrapeDomStrict(kind){
                var st = window.__rwFollowDomState;
                var activeKind = detectVisibleListKind(kind);
                var dialog = document.querySelector('[role="dialog"]');
                var onListRoute = window.location.pathname.indexOf('/' + activeKind) >= 0;
                var container = dialog || (onListRoute ? (document.querySelector('[role="main"]') || document.body) : null);
                if (!container) return { added: 0, total: 0, container: null, kind: activeKind };

                // If network interception already delivered clean API data for this list,
                // never mix fuzzy DOM links on top of it. Also wait briefly for the
                // initial network payload before falling back to strict DOM scraping.
                var net = window.__rwFollowNet || {};
                var netCount = activeKind === 'following' ? net.followingCount : net.followersCount;
                if (netCount > 0 || st.scrolls < 2) {
                  return { added: 0, total: netCount, container: container, kind: activeKind };
                }

                var seen = activeKind === 'following' ? st.seenFollowing : st.seenFollowers;
                var viewer = String(window.__rwFollowUsername || '').replace(/^@/, '').toLowerCase();
                var boundary = findSuggestedBoundary(container);
                var links = container.querySelectorAll('a[href^="/"]');
                var batch = [];
                for (var i = 0; i < links.length; i++) {
                  var a = links[i];
                  if (a.closest('nav') || a.closest('header') || a.closest('footer')) continue;
                  if (boundary && (boundary.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
                  var href = a.getAttribute('href') || '';
                  var m = href.match(/^\\/([A-Za-z0-9._]{1,35})\\/?$/);
                  if (!m) continue;
                  var handle = m[1];
                  var lower = handle.toLowerCase();
                  if (RESERVED[lower] || (viewer && lower === viewer)) continue;

                  // Walk up to the row containing both avatar and Follow/Following/Remove button.
                  var row = a.parentElement;
                  var validRow = null;
                  for (var depth = 0; depth < 6 && row && row !== container; depth++) {
                    if (row.querySelector('img') && hasFollowRowActionButton(row)) {
                      var rowLinks = row.querySelectorAll('a[href^="/"]');
                      var distinctHandles = {};
                      for (var rl = 0; rl < rowLinks.length; rl++) {
                        var rm = (rowLinks[rl].getAttribute('href') || '').match(/^\\/([A-Za-z0-9._]{1,35})\\/?$/);
                        if (rm && !RESERVED[rm[1].toLowerCase()]) distinctHandles[rm[1].toLowerCase()] = 1;
                      }
                      if (Object.keys(distinctHandles).length === 1) {
                        validRow = row;
                        break;
                      }
                    }
                    row = row.parentElement;
                  }
                  if (!validRow) continue;
                  if (seen[lower]) continue;
                  seen[lower] = 1;

                  var avatar = '';
                  var fullName = '';
                  var img = validRow.querySelector('img');
                  if (img && img.src) avatar = String(img.src);
                  var spans = validRow.querySelectorAll('span');
                  for (var s = 0; s < spans.length; s++) {
                    if (spans[s].children.length > 0) continue;
                    var txt = clean(spans[s].innerText || '');
                    if (!txt) continue;
                    var tl = txt.toLowerCase();
                    if (tl === lower || IGNORE_NAME_WORDS[tl]) continue;
                    if (txt.length >= 1 && txt.length <= 60) {
                      fullName = txt;
                      break;
                    }
                  }
                  batch.push({ username: handle, fullName: fullName, avatar: avatar, pk: '' });
                }
                if (batch.length > 0 && window.RWFollow && window.RWFollow.addUsers) {
                  try { window.RWFollow.addUsers(activeKind, JSON.stringify(batch)); } catch (e) {}
                }
                return { added: batch.length, total: Object.keys(seen).length, container: container, kind: activeKind };
              }
              function clickListTabIfNeeded(kind){
                var st = window.__rwFollowDomState;
                if (st.clickedTab) return false;
                if (document.querySelector('[role="dialog"]') || window.location.pathname.indexOf('/' + kind) >= 0) {
                  return false;
                }
                var link = document.querySelector('a[href*="/' + kind + '"]');
                if (!link) {
                  var candidates = document.querySelectorAll('a, button, [role="link"]');
                  for (var i = 0; i < candidates.length; i++) {
                    var txt = clean(candidates[i].innerText || '');
                    if (new RegExp('\\\\b' + kind + '\\\\b', 'i').test(txt)) {
                      link = candidates[i];
                      break;
                    }
                  }
                }
                if (link) {
                  st.clickedTab = true;
                  link.click();
                  return true;
                }
                return false;
              }
              function sleepMs(ms){
                return new Promise(function(resolve){ setTimeout(resolve, ms); });
              }
              async function fetchNextCursorPage(kind, initialMaxId){
                var st = window.__rwFollowDomState;
                var net = window.__rwFollowNet || {};
                var pk = ck('ds_user_id') || window.__rwFollowPk || '';
                if (!pk || st.cursorBusy || st.cursorDone || st.cursorFailed || net.rateLimited) return;
                st.cursorBusy = true;
                var maxId = initialMaxId ? String(initialMaxId).trim() : '';
                var seedBase = Number(window.__rwFollowSeedCount || 0) || 0;
                try {
                  while (!st.doneSent && !st.cursorDone && !st.cursorFailed && !net.rateLimited) {
                    if (!window.__rwFollowAutoScroll) break;
                    var cursorKey = maxId ? maxId : '__FIRST__';
                    var attempts = st.cursorAttempts[cursorKey] || 0;
                    if (attempts >= 3 || (maxId && st.cursorSeen[cursorKey] && attempts >= 1)) {
                      st.cursorFailed = true;
                      st.cursorErrorMsg = 'Stopped retrying stalled ' + kind + ' page.';
                      break;
                    }
                    st.cursorAttempts[cursorKey] = attempts + 1;
                    var pageNum = (kind === 'following' ? (net.followingApiPages || 0) : (net.followersApiPages || 0)) + 1;
                    var loadedSoFar = Math.max(
                      seedBase,
                      kind === 'following' ? (net.followingCount || 0) : (net.followersCount || 0)
                    );
                    if (window.RWFollow && window.RWFollow.getLoadedCount) {
                      try {
                        var realCount = Number(window.RWFollow.getLoadedCount(kind) || 0);
                        if (realCount > loadedSoFar) loadedSoFar = realCount;
                      } catch (e) {}
                    }
                    var expSoFar = kind === 'following' ? (net.expectedFollowing || 0) : (net.expectedFollowers || 0);
                    if (window.RWFollow && window.RWFollow.reportProgress) {
                      var progressLabel = 'Loading ' + kind + ' (page ' + pageNum
                        + (loadedSoFar > 0 ? ' · ' + loadedSoFar + (expSoFar > 0 ? '/' + expSoFar : '') : '') + ')...';
                      try { window.RWFollow.reportProgress(kind, progressLabel, pageNum); } catch (e) {}
                    }
                    var qs = 'count=' + st.cursorPageSize + '&search_surface=follow_list_page';
                    if (maxId) qs += '&max_id=' + encodeURIComponent(maxId);
                    var url = '/api/v1/friendships/' + encodeURIComponent(pk) + '/' + kind + '/?' + qs;
                    var res = await fetch(url, {
                      method: 'GET',
                      credentials: 'include',
                      headers: igApiHeaders(),
                      __rwInternal: true
                    });
                    var newClaim = res.headers && res.headers.get ? res.headers.get('x-ig-set-www-claim') : '';
                    if (newClaim && newClaim.trim() && newClaim.trim() !== '0' && net.headers) {
                      net.headers.claim = newClaim.trim();
                    }
                    if (res.status === 401) {
                      st.doneSent = true;
                      window.RWFollow.reportError('login_required', 'Instagram session expired. Sign in again.');
                      break;
                    }
                    if (res.status === 429) {
                      net.rateLimited = true;
                      net.rateMsg = 'Instagram rate-limited ' + kind + ' (HTTP 429) on page ' + pageNum + '. Progress saved — wait 1–2 min and tap Resume loading.';
                      if (window.RWFollow && window.RWFollow.setCursor) {
                        try { window.RWFollow.setCursor(kind, maxId, true); } catch (e) {}
                      }
                      break;
                    }
                    if (res.status === 400 && st.cursorPageSize > 50) {
                      st.cursorPageSize = 50;
                      st.cursorAttempts[cursorKey] = attempts;
                      await sleepMs(200);
                      continue;
                    }
                    if (res.status === 400 && st.cursorPageSize > 24) {
                      st.cursorPageSize = 24;
                      st.cursorAttempts[cursorKey] = attempts;
                      await sleepMs(250);
                      continue;
                    }
                    if (res.status === 400 && maxId && !st.cursorResumedResetDone) {
                      st.cursorResumedResetDone = true;
                      maxId = '';
                      await sleepMs(250);
                      continue;
                    }
                    if (!res.ok) {
                      st.cursorFails += 1;
                      if (st.cursorFails >= 3) {
                        st.cursorFailed = true;
                        st.cursorErrorMsg = 'Instagram returned HTTP ' + res.status + ' while loading ' + kind + ' (page ' + pageNum + '). Progress saved — tap Resume loading.';
                        if (window.RWFollow && window.RWFollow.setCursor) {
                          try { window.RWFollow.setCursor(kind, maxId, true); } catch (e) {}
                        }
                        break;
                      }
                      await sleepMs(900 * st.cursorFails);
                      continue;
                    }
                    var txt = await res.text();
                    if (txt.indexOf('Please wait a few minutes') >= 0 && txt.indexOf('"status"') >= 0) {
                      net.rateLimited = true;
                      net.rateMsg = 'Instagram asked to wait while loading ' + kind + ' (page ' + pageNum + '). Progress saved — tap Resume loading shortly.';
                      if (window.RWFollow && window.RWFollow.setCursor) {
                        try { window.RWFollow.setCursor(kind, maxId, true); } catch (e) {}
                      }
                      break;
                    }
                    var json = null;
                    try { json = JSON.parse(txt); } catch (e) { json = null; }
                    if (!json || json.status === 'fail' || !Array.isArray(json.users)) {
                      st.cursorFails += 1;
                      if (st.cursorFails >= 3) {
                        st.cursorFailed = true;
                        var igMsg = (json && json.message) ? ' (' + String(json.message) + ')' : '';
                        st.cursorErrorMsg = 'Instagram paused ' + kind + ' pages' + igMsg + '. Progress saved — tap Resume loading.';
                        if (window.RWFollow && window.RWFollow.setCursor) {
                          try { window.RWFollow.setCursor(kind, maxId, true); } catch (e) {}
                        }
                        break;
                      }
                      await sleepMs(900 * st.cursorFails);
                      continue;
                    }
                    if (kind === 'following') net.followingApiPages = (net.followingApiPages || 0) + 1;
                    else net.followersApiPages = (net.followersApiPages || 0) + 1;
                    st.cursorFails = 0;
                    if (maxId) st.cursorSeen[cursorKey] = 1;
                    if (window.__rwFollowPushUsers) window.__rwFollowPushUsers(kind, json.users);
                    var nextId = (json.next_max_id !== undefined && json.next_max_id !== null)
                      ? String(json.next_max_id).trim()
                      : '';
                    var repeated = Boolean(nextId && (nextId === maxId || st.cursorSeen[nextId]));
                    var more = Boolean(nextId) && !repeated && json.big_list !== false && json.has_more !== false && json.users.length > 0;
                    if (kind === 'followers') {
                      net.followersHasMore = more;
                      net.followersNextMaxId = more ? nextId : '';
                    } else {
                      net.followingHasMore = more;
                      net.followingNextMaxId = more ? nextId : '';
                    }
                    if (window.RWFollow && window.RWFollow.setCursor) {
                      try { window.RWFollow.setCursor(kind, more ? nextId : '', more); } catch (e) {}
                    }
                    if (!more) {
                      st.cursorDone = true;
                      break;
                    }
                    maxId = nextId;
                    await sleepMs(220 + Math.floor(Math.random() * 140));
                  }
                } catch (e) {
                  st.cursorFails += 1;
                  if (st.cursorFails >= 3) {
                    st.cursorFailed = true;
                    st.cursorErrorMsg = 'Network error while loading ' + kind + '. Progress saved — tap Resume loading.';
                  }
                  if (window.RWFollow && window.RWFollow.setCursor) {
                    try { window.RWFollow.setCursor(kind, maxId, true); } catch (e) {}
                  }
                } finally {
                  st.cursorBusy = false;
                }
              }
              window.__rwFollowPoll = function(){
                var st = window.__rwFollowDomState;
                if (document.querySelector('input[type="password"]')) {
                  if (!st.doneSent) {
                    st.doneSent = true;
                    window.RWFollow.reportError('login_required', 'Instagram session expired. Sign in again.');
                  }
                  return;
                }
                var phase = window.__rwFollowPhase || 'followers';
                if (phase === 'resolve_user') {
                  if (!st.doneSent) {
                    var found = findOwnUsername();
                    if (found) {
                      st.doneSent = true;
                      window.RWFollow.setUsername(found);
                    }
                  }
                  return;
                }
                readProfileCounts();
                if (!st.expectedFetched && st.scrolls >= 1) {
                  void fetchExpectedCountsIfMissing();
                }

                var scraped = scrapeDomStrict(phase);
                var net = window.__rwFollowNet || {};
                var netTotal = phase === 'following' ? net.followingCount : net.followersCount;
                var total = Math.max(scraped.total, netTotal);
                var prevTotal = phase === 'following' ? st.followingCount : st.followersCount;
                if (total > prevTotal) {
                  if (phase === 'following') st.followingCount = total;
                  else st.followersCount = total;
                  st.noGrowthTicks = 0;
                } else if (!st.cursorBusy) {
                  st.noGrowthTicks += 1;
                }
                if (st.doneSent) return;

                var bodyText = clean(document.body ? document.body.innerText : '');
                if (bodyText.indexOf('Please wait a few minutes') >= 0 || bodyText.indexOf('Try again later') >= 0) {
                  st.doneSent = true;
                  window.RWFollow.phaseDone(phase, false, true, 'Instagram asked to wait a few minutes before loading more.');
                  return;
                }
                if (net.rateLimited) {
                  st.doneSent = true;
                  window.RWFollow.phaseDone(phase, false, true, net.rateMsg || 'Instagram rate-limited this page (HTTP 429).');
                  return;
                }
                if (!window.__rwFollowAutoScroll) return;

                if (clickListTabIfNeeded(phase)) return;

                var apiHasMore = phase === 'following' ? net.followingHasMore : net.followersHasMore;
                var nextMaxId = phase === 'following' ? net.followingNextMaxId : net.followersNextMaxId;
                var resumeMaxId = String(window.__rwFollowResumeMaxId || '').trim();
                var effectiveMaxId = nextMaxId || resumeMaxId;
                var expected = phase === 'following' ? net.expectedFollowing : net.expectedFollowers;
                var effectiveTotal = Math.max(total, Number(window.__rwFollowSeedCount || 0) || 0);
                if (window.RWFollow && window.RWFollow.getLoadedCount) {
                  try {
                    var trueTotal = Number(window.RWFollow.getLoadedCount(phase) || 0);
                    if (trueTotal > effectiveTotal) effectiveTotal = trueTotal;
                  } catch (e) {}
                }
                console.warn('[FollowDOM] phase=' + phase + ' total=' + effectiveTotal + ' net=' + netTotal + ' expected=' + expected + ' noGrowth=' + st.noGrowthTicks + ' scrolls=' + st.scrolls + ' apiHasMore=' + apiHasMore + ' hasMaxId=' + Boolean(effectiveMaxId) + ' cursorDone=' + st.cursorDone + ' fails=' + st.cursorFails);

                if ((apiHasMore === false || st.cursorDone) && effectiveTotal > 0) {
                  var apiComplete = expected > 0 ? effectiveTotal >= Math.floor(expected * 0.90) : true;
                  if (st.cursorDone || st.noGrowthTicks >= 2) {
                    st.doneSent = true;
                    window.RWFollow.phaseDone(
                      phase,
                      apiComplete,
                      false,
                      apiComplete ? '' : 'Instagram returned fewer ' + phase + ' (' + effectiveTotal + ' of ' + expected + ') than shown on your profile.'
                    );
                    return;
                  }
                }
                // Launch the fast continuous cursor loop right away when resuming from a saved
                // cursor, when Instagram gave us a next_max_id, or after 1 tick if no network data arrived.
                if (!st.cursorDone && !st.cursorFailed && !st.cursorBusy) {
                  if (resumeMaxId && !st.cursorLoopStarted) {
                    st.cursorLoopStarted = true;
                    window.__rwFollowResumeMaxId = '';
                    void fetchNextCursorPage(phase, resumeMaxId);
                    return;
                  }
                  if (nextMaxId) {
                    st.cursorLoopStarted = true;
                    void fetchNextCursorPage(phase, nextMaxId);
                    return;
                  }
                  if (netTotal === 0 && st.scrolls >= 1 && apiHasMore !== false) {
                    st.cursorLoopStarted = true;
                    void fetchNextCursorPage(phase, '');
                    return;
                  }
                }
                if (st.cursorFailed && !st.cursorBusy && effectiveTotal > 0 && st.noGrowthTicks >= 3) {
                  var partialComplete = expected > 0 && effectiveTotal >= Math.floor(expected * 0.92);
                  st.doneSent = true;
                  window.RWFollow.phaseDone(phase, partialComplete, false, partialComplete ? '' : (st.cursorErrorMsg || 'Could not finish loading ' + phase + '.'));
                  return;
                }
                if (!st.cursorBusy && st.noGrowthTicks >= 9 && (effectiveTotal > 0 || st.scrolls >= 3)) {
                  var looksComplete = (apiHasMore === false) && (expected === 0 || effectiveTotal >= Math.floor(expected * 0.90));
                  st.doneSent = true;
                  window.RWFollow.phaseDone(phase, looksComplete, false, looksComplete ? '' : (st.cursorErrorMsg || ''));
                  return;
                }
                if (st.scrolls >= 250) {
                  st.doneSent = true;
                  window.RWFollow.phaseDone(phase, false, false, 'Reached scroll limit for one pass.');
                  return;
                }
                var scroller = findScrollable(scraped.container);
                if (scroller) {
                  scroller.scrollTop = scroller.scrollHeight;
                  scroller.scrollBy(0, Math.max(400, Math.round(scroller.clientHeight * 0.9)));
                } else {
                  window.scrollTo(0, document.body ? document.body.scrollHeight : 10000);
                  window.scrollBy(0, 750);
                }
                st.scrolls += 1;
              };
            })();
            """;

    // ---------------------------------------------------------------------
    // Watch history check: silently loads Your Activity -> Watch history in
    // an INVISIBLE WebView, scrolls it and collects watched reel links.
    // ---------------------------------------------------------------------

    private WebView watchWebView;
    private Handler watchHandler;
    private boolean watchScanFinished;

    private void destroyWatchWebView() {
        if (watchHandler != null) {
            watchHandler.removeCallbacksAndMessages(null);
            watchHandler = null;
        }
        if (watchWebView != null) {
            try {
                if (watchWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) watchWebView.getParent()).removeView(watchWebView);
                }
                watchWebView.stopLoading();
                watchWebView.destroy();
            } catch (Exception ignored) {
            }
            watchWebView = null;
        }
    }

    private void openWatchHistoryScan() {
        if (watchWebView != null) return;
        final WebView webView = createSilentInstagramWebView();
        if (webView == null) {
            deliverWatchHistory("{\"status\":\"error\",\"message\":\"Watch history scanner unavailable.\"}");
            return;
        }
        watchWebView = webView;
        watchScanFinished = false;
        webView.addJavascriptInterface(new WatchBridge(), "RWWatch");
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                if (m != null && m.message() != null && m.message().contains("[WatchDOM]")) {
                    Log.i(TAG, "WatchJS: " + m.message());
                }
                return super.onConsoleMessage(m);
            }
        });

        final Handler handler = new Handler(Looper.getMainLooper());
        watchHandler = handler;
        final AtomicBoolean settled = new AtomicBoolean(false);
        final AtomicBoolean loopStarted = new AtomicBoolean(false);
        final int maxScrolls = 40;

        final Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (settled.get() || watchWebView != webView) return;
                webView.evaluateJavascript(
                        "(function(){ if(!window.__rwWatch) return -1; return window.__rwWatch.collect(); })()",
                        value -> {
                            if (settled.get() || watchWebView != webView) return;
                            int count = -1;
                            try {
                                count = Integer.parseInt(String.valueOf(value).replace("\"", ""));
                            } catch (Exception ignored) {
                                count = -1;
                            }
                            if (count < 0) return;
                            webView.evaluateJavascript(
                                    "(function(){ var w = window.__rwWatch; if(!w) return; if (w.loginRequired) { window.RWWatch.finish(JSON.stringify({status:'login_required'})); return; } if (w.bloksDone) { window.RWWatch.finish(JSON.stringify({status: w.items.length > 0 ? 'ok' : 'empty', items: w.items, bloksStatus: w.bloksStatus || ''})); } })()",
                                    null
                            );
                        }
                );
                handler.postDelayed(this, 1000);
            }
        };

        final Runnable timeout = () -> {
            if (settled.get() || watchWebView != webView) return;
            settled.set(true);
            handler.removeCallbacksAndMessages(null);
            webView.evaluateJavascript(
                    "(function(){ var w = window.__rwWatch; if(!w) { window.RWWatch.finish(JSON.stringify({status:'error', message:'Watch history page did not finish loading.'})); return; } w.collect(); window.RWWatch.finish(JSON.stringify({status: w.items.length > 0 ? 'ok' : 'empty', items: w.items, bloksStatus: w.bloksStatus || '', message:'Watch history check timed out.'})); })()",
                    null
            );
        };

        webView.setWebViewClient(createSilentInstagramClient(new SilentPageCallbacks() {
            @Override
            public void onPageStarted(WebView view, String url) {
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Log.i(TAG, "watch history finished url=" + url);
                if (settled.get() || watchWebView != webView) return;
                view.evaluateJavascript(WATCH_COLLECTOR_JS + "\n" + WATCH_BLOKS_JS, null);
                if (loopStarted.compareAndSet(false, true)) {
                    handler.postDelayed(poll, 1200);
                }
            }

            @Override
            public void onMainFrameError() {
                if (!settled.get() && watchWebView == webView) {
                    settled.set(true);
                    watchScanFinished = true;
                    destroyWatchWebView();
                    deliverWatchHistory("{\"status\":\"error\",\"message\":\"Could not open Instagram watch history. Check your connection.\"}");
                }
            }
        }));

        handler.postDelayed(timeout, 45000L);
        webView.loadUrl("https://www.instagram.com/your_activity/interactions/likes/");
    }

    private class WatchBridge {
        @JavascriptInterface
        public void finish(String payload) {
            runOnUiThread(() -> {
                if (!watchScanFinished) {
                    watchScanFinished = true;
                    destroyWatchWebView();
                    deliverWatchHistory(payload == null ? "{\"status\":\"error\"}" : payload);
                }
            });
        }
    }

    private void deliverWatchHistory(String payload) {
        if (mainWebView == null) return;
        try {
            String quoted = JSONObject.quote(payload);
            mainWebView.post(() -> mainWebView.evaluateJavascript(
                    "window.__onAndroidWatchHistoryResult && window.__onAndroidWatchHistoryResult(" + quoted + ")",
                    null
            ));
        } catch (Exception e) {
            Log.w(TAG, "watch history delivery failed: " + e);
        }
    }

    private static final String WATCH_COLLECTOR_JS = """
            (function(){
              if (window.__rwWatch) return;
              window.__rwWatch = { items: [], seen: {}, scrolls: 0, empty: 0, loginRequired: false, bloksOnly: true, bloksDone: false, bloksStatus: '' };
              function clean(s){
                s = String(s || '');
                var out = '';
                var prevSpace = false;
                for (var i = 0; i < s.length; i++) {
                  var c = s.charCodeAt(i);
                  var isSpace = c === 10 || c === 13 || c === 9 || c === 32;
                  if (isSpace) { if (!prevSpace) { out += ' '; prevSpace = true; } }
                  else { out += s.charAt(i); prevSpace = false; }
                }
                return out.trim();
              }
              function codeOf(href){
                if (!href) return '';
                var parts = String(href).split('?')[0].split('#')[0].split('/').filter(Boolean);
                for (var i = 0; i < parts.length - 1; i++) {
                  var p = parts[i].toLowerCase();
                  if ((p === 'reel' || p === 'reels' || p === 'p' || p === 'tv') && parts[i + 1]) return parts[i + 1];
                }
                return '';
              }
              function authorOf(href){
                if (!href) return '';
                var parts = String(href).split('?')[0].split('#')[0].split('/').filter(Boolean);
                for (var i = 1; i < parts.length - 1; i++) {
                  var p = parts[i].toLowerCase();
                  if (p === 'reel' || p === 'reels' || p === 'p' || p === 'tv') {
                    var a = parts[i - 1];
                    if (a && a.indexOf('instagram.com') < 0) return a;
                  }
                }
                return '';
              }
              function toMs(v){
                var n = Number(v || 0);
                if (!isFinite(n) || n <= 0) return 0;
                if (n > 100000000000000) n = Math.floor(n / 1000);
                if (n > 100000000000) return Math.floor(n);
                if (n > 1000000000) return Math.floor(n * 1000);
                return 0;
              }
              window.__rwWatch.addItem = function(it){
                if (!it) return;
                var code = String(it.code || '').trim();
                var link = String(it.link || '').trim();
                if (!code && link) {
                  var parts = link.split('?')[0].split('#')[0].split('/');
                  for (var i = 0; i < parts.length - 1; i++) {
                    var p = parts[i].toLowerCase();
                    if ((p === 'reel' || p === 'reels' || p === 'p' || p === 'tv') && parts[i + 1]) { code = parts[i + 1]; break; }
                  }
                }
                if (!code) return;
                if (window.__rwWatch.seen[code]) return;
                window.__rwWatch.seen[code] = 1;
                if (!link) link = 'https://www.instagram.com/reel/' + code + '/';
                var author = String(it.author || '').replace(/^@/, '');
                if (!author) {
                  var lp = link.split('?')[0].split('/').filter(Boolean);
                  for (var j = 1; j < lp.length - 1; j++) {
                    var q = lp[j].toLowerCase();
                    if (q === 'reel' || q === 'reels' || q === 'p' || q === 'tv') {
                      if (lp[j - 1] && lp[j - 1].indexOf('instagram.com') < 0) author = lp[j - 1];
                      break;
                    }
                  }
                }
                window.__rwWatch.items.push({
                  code: code,
                  author: author,
                  link: link,
                  caption: clean(it.caption || it.title || '').substring(0, 200),
                  timestampMs: toMs(it.timestampMs || 0)
                });
              };
              window.__rwWatch.collect = function(){
                if (document.querySelector('input[type="password"]') || window.location.pathname.indexOf('/accounts/login') === 0) window.__rwWatch.loginRequired = true;
                if (window.__rwWatch.bloksOnly) {
                  console.warn('[WatchDOM] path=' + window.location.pathname + ' items=' + window.__rwWatch.items.length + ' bloksDone=' + window.__rwWatch.bloksDone + ' bstatus=' + window.__rwWatch.bloksStatus);
                  return window.__rwWatch.items.length;
                }
                var links = document.querySelectorAll('a[href*="/reel/"], a[href*="/reels/"], a[href*="/p/"]');
                var before = window.__rwWatch.items.length;
                for (var i = 0; i < links.length; i++) {
                  var a = links[i];
                  var href = a.href || a.getAttribute('href') || '';
                  var code = codeOf(href);
                  if (!code || window.__rwWatch.seen[code]) continue;
                  var container = a;
                  for (var up = 0; up < 4 && container.parentElement; up++) {
                    container = container.parentElement;
                    if (container.querySelector('img') && clean(container.innerText).length > 1) break;
                  }
                  var text = clean(container.innerText || a.innerText || '');
                  var img = container.querySelector('img[alt]');
                  var alt = img ? clean(img.getAttribute('alt') || '') : '';
                  var title = text.length > 0 && text.length <= 220 ? text : alt;
                  window.__rwWatch.seen[code] = 1;
                  window.__rwWatch.items.push({
                    code: code,
                    author: authorOf(href),
                    url: href,
                    caption: title.substring(0, 200)
                  });
                }
                if (window.__rwWatch.items.length === before) window.__rwWatch.empty += 1;
                else window.__rwWatch.empty = 0;
                var scroller = null;
                var divs = document.querySelectorAll('div');
                for (var d = 0; d < divs.length; d++) {
                  var st = window.getComputedStyle(divs[d]);
                  if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && divs[d].scrollHeight > divs[d].clientHeight + 30) {
                    scroller = divs[d];
                    break;
                  }
                }
                if (scroller) scroller.scrollBy(0, Math.round(scroller.clientHeight * 0.9));
                else window.scrollBy(0, Math.round(window.innerHeight * 0.9));
                window.__rwWatch.scrolls += 1;
                console.warn('[WatchDOM] path=' + window.location.pathname + ' items=' + window.__rwWatch.items.length + ' scrolls=' + window.__rwWatch.scrolls);
                return window.__rwWatch.items.length;
              };
            })();
            """;

    /**
     * Calls Instagram's Bloks Seen Content screen (the native Watch history
     * screen) from the signed-in web page. The web has no watch history route,
     * so this reuses the valid Your activity likes page for tokens and cookies.
     */
    private static final String WATCH_BLOKS_JS = """
            (function(){
              if (window.__rwWatchBloksStarted) return;
              window.__rwWatchBloksStarted = true;
              var W = window.__rwWatch;
              if (!W) return;
              var seq = 12;
              function ck(n){
                var parts = String(document.cookie || '').split(';');
                for (var i = 0; i < parts.length; i++) {
                  var p = parts[i].trim();
                  if (p.indexOf(n + '=') === 0) return decodeURIComponent(p.substring(n.length + 1));
                }
                return '';
              }
              function find(re, text){
                var m = String(text || '').match(re);
                return m && m[1] ? m[1] : '';
              }
              var src = '';
              var scripts = document.querySelectorAll('script');
              for (var i = 0; i < scripts.length; i++) src += scripts[i].textContent || '';
              var sd = window.SiteData || {};
              var fbDtsg = sd.fb_dtsg || find(/"DTSGInitialData"[^}]{0,400}"token":"([^"]+)"/, src) || find(/"token":"([^"]{10,})","async_get_token"/, src);
              var lsd = sd.lsd || find(/"LSD"[^}]{0,400}"token":"([^"]+)"/, src) || find(/"lsd":"([^"]+)"/, src) || find(/name="lsd" value="([^"]+)"/, src);
              var rev = String(sd.client_revision || find(/"client_revision":([0-9]+)/, src) || find(/"server_revision":([0-9]+)/, src) || find(/"__rev":([0-9]+)/, src) || '');
              var spinT = String(sd.spin_t || find(/"__spin_t":([0-9]+)/, src) || '');
              var hs = sd.hs || find(/"haste_session":"([^"]+)"/, src) || find(/"__hs":"([^"]+)"/, src) || '';
              var hsi = String(sd.hsi || find(/"hsi":"([0-9]+)"/, src) || find(/"__hsi":"([0-9]+)"/, src) || '');
              var dyn = sd.dyn || find(/"__dyn":"([^"]+)"/, src) || '';
              var csr = sd.csr || find(/"__csr":"([^"]+)"/, src) || '';
              var sToken = sd.s || find(/"__s":"([^"]{5,})"/, src) || '';
              var actorId = String(sd.actor_id || find(/"actorID":"([0-9]+)"/, src) || ck('ds_user_id') || '');
              var csrftoken = ck('csrftoken');
              var bkv = sd.bkv || find(/"__bkv":"([a-f0-9]+)"/, src) || find(/__bkv=([a-f0-9]+)/, src);
              if (!bkv && window.performance && window.performance.getEntriesByType) {
                var entries = window.performance.getEntriesByType('resource');
                for (var e = 0; e < entries.length; e++) {
                  var bm = String(entries[e].name || '').match(/__bkv=([a-f0-9]+)/);
                  if (bm && bm[1]) { bkv = bm[1]; break; }
                }
              }
              function jazoestOf(s){
                var sum = 0;
                for (var j = 0; j < s.length; j++) sum += s.charCodeAt(j);
                return '2' + sum;
              }
              var jazoest = fbDtsg ? jazoestOf(fbDtsg) : '';
              function idToCode(idStr){
                try {
                  var n = BigInt(String(idStr));
                  var B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
                  var out = '';
                  while (n > 0n) { var r = Number(n % 64n); n = n / 64n; out = B.charAt(r) + out; }
                  return out;
                } catch (e) { return ''; }
              }
              function codesFromText(txt){
                var s = String(txt || '');
                var markers = ['instagram.com/reel/', 'instagram.com/reels/', 'instagram.com/p/', 'instagram.com/tv/'];
                for (var m = 0; m < markers.length; m++) {
                  var marker = markers[m], from = 0;
                  while (true) {
                    var idx = s.indexOf(marker, from);
                    if (idx < 0) break;
                    var rest = s.substring(idx + marker.length);
                    var code = '';
                    for (var c = 0; c < rest.length && c < 24; c++) {
                      var ch = rest.charAt(c);
                      if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_' || ch === '-') code += ch;
                      else break;
                    }
                    if (code.length >= 5) W.addItem({ code: code });
                    from = idx + marker.length;
                  }
                }
              }
              function walk(node, depth){
                if (!node || depth > 10) return;
                if (Array.isArray(node)) {
                  for (var a = 0; a < node.length; a++) walk(node[a], depth + 1);
                  return;
                }
                if (typeof node === 'string') {
                  var s = node;
                  if (s.length > 2 && s.indexOf('code') >= 0 && (s.charAt(0) === '{' || s.charAt(0) === '[')) {
                    try { walk(JSON.parse(s), depth + 1); } catch (e) {}
                  }
                  if (s.indexOf('instagram.com/reel') >= 0 || s.indexOf('instagram.com/p/') >= 0 || s.indexOf('instagram.com/tv/') >= 0) codesFromText(s);
                  return;
                }
                if (typeof node !== 'object') return;
                var code = '';
                if (typeof node.code === 'string') code = node.code;
                else if (typeof node.shortcode === 'string') code = node.shortcode;
                else if (typeof node.media_code === 'string') code = node.media_code;
                var link = '';
                if (typeof node.link === 'string') link = node.link;
                else if (typeof node.url === 'string') link = node.url;
                var mediaId = node.media_id || node.pk || node.id || '';
                if (!code && mediaId && (node.media_type || node.video_versions || node.image_versions || node.product_type || node.play_count || node.view_count)) {
                  code = idToCode(mediaId);
                }
                if (code) {
                  var author = '';
                  var u = node.user || node.owner || node.author || node.user_info || null;
                  if (u && typeof u === 'object') author = u.username || u.handle || '';
                  if (!author && typeof node.username === 'string') author = node.username;
                  if (!author && typeof node.owner_username === 'string') author = node.owner_username;
                  var cap = '';
                  if (typeof node.caption === 'string') cap = node.caption;
                  else if (node.caption && typeof node.caption.text === 'string') cap = node.caption.text;
                  else if (typeof node.title === 'string') cap = node.title;
                  var ts = node.taken_at || node.timestamp || node.taken_at_timestamp || node.updated_at || 0;
                  W.addItem({ code: code, author: author, caption: cap, link: link, timestampMs: ts });
                }
                for (var k in node) {
                  if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], depth + 1);
                }
              }
              function addFromText(txt){
                var s = String(txt || '');
                if (s.indexOf('for (;;);') === 0) s = s.substring(9);
                var parsed = false;
                try { walk(JSON.parse(s), 0); parsed = true; } catch (e) {}
                if (!parsed) {
                  var patterns = [/"code":"([A-Za-z0-9_-]{5,24})"/g, /"shortcode":"([A-Za-z0-9_-]{5,24})"/g, /"media_code":"([A-Za-z0-9_-]{5,24})"/g];
                  for (var p = 0; p < patterns.length; p++) {
                    var m;
                    while ((m = patterns[p].exec(s)) !== null) {
                      if (m[1]) W.addItem({ code: m[1] });
                    }
                  }
                }
                codesFromText(s);
              }
              var APP = 'com.bloks.www.instagram.your_activity.BloksYourActivitySeenContentScreenQuery';
              function post(type, params){
                var body = new URLSearchParams();
                body.set('__d', 'www'); body.set('__user', '0'); body.set('__a', '1');
                body.set('__req', String(seq++)); body.set('__hs', hs); body.set('dpr', '1');
                body.set('__ccg', 'GOOD'); body.set('__rev', rev); body.set('__s', sToken);
                body.set('__hsi', hsi); body.set('__dyn', dyn); body.set('__csr', csr);
                body.set('__comet_req', '7'); body.set('fb_dtsg', fbDtsg); body.set('jazoest', jazoest);
                body.set('lsd', lsd); body.set('__spin_r', rev); body.set('__spin_b', 'trunk');
                body.set('__spin_t', spinT); body.set('__crn', 'comet.igweb.PolarisYourActivityInteractionsRoute');
                body.set('params', JSON.stringify(params));
                var url = '/async/wbloks/fetch/?appid=' + encodeURIComponent(APP) + '&type=' + encodeURIComponent(type) + '&__bkv=' + encodeURIComponent(bkv || '');
                return fetch(url, {
                  method: 'POST', credentials: 'include',
                  headers: {
                    'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
                    'x-csrftoken': csrftoken,
                    'origin': 'https://www.instagram.com',
                    'referer': 'https://www.instagram.com/your_activity/interactions/likes/'
                  },
                  body: body.toString()
                }).then(function(res){
                  return res.text().then(function(t){ return { status: res.status, ok: res.ok, text: t }; });
                });
              }
              var attempts = [
                ['action', {}],
                ['screen', {}],
                ['action', { entrypoint: 'your_activity' }],
                ['action', { entry_point: 'your_activity' }],
                ['screen', { entrypoint: 'your_activity' }]
              ];
              (async function(){
                if (!fbDtsg || !lsd) {
                  W.bloksStatus = 'no_tokens';
                  W.bloksDone = true;
                  console.warn('[WatchDOM] bloks no tokens dtsg=' + Boolean(fbDtsg) + ' lsd=' + Boolean(lsd));
                  return;
                }
                for (var a = 0; a < attempts.length; a++) {
                  var type = attempts[a][0], params = attempts[a][1];
                  try {
                    var r = await post(type, params);
                    var txt = r.text || '';
                    var err = txt.indexOf('errorSummary') >= 0 || txt.indexOf('login_required') >= 0;
                    addFromText(txt);
                    W.bloksStatus = 'http_' + r.status + '_chars_' + txt.length + '_err_' + (err ? '1' : '0');
                    console.warn('[WatchDOM] bloks ' + type + ' status=' + r.status + ' len=' + txt.length + ' items=' + W.items.length + ' err=' + (err ? '1' : '0') + ' bkv=' + Boolean(bkv));
                    if (W.items.length > 0) break;
                  } catch (e) {
                    W.bloksStatus = 'error_' + (e && e.message ? e.message : 'x');
                    console.warn('[WatchDOM] bloks ' + type + ' failed ' + W.bloksStatus);
                  }
                }
                W.bloksDone = true;
              })();
            })();
            """;

    private void deliverAsyncResult(String reqId, String payload) {
        if (mainWebView == null || reqId == null) return;
        try {
            asyncResults.put(reqId, payload == null ? "" : payload);
            String js = "window.__onAndroidAsyncReady && window.__onAndroidAsyncReady("
                    + JSONObject.quote(reqId) + ");";
            mainWebView.post(() -> mainWebView.evaluateJavascript(js, null));
        } catch (Exception ignored) {
        }
    }

    private class FeedBridge {
        @JavascriptInterface
        public void finish(String payload) {
            runOnUiThread(() -> {
                if (!feedScanFinished) {
                    feedScanFinished = true;
                    destroyFeedWebView();
                    deliverFeedScan(payload == null ? "{\"status\":\"error\"}" : payload);
                }
            });
        }
    }

    private void deliverFeedScan(String payload) {
        if (mainWebView == null) return;
        try {
            String quoted = JSONObject.quote(payload);
            mainWebView.post(() -> mainWebView.evaluateJavascript(
                    "window.__onAndroidFeedScanResult && window.__onAndroidFeedScanResult(" + quoted + ")",
                    null
            ));
        } catch (Exception e) {
            Log.w(TAG, "feed scan delivery failed: " + e);
        }
    }

    /**
     * Installed into the feed page. It collects every post the scroll reaches,
     * scrolls one screen per poll, and reports through the RWFeed bridge.
     */
    private static final String FEED_COLLECTOR_JS = """
            (function(){
              if (window.__rwFeed) return;
              window.__rwFeed = {items: [], seen: {}, scrolls: 0, loginRequired: false, startedAt: Date.now()};
              function clean(s){
                s = String(s || '');
                var out = '';
                var prevSpace = false;
                for (var i = 0; i < s.length; i++) {
                  var c = s.charCodeAt(i);
                  var isSpace = c === 10 || c === 13 || c === 9 || c === 32;
                  if (isSpace) {
                    if (!prevSpace) { out += ' '; prevSpace = true; }
                  } else {
                    out += s.charAt(i);
                    prevSpace = false;
                  }
                }
                return out.trim();
              }
              var UI_TEXT = ['LikeCommentShare', 'Add a comment', 'likes', 'Log in', 'Sign up'];
              window.__rwFeed.codeFromHref = function(href){
                if (!href) return '';
                var parts = String(href).split('?')[0].split('/');
                for (var i = 0; i < parts.length - 1; i++) {
                  if ((parts[i] === 'reel' || parts[i] === 'p' || parts[i] === 'tv') && parts[i + 1]) return parts[i + 1];
                }
                return '';
              };
              window.__rwFeed.collect = function(){
                if (!document.querySelector('article') && document.querySelector('input[type="password"]')) {
                  window.__rwFeed.loginRequired = true;
                }
                var articles = document.querySelectorAll('article');
                var videos = document.querySelectorAll('video');
                console.warn('[FeedDOM] path=' + window.location.pathname + ' articles=' + articles.length + ' videos=' + videos.length + ' links=' + document.querySelectorAll('a[href]').length + ' items=' + window.__rwFeed.items.length + ' pwd=' + Boolean(document.querySelector('input[type="password"]')));
                if (articles.length === 0) {
                  var videoContainers = [];
                  for (var v = 0; v < videos.length; v++) {
                    var el = videos[v];
                    for (var up = 0; up < 7 && el && el.parentElement; up++) {
                      el = el.parentElement;
                      if (el.querySelector && el.querySelector('a[href]')) break;
                    }
                    if (el) videoContainers.push(el);
                  }
                  articles = videoContainers;
                }
                for (var i = 0; i < articles.length; i++) {
                  var a = articles[i];
                  var text = clean(a.innerText || '');
                  if (!text) continue;
                  var author = '';
                  var code = '';
                  var anchors = a.querySelectorAll('a[href]');
                  for (var j = 0; j < anchors.length; j++) {
                    var href = anchors[j].getAttribute('href') || '';
                    var c = window.__rwFeed.codeFromHref(href);
                    if (c) { code = c; }
                    var pieces = href.split('?')[0].split('/').filter(Boolean);
                    if (pieces.length === 1 && /^[A-Za-z0-9._]{2,30}$/.test(pieces[0]) && pieces[0] !== 'reels' && pieces[0] !== 'explore') {
                      author = pieces[0];
                    }
                    for (var k = 0; k < pieces.length - 1; k++) {
                      if (pieces[k] === 'reel' || pieces[k] === 'reels' || pieces[k] === 'p' || pieces[k] === 'tv') {
                        if (k > 0 && pieces[k - 1] && pieces[k - 1] !== 'instagram.com') author = pieces[k - 1];
                        break;
                      }
                    }
                    if (author && code) break;
                  }
                  if (!author) {
                    var img = a.querySelector('img[alt]');
                    var alt = img ? String(img.getAttribute('alt') || '') : '';
                    var am = alt.match(/Photo by ([A-Za-z0-9._]+) on/);
                    if (am) author = am[1];
                  }
                  if (!author) continue;
                  var key = code || (author + '|' + text.substring(0, 48));
                  if (window.__rwFeed.seen[key]) continue;
                  window.__rwFeed.seen[key] = 1;

                  // Captions live in the post's h1 (or the longest free-standing
                  // dir=auto span). Using article.innerText would also pick up
                  // "Like / Comment / Share" UI labels and pollute theme detection.
                  var caption = '';
                  var h1 = a.querySelector('h1');
                  if (h1) caption = clean(h1.innerText);
                  if (!caption) {
                    var spans = a.querySelectorAll('span[dir="auto"]');
                    for (var s = 0; s < spans.length; s++) {
                      var candidate = clean(spans[s].innerText);
                      if (candidate.length > caption.length) caption = candidate;
                    }
                  }
                  if (caption.length < 4) caption = '';
                  for (var u = 0; u < UI_TEXT.length; u++) {
                    if (caption.indexOf(UI_TEXT[u]) === 0) { caption = ''; break; }
                  }

                  // The like count is its own link to /liked_by/ in the web UI,
                  // so it can be read without guessing from labels.
                  var likeLink = a.querySelector('a[href*="liked_by"]');
                  var likesText = likeLink ? clean(likeLink.innerText) : '';
                  likesText = likesText.replace(' likes', '').replace(' like', '').trim();

                  window.__rwFeed.items.push({
                    author: author,
                    code: code,
                    caption: caption.substring(0, 240),
                    likesText: likesText,
                    hasVideo: !!a.querySelector('video'),
                    sponsored: text.indexOf('Sponsored') >= 0 || text.indexOf('Paid partnership') >= 0
                  });
                }
                var scroller = null;
                var allVideos = document.querySelectorAll('video');
                if (allVideos.length > 0) {
                  var cur = allVideos[0].parentElement;
                  while (cur && cur !== document.body) {
                    var st = window.getComputedStyle(cur);
                    if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) {
                      scroller = cur;
                      break;
                    }
                    cur = cur.parentElement;
                  }
                }
                if (scroller) {
                  scroller.scrollBy({ top: Math.round(scroller.clientHeight * 0.95), behavior: 'auto' });
                } else {
                  window.scrollBy(0, Math.round(window.innerHeight * 0.9));
                }
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
                window.dispatchEvent(new WheelEvent('wheel', { deltaY: 900 }));
                window.__rwFeed.scrolls += 1;
                return window.__rwFeed.items.length;
              };
            })();
            """;

    private synchronized void appendDiag(String line) {
        if (line == null || line.isEmpty()) return;
        try {
            File f = new File(getFilesDir(), "rw_diag.txt");
            if (f.exists() && f.length() > 48 * 1024) {
                f.delete();
            }
            try (FileOutputStream out = new FileOutputStream(f, true)) {
                String ts = String.valueOf(System.currentTimeMillis() % 1000000);
                out.write((ts + " " + line + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
        }
    }

    private static String readStreamUtf8(InputStream in) {
        if (in == null) return "";
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = stream.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }
}
