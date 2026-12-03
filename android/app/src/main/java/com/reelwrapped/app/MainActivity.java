package com.reelwrapped.app;

import android.app.Activity;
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
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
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
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_ORIGIN = "https://" + APP_HOST;
    private static final String IG_WEB_APP_ID = "936619743392459";
    private static final String IG_ANDROID_UA =
            "Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; panther; gs201; en_US; 571888687)";
    private static final int FILE_CHOOSER_REQ = 1001;

    private WebView mainWebView;
    private ValueCallback<Uri[]> filePathCallback;
    private Dialog loginDialog;
    private String cachedMobileWebUa =
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        mainWebView = new WebView(this);
        setContentView(mainWebView);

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
                        return handleMediaProxy(uri.getQueryParameter("url"));
                    }
                    return serveBundledAsset(path);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
            }
        });

        mainWebView.setWebChromeClient(new WebChromeClient() {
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
        if (mainWebView != null && mainWebView.canGoBack()) {
            mainWebView.goBack();
        } else {
            super.onBackPressed();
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

    private WebResourceResponse handleMediaProxy(String targetUrl) {
        if (targetUrl == null || !targetUrl.startsWith("https://")) {
            return new WebResourceResponse("text/plain", "UTF-8", 400, "Bad Request", null,
                    new ByteArrayInputStream(new byte[0]));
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
                conn.setReadTimeout(15000);
                conn.setRequestProperty("Referer", "https://www.instagram.com/");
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
                InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                return new WebResourceResponse(contentType, null, code, "OK", null, in);
            }
        } catch (Exception ignored) {
        }
        return new WebResourceResponse("text/plain", "UTF-8", 502, "Bad Gateway", null,
                new ByteArrayInputStream(new byte[0]));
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

    private static boolean isAuthenticatedInstagramUrl(String urlStr) {
        try {
            Uri uri = Uri.parse(urlStr);
            String host = uri.getHost();
            if (host == null) return false;
            String lowerHost = host.toLowerCase(Locale.US);
            if (!lowerHost.equals("www.instagram.com") && !lowerHost.equals("instagram.com")) {
                return false;
            }
            String p = uri.getPath();
            if (p == null) p = "/";
            String lowerPath = p.toLowerCase(Locale.US);
            if (lowerPath.contains("/two_factor")
                    || lowerPath.startsWith("/accounts/login")
                    || lowerPath.startsWith("/accounts/emailsignup")
                    || lowerPath.startsWith("/accounts/password")
                    || lowerPath.startsWith("/challenge")
                    || lowerPath.startsWith("/checkpoint")
                    || lowerPath.startsWith("/accounts/suspended")
                    || lowerPath.startsWith("/consent")
                    || lowerPath.startsWith("/privacy/checks")) {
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

    private class AndroidBridge {
        @JavascriptInterface
        public void startOfficialInstagramLogin() {
            runOnUiThread(() -> openInstagramLoginDialog());
        }

        @JavascriptInterface
        public String fetchInstagramApi(String apiPathAndQuery, String cookieHeader) {
            String csrf = extractCookieValue(cookieHeader, "csrftoken");
            String[] hosts = new String[]{"https://www.instagram.com/api/v1/", "https://i.instagram.com/api/v1/"};
            int lastStatus = 500;
            String lastBody = "";

            for (int i = 0; i < hosts.length; i++) {
                boolean isMobile = (i == 1);
                HttpURLConnection conn = null;
                try {
                    URL url = new URL(hosts[i] + apiPathAndQuery);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(12000);
                    conn.setReadTimeout(15000);
                    conn.setRequestProperty("Accept", "*/*");
                    conn.setRequestProperty("X-IG-App-ID", IG_WEB_APP_ID);
                    conn.setRequestProperty("Cookie", cookieHeader);
                    if (!csrf.isEmpty()) {
                        conn.setRequestProperty("X-CSRFToken", csrf);
                    }
                    if (isMobile) {
                        conn.setRequestProperty("User-Agent", IG_ANDROID_UA);
                    } else {
                        conn.setRequestProperty("User-Agent", cachedMobileWebUa);
                        conn.setRequestProperty("X-Requested-With", "XMLHttpRequest");
                        conn.setRequestProperty("Referer", "https://www.instagram.com/direct/inbox/");
                    }

                    int status = conn.getResponseCode();
                    InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    String body = readStreamUtf8(in);
                    lastStatus = status;
                    lastBody = body;

                    boolean isJson = body.trim().startsWith("{");
                    boolean uaMismatch = body.toLowerCase(Locale.US).contains("useragent mismatch");
                    if (status != 404 && isJson && !uaMismatch) {
                        break;
                    }
                } catch (Exception e) {
                    lastBody = e.getMessage() != null ? e.getMessage() : "";
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }

            try {
                JSONObject res = new JSONObject();
                res.put("status", lastStatus);
                res.put("body", lastBody);
                return res.toString();
            } catch (Exception e) {
                return "{\"status\":500,\"body\":\"\"}";
            }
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
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/ReelWrapped");
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) return false;
                        out.write(bytes);
                    }
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "ReelWrapped");
                    if (!dir.exists()) dir.mkdirs();
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream out = new FileOutputStream(outFile)) {
                        out.write(bytes);
                    }
                }
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Saved PNG to Pictures/ReelWrapped", Toast.LENGTH_SHORT).show());
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    private void openInstagramLoginDialog() {
        if (loginDialog != null && loginDialog.isShowing()) {
            loginDialog.dismiss();
        }

        final AtomicBoolean loginFinished = new AtomicBoolean(false);
        final AtomicBoolean verifyingNow = new AtomicBoolean(false);

        Dialog dialog = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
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

        TextView title = new TextView(this);
        title.setText("Official Instagram Sign-In");
        title.setTextSize(15);
        title.setTextColor(Color.parseColor("#0F172A"));
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        header.addView(title, titleParams);

        Button cancelBtn = new Button(this);
        cancelBtn.setText("Cancel");
        cancelBtn.setAllCaps(false);
        cancelBtn.setOnClickListener(v -> {
            if (loginFinished.compareAndSet(false, true)) {
                dialog.dismiss();
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("status", "cancelled");
                    obj.put("message", "Instagram login was cancelled.");
                    emitLoginResultToJs(obj);
                } catch (Exception ignored) {
                }
            }
        });
        header.addView(cancelBtn);

        WebView loginWebView = new WebView(this);
        WebSettings ws = loginWebView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setUserAgentString(cachedMobileWebUa);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(loginWebView, true);
        cm.removeAllCookies(null);
        cm.flush();

        final Handler pollHandler = new Handler(Looper.getMainLooper());

        final Runnable completeWithCookies = () -> {
            if (!loginFinished.compareAndSet(false, true)) return;
            pollHandler.removeCallbacksAndMessages(null);
            cm.flush();
            String finalCookies = CookieManager.getInstance().getCookie("https://www.instagram.com");
            if (dialog.isShowing()) dialog.dismiss();
            try {
                JSONObject out = new JSONObject();
                out.put("status", "ok");
                out.put("sessionCookie", finalCookies != null ? finalCookies : "");
                emitLoginResultToJs(out);
            } catch (Exception ignored) {
            }
        };

        final Runnable checkAuth = () -> {
            if (loginFinished.get() || verifyingNow.get()) return;
            String currentUrl = loginWebView.getUrl();
            if (currentUrl == null || !isAuthenticatedInstagramUrl(currentUrl)) return;

            String cookies = CookieManager.getInstance().getCookie("https://www.instagram.com");
            if (cookies == null || !cookies.contains("sessionid=")) return;

            if (!verifyingNow.compareAndSet(false, true)) return;
            String csrf = extractCookieValue(cookies, "csrftoken");
            String startFetchJs = "(function(){window.__rwProbe='PENDING';fetch('/api/v1/direct_v2/inbox/?limit=1',{credentials:'include',headers:{'X-IG-App-ID':'936619743392459','X-Requested-With':'XMLHttpRequest','X-CSRFToken':" + JSONObject.quote(csrf) + "}}).then(function(r){return r.text().then(function(t){window.__rwProbe=(r.status===200&&t.indexOf('inbox')!==-1)?'OK':'FAIL';});}).catch(function(){window.__rwProbe='FAIL';});})()";

            loginWebView.evaluateJavascript(startFetchJs, ignored -> {
                pollHandler.postDelayed(() -> {
                    if (loginFinished.get()) return;
                    loginWebView.evaluateJavascript("window.__rwProbe", val -> {
                        if ("\"OK\"".equals(val)) {
                            completeWithCookies.run();
                            return;
                        }
                        new Thread(() -> {
                            try {
                                String apiJsonStr = new AndroidBridge().fetchInstagramApi("direct_v2/inbox/?limit=1", cookies);
                                JSONObject apiRes = new JSONObject(apiJsonStr);
                                int status = apiRes.optInt("status", 0);
                                String body = apiRes.optString("body", "");
                                if (status == 200 && body.contains("\"inbox\"")) {
                                    runOnUiThread(completeWithCookies);
                                    return;
                                }
                            } catch (Exception ignoredEx) {
                            }
                            verifyingNow.set(false);
                        }).start();
                    });
                }, 800);
            });
        };

        final Runnable pollTask = new Runnable() {
            @Override
            public void run() {
                if (loginFinished.get() || !dialog.isShowing()) return;
                checkAuth.run();
                pollHandler.postDelayed(this, 800);
            }
        };

        loginWebView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                checkAuth.run();
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                checkAuth.run();
            }
        });

        dialog.setOnDismissListener(d -> pollHandler.removeCallbacksAndMessages(null));

        dialog.setOnCancelListener(d -> {
            pollHandler.removeCallbacksAndMessages(null);
            if (loginFinished.compareAndSet(false, true)) {
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("status", "cancelled");
                    obj.put("message", "Instagram login was cancelled.");
                    emitLoginResultToJs(obj);
                } catch (Exception ignored) {
                }
            }
        });

        root.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(loginWebView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dialog.setContentView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        loginWebView.loadUrl("https://www.instagram.com/accounts/login/");
        dialog.show();
        pollHandler.postDelayed(pollTask, 1000);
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
