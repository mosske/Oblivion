package com.oblivion.music;

import android.content.Intent;
import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Nocturne-style Google cookie login for Oblivion.
 *
 * <p>The web layer calls {@code GoogleCookieLogin.login()} and a native WebView
 * opens Google's ServiceLogin flow. When the user lands back on music.youtube.com
 * with auth cookies, the cookie string is resolved back to the promise — exactly
 * like Oblivion Nocturne's Android login screen. The captured cookie is the
 * credential the web layer stores to mark the user signed in.</p>
 */
@CapacitorPlugin(name = "GoogleCookieLogin")
public class GoogleCookieLoginPlugin extends Plugin {

    /** Holds the in-flight promise while GoogleLoginActivity is foregrounded. */
    private static PluginCall pendingCall;

    static void setPendingCall(PluginCall call) {
        pendingCall = call;
    }

    static PluginCall takePendingCall() {
        PluginCall call = pendingCall;
        pendingCall = null;
        return call;
    }

    /**
     * Opens the Nocturne-style WebView login. Resolves with
     * {@code { success: true, cookie: "<cookie string>" }} on success, or
     * rejects with "Login cancelled" if the user backs out.
     */
    @PluginMethod
    public void login(PluginCall call) {
        if (getActivity() == null) {
            call.reject("No activity available");
            return;
        }
        if (pendingCall != null) {
            // A login is already in flight; reject the stale promise.
            PluginCall stale = pendingCall;
            pendingCall = null;
            stale.reject("Another login is already in progress");
        }
        setPendingCall(call);
        try {
            Intent intent = new Intent(getActivity(), GoogleLoginActivity.class);
            getActivity().startActivity(intent);
        } catch (Exception e) {
            pendingCall = null;
            call.reject("Failed to open login: " + e.getMessage());
        }
    }

    /** Clears the shared cookie jar (sign the account out). */
    @PluginMethod
    public void logout(PluginCall call) {
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.removeAllCookies(null);
        cookieManager.flush();
        JSObject result = new JSObject();
        result.put("success", true);
        call.resolve(result);
    }

    /** Reports whether the cookie jar still carries a YouTube auth cookie. */
    @PluginMethod
    public void isLoggedIn(PluginCall call) {
        String cookie = CookieManager.getInstance().getCookie(GoogleLoginActivity.YOUTUBE_MUSIC_MAIN_URL);
        boolean loggedIn = cookie != null
                && (cookie.contains("SAPISID") || cookie.contains("__Secure-3PAPISID") || cookie.contains("SID="));
        JSObject result = new JSObject();
        result.put("loggedIn", loggedIn);
        call.resolve(result);
    }
}