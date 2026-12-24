package com.oblivion.music;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register the Nocturne-style cookie login plugin before the bridge is
        // created. This lives in our own MainActivity (not the generated
        // capacitor.plugins.json), so it survives `npx cap sync`.
        initialPlugins.add(GoogleCookieLoginPlugin.class);
        // Native HTTP bridge for client-side InnerTube (bypasses WebView CORS;
        // forwards Cookie/Authorization headers verbatim). See nativeFetch.ts.
        initialPlugins.add(NativeHttpPlugin.class);
        // Foreground-service background audio: keeps playback alive when the
        // app is sent to the background. See OblivionMediaService +
        // src/services/backgroundAudio.ts (start/stop gated by the setting).
        initialPlugins.add(OblivionMediaPlugin.class);
        super.onCreate(savedInstanceState);
    }
}