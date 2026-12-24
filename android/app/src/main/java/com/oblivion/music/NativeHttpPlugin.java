package com.oblivion.music;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/**
 * Native HTTP bridge for client-side InnerTube (Nocturne-style, no backend OAuth).
 *
 * <p>youtubei.js in the WebView cannot talk to music.youtube.com directly:
 * the InnerTube endpoints return 403 on CORS preflight and {@code Cookie} is a
 * forbidden header for browser fetch. This plugin performs the real HTTP call in
 * the Android network stack (HttpURLConnection — no extra dependencies), so
 * every header youtubei.js sets (Cookie, Authorization SAPISIDHASH,
 * X-Goog-Authuser, X-Youtube-Client-Name/Version) is forwarded verbatim.</p>
 *
 * <p>JS side: see {@code src/services/nativeFetch.ts}, which injects a custom
 * fetch into {@code Innertube.create({ fetch })} on native platforms.</p>
 */
@CapacitorPlugin(name = "NativeHttp")
public class NativeHttpPlugin extends Plugin {

    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();

    /**
     * In-flight downloadToFile connections, keyed by the JS-supplied
     * downloadId. cancelDownload() disconnects the live connection, which
     * makes its blocking read throw — the transfer's own cleanup then deletes
     * the partial file and rejects the call.
     */
    private static final Map<String, HttpURLConnection> ACTIVE_DOWNLOADS =
            new ConcurrentHashMap<>();

    /** Matches the WebView's overrideUserAgent so YouTube sees a familiar client. */
    private static final String DEFAULT_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) "
            + "Chrome/120.0.6099.230 Mobile Safari/537.36";

    /** Headers Android's HttpURLConnection refuses; drop them instead of throwing. */
    private static final List<String> FORBIDDEN_HEADERS = Arrays.asList(
            "connection", "content-length", "host", "upgrade", "expect",
            "content-transfer-encoding", "access-control-request-headers",
            "access-control-request-method");

    @PluginMethod
    public void request(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("NativeHttp: 'url' is required");
            return;
        }
        final String methodIn = call.getString("method");
        final String method = (methodIn == null ? "GET" : methodIn).toUpperCase(Locale.ROOT);
        final JSObject headersIn = call.getObject("headers");
        final String body = call.getString("body");
        final boolean base64Body = Boolean.TRUE.equals(call.getBoolean("base64"));
        // When true, return the raw response bytes base64-encoded instead of a
        // UTF-8 string — needed for binary payloads (e.g. profile images
        // proxied as data: URLs for the WebView).
        final boolean base64Response = Boolean.TRUE.equals(call.getBoolean("base64Response"));

        EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod(method);
                conn.setConnectTimeout(20_000);
                conn.setReadTimeout(60_000);
                conn.setInstanceFollowRedirects(true);
                conn.setDoInput(true);

                boolean hasUserAgent = false;
                boolean hasContentType = false;
                if (headersIn != null) {
                    final java.util.Iterator<String> headerNames = headersIn.keys();
                    while (headerNames.hasNext()) {
                        final String name = headerNames.next();
                        final String value = headersIn.getString(name);
                        if (value == null) continue;
                        final String lower = name.toLowerCase(Locale.ROOT);
                        if (FORBIDDEN_HEADERS.contains(lower)) continue;
                        if (lower.equals("user-agent")) hasUserAgent = true;
                        if (lower.equals("content-type")) hasContentType = true;
                        try {
                            conn.setRequestProperty(name, value);
                        } catch (IllegalArgumentException ignored) {
                            // Platform rejects this header; skip it rather than fail the call.
                        }
                    }
                }
                if (!hasUserAgent) {
                    conn.setRequestProperty("User-Agent", DEFAULT_USER_AGENT);
                }

                final boolean hasBody = method.equals("POST") || method.equals("PUT")
                        || method.equals("PATCH") || method.equals("DELETE");
                if (body != null && hasBody) {
                    final byte[] payload = base64Body
                            ? android.util.Base64.decode(body, android.util.Base64.DEFAULT)
                            : body.getBytes("UTF-8");
                    conn.setDoOutput(true);
                    if (!hasContentType) {
                        conn.setRequestProperty("Content-Type", "application/json");
                    }
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(payload);
                        os.flush();
                    }
                }

                final int status = conn.getResponseCode();
                final InputStream stream = (status >= 400) ? conn.getErrorStream() : conn.getInputStream();
                final byte[] raw = (stream == null) ? new byte[0] : readAll(stream);

                final String encoding = conn.getContentEncoding();
                byte[] decoded = raw;
                if (encoding != null && raw.length > 2) {
                    final String enc = encoding.toLowerCase(Locale.ROOT);
                    if (enc.contains("gzip")) {
                        decoded = decompress(raw, true);
                    } else if (enc.contains("deflate")) {
                        decoded = decompress(raw, false);
                    }
                }

                final JSObject headersOut = new JSObject();
                for (final Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                    final String key = entry.getKey();
                    if (key == null) continue; // status line
                    final List<String> values = entry.getValue();
                    final StringBuilder sb = new StringBuilder();
                    for (int i = 0; i < values.size(); i++) {
                        if (i > 0) sb.append(", ");
                        sb.append(values.get(i));
                    }
                    headersOut.put(key, sb.toString());
                }

                final JSObject result = new JSObject();
                result.put("status", status);
                result.put("url", conn.getURL().toString());
                result.put("headers", headersOut);
                if (base64Response) {
                    result.put(
                            "bodyBase64",
                            android.util.Base64.encodeToString(decoded, android.util.Base64.NO_WRAP));
                    final String contentType = conn.getContentType();
                    result.put("contentType", contentType != null ? contentType : "");
                } else {
                    result.put("body", new String(decoded, "UTF-8"));
                }
                call.resolve(result);
            } catch (final Exception e) {
                call.reject("NativeHttp request failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    /**
     * Stream a remote URL straight to a file under the app's private files
     * directory ({@code getFilesDir()/<path>}) — used by the offline playlist
     * downloads feature. Streams byte-for-byte (no base64 round-trip through
     * the JS bridge), enforces an optional {@code maxBytes} cap, and deletes
     * the partial file when the transfer fails.
     *
     * <p>The same location is what the @capacitor/filesystem plugin exposes as
     * {@code Directory.Data}, so files written here can be read back (for
     * offline playback) and removed (for "Remove Download") with that plugin.</p>
     */
    @PluginMethod
    public void downloadToFile(final PluginCall call) {
        final String url = call.getString("url");
        final String relativePath = call.getString("path");
        final Double maxBytesIn = call.getDouble("maxBytes");
        if (url == null || url.isEmpty() || relativePath == null || relativePath.isEmpty()) {
            call.reject("NativeHttp: 'url' and 'path' are required");
            return;
        }
        // Path-traversal guard: only simple relative segments allowed.
        if (relativePath.contains("..") || relativePath.startsWith("/") || relativePath.startsWith("\\")) {
            call.reject("NativeHttp: 'path' must be a simple relative path");
            return;
        }
        final long maxBytes = (maxBytesIn != null && maxBytesIn.doubleValue() > 0)
                ? (long) maxBytesIn.doubleValue() : Long.MAX_VALUE;
        // Optional stable id so cancelDownload() can abort this transfer.
        final String downloadId = call.getString("downloadId");
        final boolean trackable = downloadId != null && !downloadId.isEmpty();

        EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            final java.io.File target =
                    new java.io.File(getContext().getFilesDir(), relativePath);
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(20_000);
                conn.setReadTimeout(90_000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestProperty("User-Agent", DEFAULT_USER_AGENT);
                if (trackable) {
                    ACTIVE_DOWNLOADS.put(downloadId, conn);
                }

                final int status = conn.getResponseCode();
                if (status < 200 || status >= 300) {
                    call.reject("NativeHttp download failed with status " + status);
                    return;
                }

                final java.io.File parent = target.getParentFile();
                if (parent != null && !parent.exists()) {
                    parent.mkdirs();
                }

                long total = 0;
                try (InputStream in = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(target)) {
                    final byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > maxBytes) {
                            fos.close();
                            target.delete();
                            call.reject("NativeHttp download exceeded maxBytes cap");
                            return;
                        }
                        fos.write(buf, 0, n);
                    }
                }

                final JSObject result = new JSObject();
                result.put("ok", true);
                result.put("bytes", total);
                result.put("status", status);
                result.put("contentType",
                        conn.getContentType() != null ? conn.getContentType() : "");
                result.put("path", target.getAbsolutePath());
                call.resolve(result);
            } catch (final Exception e) {
                try {
                    if (target.exists()) target.delete();
                } catch (Exception ignored) {
                }
                call.reject("NativeHttp download failed: " + e.getMessage());
            } finally {
                if (trackable) {
                    ACTIVE_DOWNLOADS.remove(downloadId);
                }
                if (conn != null) conn.disconnect();
            }
        });
    }

    /**
     * Abort an in-flight downloadToFile transfer by its downloadId.
     * Disconnecting the live connection makes its blocking read throw, so the
     * transfer's own cleanup deletes the partial file and rejects the call.
     * Resolves with { ok, cancelled } — cancelled=false means no transfer
     * with that id was active (it already finished or never started).
     */
    @PluginMethod
    public void cancelDownload(final PluginCall call) {
        final String downloadId = call.getString("downloadId");
        if (downloadId == null || downloadId.isEmpty()) {
            call.reject("NativeHttp: 'downloadId' is required");
            return;
        }
        final HttpURLConnection conn = ACTIVE_DOWNLOADS.remove(downloadId);
        final JSObject result = new JSObject();
        result.put("ok", true);
        if (conn != null) {
            conn.disconnect();
            result.put("cancelled", true);
        } else {
            result.put("cancelled", false);
        }
        call.resolve(result);
    }

    private static byte[] readAll(InputStream in) throws IOException {
        final ByteArrayOutputStream out = new ByteArrayOutputStream();
        final byte[] buf = new byte[16384];
        int n;
        try (InputStream input = in) {
            while ((n = input.read(buf)) != -1) out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    private static byte[] decompress(byte[] data, boolean gzip) throws IOException {
        final InputStream in = new ByteArrayInputStream(data);
        final InputStream decompressed = gzip ? new GZIPInputStream(in) : new InflaterInputStream(in);
        return readAll(decompressed);
    }
}