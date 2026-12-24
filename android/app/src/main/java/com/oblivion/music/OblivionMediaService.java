package com.oblivion.music;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.session.DefaultMediaNotificationProvider;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

/**
 * Native background-audio service (Nocturne-style media3 setup).
 *
 * <p>Owns an {@link ExoPlayer} and exposes it through a media3 {@link MediaSession}
 * with a media notification, so playback keeps running — and stays controllable
 * from the notification / lock screen — when the app is sent to the background.
 * This is the piece the WebView/IFrame player cannot do: Chromium pauses WebView
 * media the moment the app leaves the foreground, which is why the old
 * foreground-service stub (audio focus + wake lock only) never kept the YouTube
 * stream alive in the background.</p>
 *
 * <p>Foreground promotion: this service is started with
 * {@code startForegroundService()}, which obligates it to call {@code
 * startForeground()} within five seconds or the system crashes it with
 * {@code ForegroundServiceDidNotStartInTimeException}. media3's
 * {@code MediaNotificationManager} only promotes once there is an active
 * playback state, so an empty or freshly-started service would blow that
 * window. We therefore promote immediately in {@link #onCreate()} (and again in
 * {@link #onStartCommand()}) with a lightweight fallback notification via
 * {@link #startForegroundSafely()}; media3 replaces it with the rich playback
 * notification once a track is loaded. If promotion is refused (backgrounded
 * start without an exemption) the service stops itself instead of crashing.
 * Controlled from the web via {@link OblivionMediaPlugin}: the plugin sends
 * action Intents handled in {@link #onStartCommand} and reads player state
 * through {@link #getInstance()} (same process).</p>
 *
 * <p>When a handed-off track reaches its natural end, {@link #onTrackEnded()}
 * fires {@link OnTrackEndedListener} so the web layer can auto-advance the queue
 * while the app is still backgrounded.</p>
 */
public class OblivionMediaService extends MediaSessionService {

    public static final String ACTION_PLAY_STREAM = "com.oblivion.music.action.PLAY_STREAM";
    public static final String ACTION_PAUSE = "com.oblivion.music.action.PAUSE";
    public static final String ACTION_RESUME = "com.oblivion.music.action.RESUME";
    public static final String ACTION_STOP = "com.oblivion.music.action.STOP";
    public static final String EXTRA_URL = "url";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_ARTWORK = "artwork";
    public static final String EXTRA_POSITION_MS = "positionMs";

    private static final String TAG = "OblivionMediaService";
    private static final String CHANNEL_ID = "oblivion_media_playback";
    private static final int NOTIFICATION_ID = 20024;
    private static final String SESSION_ID = "oblivion-media-session";

    /**
     * Browser User-Agent used for http(s) streams. YouTube's googlevideo servers
     * reject stream URLs fetched with a non-browser UA (403), so the native player
     * must identify as a browser. file:// URIs are unaffected (no UA involved).
     */
    private static final String STREAM_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    private static volatile OblivionMediaService sInstance;

    /** Lets the Capacitor plugin read player state (same process). */
    public static OblivionMediaService getInstance() {
        return sInstance;
    }

    /** Notified when a handed-off track reaches its natural end. */
    public interface OnTrackEndedListener {
        void onTrackEnded();
    }

    private static volatile OnTrackEndedListener sTrackEndListener;

    /** Set by the plugin (while a WebView is alive) to receive track-end events. */
    public static void setOnTrackEndedListener(@Nullable OnTrackEndedListener listener) {
        sTrackEndListener = listener;
    }

    private ExoPlayer player;
    private MediaSession session;

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;

        // Route http(s) streams through a UA-bearing data source; DefaultDataSource
        // falls back to the platform data sources for file:// / content:// URIs.
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setUserAgent(STREAM_USER_AGENT)
                .setAllowCrossProtocolRedirects(true);
        player = new ExoPlayer.Builder(this)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(this, httpFactory)))
                .build();

        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(PlaybackException error) {
                Log.w(TAG, "Playback error: " + error);
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_ENDED) {
                    OnTrackEndedListener listener = sTrackEndListener;
                    if (listener != null) {
                        listener.onTrackEnded();
                    }
                }
            }
        });

        session = new MediaSession.Builder(this, player)
                .setId(SESSION_ID)
                .build();

        setMediaNotificationProvider(new DefaultMediaNotificationProvider.Builder(this)
                .setNotificationId(NOTIFICATION_ID)
                .setChannelId(CHANNEL_ID)
                .setChannelName(R.string.notification_channel_name)
                .build());

        // Promote to foreground immediately. We are started via
        // startForegroundService(), so startForeground() must happen within
        // five seconds — media3 only promotes it once playback state changes,
        // which never happens for an empty player. Promoting here (and again in
        // onStartCommand) guarantees the window is met.
        startForegroundSafely();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Re-promote on every delivery (covers redelivery and OEM quirks such as
        // MIUI, and satisfies a fresh startForegroundService() window).
        startForegroundSafely();
        if (intent != null && intent.getAction() != null) {
            switch (intent.getAction()) {
                case ACTION_PLAY_STREAM:
                    handlePlayStream(intent);
                    break;
                case ACTION_PAUSE:
                    if (player != null) player.pause();
                    break;
                case ACTION_RESUME:
                    if (player != null) player.play();
                    break;
                case ACTION_STOP:
                    stopPlayback();
                    break;
            }
        }
        return START_STICKY;
    }

    @Override
    public MediaSession onGetSession(@Nullable MediaSession.ControllerInfo controllerInfo) {
        return session;
    }

    private void handlePlayStream(Intent intent) {
        if (player == null) return;
        String url = intent.getStringExtra(EXTRA_URL);
        if (url == null || url.isEmpty()) {
            Log.w(TAG, "handlePlayStream: no url");
            return;
        }
        String title = intent.getStringExtra(EXTRA_TITLE);
        String artist = intent.getStringExtra(EXTRA_ARTIST);
        String artwork = intent.getStringExtra(EXTRA_ARTWORK);

        MediaMetadata.Builder meta = new MediaMetadata.Builder();
        if (title != null && !title.isEmpty()) meta.setTitle(title);
        if (artist != null && !artist.isEmpty()) meta.setArtist(artist);
        if (artwork != null && !artwork.isEmpty()) {
            try {
                meta.setArtworkUri(Uri.parse(artwork));
            } catch (Exception ignored) {
                // A bad artwork URL should never block playback.
            }
        }

        MediaItem item = new MediaItem.Builder()
                .setUri(Uri.parse(url))
                .setMediaMetadata(meta.build())
                .build();

        player.setMediaItem(item);
        player.prepare();

        // Resume mid-track when the web layer handed off from a seeked position.
        long positionMs = parseLong(intent.getStringExtra(EXTRA_POSITION_MS));
        if (positionMs > 0) {
            player.seekTo(positionMs);
        }

        player.play();
    }

    private static long parseLong(@Nullable String value) {
        if (value == null || value.isEmpty()) return 0;
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    /**
     * Promote this service to the foreground with a lightweight fallback
     * notification, satisfying Android 8+'s requirement that a service started
     * with {@code startForegroundService()} calls {@code startForeground()}
     * within five seconds. media3's notification provider later replaces this
     * with the rich playback notification (same notification id).
     *
     * <p>If promotion is refused — e.g. a backgrounded start without an
     * exemption on Android 12+ — the service stops itself instead of letting
     * the exception crash the app.</p>
     */
    private void startForegroundSafely() {
        try {
            Notification notification = buildFallbackNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            Log.w(TAG, "startForeground failed, stopping service: " + e);
            stopSelf();
        }
    }

    /**
     * Builds the minimal ongoing notification used for early foreground
     * promotion. Creates the notification channel up front (media3's provider
     * would otherwise create it only once playback starts). Uses the system
     * media-play icon so no drawable resource is required.
     */
    private Notification buildFallbackNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager =
                    (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        getString(R.string.notification_channel_name),
                        NotificationManager.IMPORTANCE_LOW);
                channel.setShowBadge(false);
                manager.createNotificationChannel(channel);
            }
        }
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
        }
        return builder
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(getString(R.string.app_name))
                .setContentText("Background playback")
                .setOngoing(true)
                .build();
    }

    private void stopPlayback() {
        if (player == null) return;
        player.stop();
        player.clearMediaItems();
    }

    @Nullable
    public Player getPlayer() {
        return player;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // The user swiped the app away: stop cleanly rather than lingering.
        stopPlayback();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (session != null) {
            session.release();
            session = null;
        }
        if (player != null) {
            player.release();
            player = null;
        }
        sInstance = null;
        super.onDestroy();
    }
}