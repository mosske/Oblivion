package com.oblivion.music;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import androidx.media3.common.C;
import androidx.media3.common.Player;

/**
 * Capacitor plugin for native background audio playback.
 *
 * <p>Exposes a real media3 player (see {@link OblivionMediaService}) to the web
 * layer. The WebView/IFrame YouTube player cannot keep playing when the app is
 * backgrounded — Chromium pauses WebView media the moment the app leaves the
 * foreground — so when background playback is enabled the web layer hands the
 * stream to this native player via {@link #playStream} and pauses the IFrame.
 * The native ExoPlayer then keeps the audio running (and controllable from the
 * notification) while the app is backgrounded or the screen is locked.</p>
 *
 * <p>Methods:</p>
 * <ul>
 *   <li>{@code playStream({url,title,artist,artwork})} — start/continue native
 *       playback of a direct audio URL.</li>
 *   <li>{@code pause()} / {@code resume()} — pause / resume native playback.</li>
 *   <li>{@code stopPlayback()} — stop and clear the native player.</li>
 *   <li>{@code getState()} — read {available,isPlaying,positionMs,durationMs,title,artist}.</li>
 *   <li>{@code start()} / {@code stop()} — legacy lifecycle shims.</li>
 * </ul>
 */
@CapacitorPlugin(name = "OblivionMedia")
public class OblivionMediaPlugin extends Plugin {

    /** Android 8.0+ is required for foreground-service background audio. */
    private boolean isSupported() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O;
    }

    private void startService(String action, JSObject data) {
        Context context = getContext();
        Intent intent = new Intent(context, OblivionMediaService.class);
        intent.setAction(action);
        if (data != null) {
            // Copy every key/value onto the intent extras.
            // JSObject.keys() returns an Iterator (not a String[]), so iterate it.
            java.util.Iterator<String> keys = data.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                String value = data.optString(key, "");
                if (value != null && !value.isEmpty()) {
                    intent.putExtra(key, value);
                }
            }
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (Exception e) {
            // Android 12+ throws ForegroundServiceStartNotAllowedException when
            // the app is backgrounded without a foreground-service exemption
            // (e.g. a background handoff before the service was ever started in
            // the foreground). Letting it propagate would crash the app, so we
            // log and drop the request instead — the web layer degrades
            // gracefully (no native playback, but no crash either).
            android.util.Log.w("OblivionMediaPlugin",
                    "startService failed for " + action + ": " + e);
        }
    }

    @PluginMethod
    public void playStream(PluginCall call) {
        if (!isSupported()) {
            call.reject("Background playback requires Android 8.0 or higher");
            return;
        }
        String url = call.getString("url");
        String filePath = call.getString("filePath");
        if ((url == null || url.isEmpty()) && (filePath == null || filePath.isEmpty())) {
            call.reject("playStream requires a url or filePath");
            return;
        }
        if ((url == null || url.isEmpty()) && filePath != null && !filePath.isEmpty()) {
            // Downloaded track: resolve the file (relative to the app's files dir)
            // to a file:// URI the native player can open directly.
            java.io.File file = new java.io.File(getContext().getFilesDir(), filePath);
            url = Uri.fromFile(file).toString();
        }
        JSObject meta = new JSObject();
        putIfPresent(meta, call, "title", OblivionMediaService.EXTRA_TITLE);
        putIfPresent(meta, call, "artist", OblivionMediaService.EXTRA_ARTIST);
        putIfPresent(meta, call, "artwork", OblivionMediaService.EXTRA_ARTWORK);
        // Resume position (ms); startService copies extras as strings.
        Double positionMs = call.getDouble("positionMs");
        if (positionMs != null && positionMs > 0) {
            meta.put(OblivionMediaService.EXTRA_POSITION_MS, String.valueOf(Math.round(positionMs)));
        }
        meta.put(OblivionMediaService.EXTRA_URL, url);

        // Wire native track-end events into the WebView so the web layer can
        // auto-advance the queue while backgrounded. Capacitor caches the plugin
        // instance, so this idempotently re-sets the same listener.
        OblivionMediaService.setOnTrackEndedListener(new OblivionMediaService.OnTrackEndedListener() {
            @Override
            public void onTrackEnded() {
                notifyListeners("nativeTrackEnded", new JSObject());
            }
        });

        startService(OblivionMediaService.ACTION_PLAY_STREAM, meta);
        call.resolve();
    }

    private void putIfPresent(JSObject target, PluginCall call, String key, String extraKey) {
        String value = call.getString(key);
        if (value != null && !value.isEmpty()) {
            target.put(extraKey, value);
        }
    }

    @PluginMethod
    public void pause(PluginCall call) {
        startService(OblivionMediaService.ACTION_PAUSE, null);
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        startService(OblivionMediaService.ACTION_RESUME, null);
        call.resolve();
    }

    @PluginMethod
    public void stopPlayback(PluginCall call) {
        startService(OblivionMediaService.ACTION_STOP, null);
        call.resolve();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        JSObject result = new JSObject();
        OblivionMediaService service = OblivionMediaService.getInstance();
        Player player = service == null ? null : service.getPlayer();
        boolean playing = player != null && player.isPlaying();
        result.put("available", isSupported());
        result.put("isPlaying", playing);
        result.put("isReady", player != null
                && player.getPlaybackState() == Player.STATE_READY);
        result.put("positionMs", player != null ? player.getCurrentPosition() : 0);
        result.put("durationMs", player != null && player.getDuration() != C.TIME_UNSET
                ? player.getDuration() : 0);
        if (player != null && player.getCurrentMediaItem() != null
                && player.getCurrentMediaItem().mediaMetadata != null) {
            MediaMetadataCompatShim.fill(result, player.getCurrentMediaItem().mediaMetadata);
        }
        call.resolve(result);
    }

    /** Legacy lifecycle shims kept so older callers keep working. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!isSupported()) {
            call.reject("Background playback requires Android 8.0 or higher");
            return;
        }
        startService(OblivionMediaService.ACTION_RESUME, null);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context context = getContext();
        try {
            context.stopService(new Intent(context, OblivionMediaService.class));
        } catch (Exception e) {
            call.reject("Failed to stop background media service: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        // Don't let the service fire track-end events at a dead plugin.
        OblivionMediaService.setOnTrackEndedListener(null);
        super.handleOnDestroy();
    }

    /** Small helper to copy media3 metadata into a JSObject without leaking types. */
    private static final class MediaMetadataCompatShim {
        static void fill(JSObject result, androidx.media3.common.MediaMetadata metadata) {
            if (metadata.title != null) result.put("title", metadata.title.toString());
            if (metadata.artist != null) result.put("artist", metadata.artist.toString());
        }
    }
}