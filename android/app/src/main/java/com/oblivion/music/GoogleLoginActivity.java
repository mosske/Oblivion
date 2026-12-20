package com.oblivion.music;

import android.annotation.SuppressLint;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import androidx.appcompat.app.AppCompatActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

/**
 * Nocturne-style Google login for Oblivion.
 *
 * <p>Opens a WebView on Google's ServiceLogin flow (the exact URL used by
 * Oblivion Nocturne's {@code Config.LOG_IN_URL}), which redirects through
 * youtube.com/signin and lands back on music.youtube.com once authenticated.
 * The moment the shared cookie jar carries the auth cookies (SAPISID /
 * __Secure-3PAPISID / SID=) for music.youtube.com, the cookie string is handed
 * back to the calling {@link PluginCall} — the same detection rule Nocturne
 * uses in its Android {@code LogInScreen.attemptLoginHandover()}.</p>
 */
public class GoogleLoginActivity extends AppCompatActivity {

    /** Verbatim from Oblivion Nocturne core/common Config.kt (LOG_IN_URL). */
    static final String LOG_IN_URL =
            "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&uilel=3&passive=true"
            + "&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Ddesktop"
            + "%26hl%3Den%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F%26feature%3D__FEATURE__&hl=en";

    /** Verbatim from Oblivion Nocturne Config.kt (YOUTUBE_MUSIC_MAIN_URL). */
    static final String YOUTUBE_MUSIC_MAIN_URL = "https://music.youtube.com/";

    private WebView webView;
    private ProgressBar progressBar;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean resolved = false;

    /** Safety-net poll: catches the cookie handover even if onPageFinished races. */
    private final Runnable cookiePoll = new Runnable() {
        @Override
        public void run() {
            checkCookies();
            if (!resolved) {
                handler.postDelayed(this, 800);
            }
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        root.addView(progressBar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                // The auth cookies are set by the www.youtube.com/signin hop that
                // precedes this one, so the moment the redirect lands back on
                // music.youtube.com we hand them over and finish WITHOUT ever
                // loading the full music.youtube.com web app. That heavy single-
                // page app is what crashed the renderer and dropped the user to
                // the launcher ("exits to home screen" bug) — so we block it
                // UNCONDITIONALLY, even when the cookie check hasn't resolved yet,
                // and let the 800ms cookie poll complete the handover instead.
                if (url != null && url.startsWith(YOUTUBE_MUSIC_MAIN_URL)) {
                    checkCookies();
                    return true; // never load the heavy music.youtube.com SPA
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
                // Nocturne triggers the handover check when we land on music.youtube.com.
                if (url != null && url.startsWith(YOUTUBE_MUSIC_MAIN_URL)) {
                    checkCookies();
                }
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                // Safety net: HTTP 301/302 redirects are followed by the WebView
                // WITHOUT invoking shouldOverrideUrlLoading, so the heavy
                // music.youtube.com SPA can still slip through and OOM-crash the
                // renderer (the "exits to home screen" bug). Stop it the moment it
                // starts loading — by then the Set-Cookie headers from the redirect
                // chain have already been applied, so the cookie poller still sees
                // the login and completes the handover.
                String host;
                try {
                    host = Uri.parse(url).getHost();
                } catch (Exception ignored) {
                    return;
                }
                if ("music.youtube.com".equals(host)) {
                    view.stopLoading();
                    view.loadUrl("about:blank");
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // A renderer crash must NEVER take the host app process down —
                // that is exactly what sent users to the home screen after
                // login. The cookie jar is native state and survives the
                // crash, so retry the handover once, then resolve cleanly.
                checkCookies();
                if (!resolved) {
                    onLoginCancelled();
                }
                return true; // handled: keep the app alive
            }
        });

        root.addView(webView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        // Same cookie jar the whole app uses (CookieManager.getInstance()), exactly
        // like Nocturne's createWebViewCookieManager() on Android.
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);

        webView.loadUrl(LOG_IN_URL);
        handler.postDelayed(cookiePoll, 800);
    }

    /** Same rule as Nocturne LogInScreen.attemptLoginHandover(): SAPISID / SID present. */
    private void checkCookies() {
        if (resolved) return;
        String cookie = CookieManager.getInstance().getCookie(YOUTUBE_MUSIC_MAIN_URL);
        if (cookie == null || cookie.isEmpty()) return;
        boolean hasAuth = cookie.contains("SAPISID")
                || cookie.contains("__Secure-3PAPISID")
                || cookie.contains("SID=");
        if (hasAuth) {
            onLoginSuccess(cookie);
        }
    }

    private void onLoginSuccess(String cookie) {
        if (resolved) return;
        resolved = true;
        handler.removeCallbacks(cookiePoll);

        JSObject result = new JSObject();
        result.put("success", true);
        result.put("cookie", cookie);
        resolveCall(result, null);
        finish();
    }

    private void onLoginCancelled() {
        if (resolved) return;
        resolved = true;
        handler.removeCallbacks(cookiePoll);
        resolveCall(null, "Login cancelled");
        finish();
    }

    private void resolveCall(JSObject data, String error) {
        PluginCall call = GoogleCookieLoginPlugin.takePendingCall();
        if (call == null) return;
        if (error != null) {
            call.reject(error);
        } else {
            call.resolve(data);
        }
    }

    @Override
    public void onBackPressed() {
        onLoginCancelled();
    }

    @Override
    protected void onDestroy() {
        if (!resolved) {
            resolved = true;
            handler.removeCallbacks(cookiePoll);
            resolveCall(null, "Login cancelled");
        }
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.setWebChromeClient(null);
                webView.setWebViewClient(null);
                // Detach before destroying: tearing down an attached WebView
                // after a renderer crash is a known source of native crashes.
                ViewParent parent = webView.getParent();
                if (parent instanceof ViewGroup) {
                    ((ViewGroup) parent).removeView(webView);
                }
                webView.destroy();
            } catch (Throwable t) {
                // WebView teardown must never take the app process down.
            }
        }
        super.onDestroy();
    }
}