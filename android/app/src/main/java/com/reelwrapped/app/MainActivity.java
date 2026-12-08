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
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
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
    private static final String IG_ASBD_ID = "129477";
    private static final String IG_ANDROID_UA =
            "Instagram 317.0.0.34.109 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; panther; gs201; en_US; 571888687)";
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final String TAG = "ReelWrappedLogin";
    private static final long LOGIN_TIMEOUT_MS = 5 * 60 * 1000L;
    private static final long POLL_INTERVAL_MS = 400L;

    private WebView mainWebView;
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
        conn.setRequestProperty("Referer", "https://www.instagram.com/direct/inbox/");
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
            Log.d(TAG, "API status=" + status + " body=" + (body == null ? "" : body.substring(0, Math.min(body.length(), 160))));
        }

        boolean isJson() {
            return body != null && body.trim().startsWith("{");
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
            applyWebHeaders(conn, cookies, extractCookieValue(cookies, "csrftoken"));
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
            Log.i(TAG, "graphql " + friendlyName + " status=" + status + " len="
                    + (response == null ? 0 : response.length()) + " head="
                    + (response == null ? "" : response.substring(0, Math.min(response.length(), 120))));
            return response == null ? "" : response;
        } catch (Exception e) {
            Log.w(TAG, "graphql " + friendlyName + " failed: " + e);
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
        public void startFeedScan() {
            Log.i(TAG, "JS requested feed scan");
            runOnUiThread(() -> openFeedScanDialog());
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
                String cookies = CookieManager.getInstance().getCookie("https://www.instagram.com");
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
        public String fetchInstagramApi(String apiPathAndQuery, String cookieHeader) {
            String path = apiPathAndQuery == null ? "" : apiPathAndQuery;
            Log.d(TAG, "bridge fetch: " + path);
            while (path.startsWith("/")) path = path.substring(1);
            String cookies = cookieHeader == null ? "" : cookieHeader;
            String[] hosts = new String[]{"https://www.instagram.com/", "https://i.instagram.com/"};
            ApiResult last = new ApiResult(500, "");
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
            try {
                JSONObject res = new JSONObject();
                res.put("status", last.status);
                res.put("body", last.body != null ? last.body : "");
                return res.toString();
            } catch (Exception e) {
                return "{\"status\":500,\"body\":\"\"}";
            }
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

    private Dialog feedDialog;
    private WebView feedWebView;
    private boolean feedScanFinished;

    private void openFeedScanDialog() {
        if (feedDialog != null && feedDialog.isShowing()) return;

        final Dialog dialog = new Dialog(this, android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        feedDialog = dialog;
        feedScanFinished = false;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(36, 24, 24, 24);
        header.setBackgroundColor(Color.parseColor("#F8FAFC"));

        final TextView title = new TextView(this);
        title.setText("Reading your feed…");
        title.setTextSize(15);
        title.setTextColor(Color.parseColor("#0F172A"));
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button cancelBtn = new Button(this);
        cancelBtn.setText("Cancel");
        cancelBtn.setAllCaps(false);
        header.addView(cancelBtn);

        final WebView webView = new WebView(this);
        feedWebView = webView;
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setUserAgentString(cachedMobileWebUa);
        ws.setMediaPlaybackRequiresUserGesture(true);
        // Only text and structure matter for scoring; skipping images keeps the
        // scroll loop fast and light on mobile data.
        ws.setBlockNetworkImage(true);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new FeedBridge(), "RWFeed");

        final Handler handler = new Handler(Looper.getMainLooper());
        final AtomicBoolean settled = new AtomicBoolean(false);
        final AtomicBoolean loopStarted = new AtomicBoolean(false);
        final int maxScrolls = 16;
        final long startedAt = System.currentTimeMillis();

        final FrameLayout contentFrame = new FrameLayout(this);
        final LinearLayout overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setBackgroundColor(Color.WHITE);
        overlay.setPadding(64, 64, 64, 64);

        final TextView overlayTitle = new TextView(this);
        overlayTitle.setText("Analyzing Your Reels Feed");
        overlayTitle.setTextSize(18);
        overlayTitle.setTextColor(Color.parseColor("#0F172A"));
        overlayTitle.setGravity(Gravity.CENTER);
        overlay.addView(overlayTitle);

        final TextView overlaySub = new TextView(this);
        overlaySub.setText("Reading your recent Reels feed in the background…");
        overlaySub.setTextSize(13);
        overlaySub.setTextColor(Color.parseColor("#64748B"));
        overlaySub.setGravity(Gravity.CENTER);
        overlaySub.setPadding(0, 16, 0, 0);
        overlay.addView(overlaySub);

        final Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (settled.get() || !dialog.isShowing()) return;
                webView.evaluateJavascript(
                        "(function(){ if(!window.__rwFeed) return -1; return window.__rwFeed.collect(); })()",
                        value -> {
                            if (settled.get()) return;
                            int count = -1;
                            try {
                                count = Integer.parseInt(String.valueOf(value).replace("\"", ""));
                            } catch (Exception ignored) {
                                count = -1;
                            }
                            if (count < 0) return;
                            title.setText("Scanning Reels… " + count + " found");
                            overlaySub.setText("Collected " + count + " reels so far…");
                            webView.evaluateJavascript(
                                    "(function(){ if(!window.__rwFeed) return; if (window.__rwFeed.loginRequired) { window.RWFeed.finish(JSON.stringify({status:'login_required'})); return; } if (window.__rwFeed.items.length >= 25 || window.__rwFeed.scrolls >= " + maxScrolls + ") { window.RWFeed.finish(JSON.stringify({status:'ok', items: window.__rwFeed.items, scrolls: window.__rwFeed.scrolls, tookMs: Date.now() - window.__rwFeed.startedAt})); } })()",
                                    null
                            );
                        }
                );
                handler.postDelayed(this, 850);
            }
        };

        final Runnable timeout = () -> {
            if (settled.get()) return;
            // Stop the poll loop first so the dialog can never hang open when the
            // page never reports back (slow network, Instagram A/B markup, etc.).
            settled.set(true);
            handler.removeCallbacksAndMessages(null);
            webView.evaluateJavascript(
                    "(function(){ if(!window.__rwFeed) { window.RWFeed.finish(JSON.stringify({status:'error', message:'The feed never loaded. Check your connection.'})); return; } window.RWFeed.finish(JSON.stringify({status: window.__rwFeed.items.length > 0 ? 'ok' : 'error', items: window.__rwFeed.items, scrolls: window.__rwFeed.scrolls, tookMs: Date.now() - window.__rwFeed.startedAt, message:'Feed scan timed out.'})); })()",
                    null
            );
        };

        cancelBtn.setOnClickListener(v -> {
            settled.set(true);
            handler.removeCallbacksAndMessages(null);
            dialog.dismiss();
        });

        dialog.setOnDismissListener(d -> {
            handler.removeCallbacksAndMessages(null);
            if (feedDialog == dialog) feedDialog = null;
            // Free the feed page: otherwise Instagram keeps running (and holding
            // its session) behind the app after the dialog is gone.
            if (feedWebView != null) {
                contentFrame.removeView(feedWebView);
                feedWebView.destroy();
                feedWebView = null;
            }
            if (!feedScanFinished) {
                deliverFeedScan("{\"status\":\"cancelled\"}");
            }
        });

        webView.setWebViewClient(new WebViewClient() {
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
                // Block external/app links from hijacking the user away during feed scan.
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (settled.get()) return;
                view.evaluateJavascript(FEED_COLLECTOR_JS, null);
                // Redirects can finish several pages; only the first starts the loop.
                if (loopStarted.compareAndSet(false, true)) {
                    handler.postDelayed(poll, 700);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame() && !settled.get()) {
                    settled.set(true);
                    // Without this the dismiss listener reports "cancelled" first and
                    // the user never sees the real network error.
                    feedScanFinished = true;
                    handler.removeCallbacksAndMessages(null);
                    dialog.dismiss();
                    deliverFeedScan("{\"status\":\"error\",\"message\":\"Could not open Instagram. Check your connection.\"}");
                }
            }
        });

        root.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        contentFrame.addView(webView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        contentFrame.addView(overlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(contentFrame, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        dialog.setContentView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        dialog.show();
        // Overall watchdog: also covers a page that never fires onPageFinished.
        handler.postDelayed(timeout, 100000);

        title.setText("Scanning your Reels feed…");
        webView.loadUrl("https://www.instagram.com/reels/");
    }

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
                if (feedDialog != null && feedDialog.isShowing()) {
                    feedScanFinished = true;
                    feedDialog.dismiss();
                }
                deliverFeedScan(payload == null ? "{\"status\":\"error\"}" : payload);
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
                if (articles.length === 0) {
                  var videos = document.querySelectorAll('video');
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
                  var code = window.__rwFeed.codeFromHref(window.location.pathname) || '';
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
                  scroller.scrollBy({ top: Math.round(scroller.clientHeight * 0.95), behavior: 'smooth' });
                } else {
                  window.scrollBy(0, Math.round(window.innerHeight * 0.9));
                }
                window.__rwFeed.scrolls += 1;
                return window.__rwFeed.items.length;
              };
            })();
            """;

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
