package com.oblivion.music;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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