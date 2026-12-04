package app.neritium.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.core.app.NotificationCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.media.app.NotificationCompat.MediaStyle
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaNotification
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import org.json.JSONObject
import java.util.concurrent.Executors

class PlaybackService : MediaLibraryService() {
    private var player: ExoPlayer? = null
    private var session: MediaLibrarySession? = null
    private var defaultNotificationProvider: DefaultMediaNotificationProvider? = null
    private val handler = Handler(Looper.getMainLooper())
    private var idleCheck: Runnable? = null
    private val artworkExecutor = Executors.newSingleThreadExecutor()
    private val artworkCache = HashMap<String, Bitmap>()
    @Volatile private var currentArtwork: Bitmap? = null
    @Volatile private var currentArtworkUrl: String? = null

    private val baseMediaHeaders = linkedMapOf(
        "Accept-Language" to "en-US,en;q=0.9",
        "Range" to "bytes=0-",
    )

    private fun buildHttpFactory(): DefaultHttpDataSource.Factory =
        DefaultHttpDataSource.Factory()
            .setUserAgent(Http.userAgent)
            .setConnectTimeoutMs(20_000)
            .setReadTimeoutMs(45_000)
            .setAllowCrossProtocolRedirects(true)

    /** Header/UA identity of the item the main player is about to read. */
    private val mainHttpFactory = buildHttpFactory()

    /** Header/UA identity of the crossfade player's item (may differ mid-blend). */
    private val transitionHttpFactory = buildHttpFactory()

    /** googlevideo open-ended-range flag of the main player's current item. */
    internal val mainBoundedRange = java.util.concurrent.atomic.AtomicBoolean(false)

    /** googlevideo open-ended-range flag of the crossfade player's item. */
    internal val transitionBoundedRange = java.util.concurrent.atomic.AtomicBoolean(false)

    /**
     * A resolved googlevideo URL is signed for the client that produced it:
     * sending the WebView's UA (or omitting Origin/Referer) makes Google answer
     * 403. The renderer passes the provider's headers with every load, so apply
     * them before the media source is prepared. Cached local files ignore them.
     *
     * The main and crossfade players keep separate factories because during a
     * blend their concurrent URLs can come from different clients with
     * different User-Agent/Origin requirements and bounded-range rules.
     */
    internal fun applyStreamHeaders(headers: Map<String, String>?, transition: Boolean = false) {
        val factory = if (transition) transitionHttpFactory else mainHttpFactory
        val merged = LinkedHashMap(baseMediaHeaders)
        headers?.forEach { (key, value) ->
            if (value.isNotBlank()) merged[key] = value
        }
        val userAgentKey = merged.keys.firstOrNull { it.equals("User-Agent", ignoreCase = true) }
        val userAgent = userAgentKey?.let { merged.remove(it) }?.takeIf { it.isNotBlank() }
        factory.setUserAgent(userAgent ?: Http.userAgent)
        factory.setDefaultRequestProperties(merged)
    }

    private val mainDataSourceFactory = BoundedRangeDataSourceFactory(mainHttpFactory) {
        mainBoundedRange.get()
    }

    private val transitionDataSourceFactory = BoundedRangeDataSourceFactory(transitionHttpFactory) {
        transitionBoundedRange.get()
    }

    /**
     * Built lazily: field initializers run before `attachBaseContext`, when
     * `this` is a ContextWrapper with a null base context. Touching it there
     * makes [DefaultDataSource.Factory] call `getApplicationContext()` on a
     * null context and kills the service process the moment playback starts.
     */
    private val dataSourceFactory: DefaultDataSource.Factory by lazy {
        DefaultDataSource.Factory(this, mainDataSourceFactory)
    }

    private val transitionDataSourceWrapper: DefaultDataSource.Factory by lazy {
        DefaultDataSource.Factory(this, transitionDataSourceFactory)
    }

    private val audioAttributes = AudioAttributes.Builder()
        .setUsage(C.USAGE_MEDIA)
        .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
        .build()

    /**
     * The second player for overlapping crossfades: same data source wiring as
     * main, but it never requests audio focus (main holds it) and never shows
     * in the notification — it exists purely to be blended in and promoted.
     */
    fun buildCrossfadePlayer(): ExoPlayer = ExoPlayer.Builder(this)
        .setMediaSourceFactory(DefaultMediaSourceFactory(transitionDataSourceWrapper))
        .setAudioAttributes(audioAttributes, false)
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    override fun onCreate() {
        super.onCreate()
        PlaybackHolder.service = this

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java)
            if (manager.getNotificationChannel(NOTIFICATION_CHANNEL_ID) == null) {
                manager.createNotificationChannel(
                    NotificationChannel(
                        NOTIFICATION_CHANNEL_ID,
                        getString(R.string.playback_channel_name),
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        description = getString(R.string.playback_channel_description)
                        setShowBadge(false)
                    },
                )
            }
        }

        val exoPlayer = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .setSeekBackIncrementMs(5_000)
            .setSeekForwardIncrementMs(5_000)
            .build()
        player = exoPlayer

        val forwarding = NeritiumForwardingPlayer(exoPlayer)
        val mediaSession = MediaLibrarySession.Builder(this, forwarding, libraryCallback)
            .build()
        session = mediaSession

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pendingIntent = if (launchIntent != null) {
            PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        } else {
            null
        }
        if (pendingIntent != null) {
            mediaSession.setSessionActivity(pendingIntent)
        }

        val notificationProvider = DefaultMediaNotificationProvider.Builder(this)
            .setChannelId(NOTIFICATION_CHANNEL_ID)
            .setChannelName(R.string.playback_channel_name)
            .setNotificationId(NOTIFICATION_ID)
            .build()
        notificationProvider.setSmallIcon(R.drawable.ic_notification)
        defaultNotificationProvider = notificationProvider
        setMediaNotificationProvider(notificationProvider)

        PlaybackHolder.attach(this, exoPlayer, mediaSession, forwarding)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

    private val libraryCallback = object : MediaLibrarySession.Callback {
        override fun onMediaButtonEvent(
            session: MediaSession,
            controllerInfo: MediaSession.ControllerInfo,
            intent: Intent,
        ): Boolean {
            if (intent.action == Intent.ACTION_MEDIA_BUTTON) {
                @Suppress("DEPRECATION")
                val event = intent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT)
                when (event?.keyCode) {
                    KeyEvent.KEYCODE_MEDIA_NEXT -> {
                        PlaybackHolder.skipToNext()
                        return true
                    }
                    KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                        PlaybackHolder.skipToPrevious()
                        return true
                    }
                }
            }
            return super.onMediaButtonEvent(session, controllerInfo, intent)
        }

        override fun onGetLibraryRoot(
            session: MediaLibrarySession,
            controllerInfo: MediaSession.ControllerInfo,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<MediaItem>> =
            Futures.immediateFuture(LibraryResult.ofItem(rootItem(), null))

        override fun onGetChildren(
            session: MediaLibrarySession,
            controllerInfo: MediaSession.ControllerInfo,
            mediaId: String,
            page: Int,
            pageSize: Int,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
            when (mediaId) {
                AutoBrowse.ROOT_ID ->
                    return Futures.immediateFuture(LibraryResult.ofItemList(topLevelFolders(), null))
                AutoBrowse.RECENTS_ID ->
                    return rendererChildren(AutoBrowse.query("recents", ""))
                AutoBrowse.PLAYLISTS_ID ->
                    return rendererChildren(AutoBrowse.query("playlists", ""))
                AutoBrowse.QUEUE_ID ->
                    return rendererChildren(AutoBrowse.query("queue", ""))
            }
            if (mediaId.startsWith(AutoBrowse.PLAYLIST_PREFIX)) {
                return rendererChildren(
                    AutoBrowse.query("playlist", mediaId.removePrefix(AutoBrowse.PLAYLIST_PREFIX)),
                )
            }
            return Futures.immediateFuture(
                LibraryResult.ofItemList(ImmutableList.of(), null),
            )
        }

        override fun onGetItem(
            session: MediaLibrarySession,
            controllerInfo: MediaSession.ControllerInfo,
            mediaId: String,
        ): ListenableFuture<LibraryResult<MediaItem>> {
            val item = servedItem(mediaId)
                ?: if (mediaId == AutoBrowse.ROOT_ID) rootItem() else null
            return Futures.immediateFuture(
                if (item != null) {
                    LibraryResult.ofItem(item, null)
                } else {
                    LibraryResult.ofError(LibraryResult.RESULT_ERROR_BAD_VALUE)
                },
            )
        }

        override fun onSearch(
            session: MediaLibrarySession,
            controllerInfo: MediaSession.ControllerInfo,
            query: String,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<Void>> =
            Futures.transform(
                rendererSearch(query),
                { LibraryResult.ofVoid() },
                MoreExecutors.directExecutor(),
            )

        override fun onGetSearchResult(
            session: MediaLibrarySession,
            controllerInfo: MediaSession.ControllerInfo,
            query: String,
            page: Int,
            pageSize: Int,
            params: MediaLibraryService.LibraryParams?,
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
            if (lastSearchQuery == query) {
                return Futures.immediateFuture(LibraryResult.ofItemList(lastSearchItems, null))
            }
            return rendererSearch(query)
        }

        override fun onSetMediaItems(
            session: MediaSession,
            controllerInfo: MediaSession.ControllerInfo,
            mediaItems: MutableList<MediaItem>,
            startIndex: Int,
            startPositionMs: Long,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            if (mediaItems.isNotEmpty() && mediaItems.all { it.localConfiguration?.uri != null }) {
                return super.onSetMediaItems(
                    session,
                    controllerInfo,
                    mediaItems,
                    startIndex,
                    startPositionMs,
                )
            }
            val first = mediaItems.firstOrNull()
            val mediaId = first?.mediaId?.takeIf { it.isNotBlank() }
            val searchQuery = first?.requestMetadata?.searchQuery?.takeIf { it.isNotBlank() }
            val payload = JSONObject()
            when {
                mediaId != null -> payload.put("mediaId", mediaId)
                searchQuery != null -> payload.put("query", searchQuery)
                else -> return Futures.immediateFuture(emptyTimeline())
            }
            AutoBrowse.play(payload)
            return Futures.immediateFuture(emptyTimeline())
        }
    }

    private fun rootItem(): MediaItem =
        MediaItem.Builder()
            .setMediaId(AutoBrowse.ROOT_ID)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(getString(R.string.app_name))
                    .setIsBrowsable(true)
                    .setIsPlayable(false)
                    .setFolderType(MediaMetadata.FOLDER_TYPE_MIXED)
                    .build(),
            )
            .build()

    private fun topLevelFolders(): List<MediaItem> = listOf(
        folderItem(AutoBrowse.RECENTS_ID, "Recents"),
        folderItem(AutoBrowse.PLAYLISTS_ID, "Playlists"),
        folderItem(AutoBrowse.QUEUE_ID, "Queue"),
    )

    private fun folderItem(id: String, title: String): MediaItem =
        MediaItem.Builder()
            .setMediaId(id)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setIsBrowsable(true)
                    .setIsPlayable(false)
                    .setFolderType(MediaMetadata.FOLDER_TYPE_NONE)
                    .build(),
            )
            .build()
            .also { rememberServed(it) }

    private fun rendererChildren(
        query: ListenableFuture<String?>,
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
        Futures.transform(
            query,
            { json -> LibraryResult.ofItemList(entriesToMediaItems(AutoBrowse.parseEntries(json)), null) },
            MoreExecutors.directExecutor(),
        )

    private fun rendererSearch(
        query: String,
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
        Futures.transform(
            AutoBrowse.query("search", query),
            { json ->
                val items = entriesToMediaItems(AutoBrowse.parseEntries(json))
                lastSearchQuery = query
                lastSearchItems = items
                LibraryResult.ofItemList(items, null)
            },
            MoreExecutors.directExecutor(),
        )

    private fun entriesToMediaItems(entries: List<AutoBrowse.BrowseEntry>): List<MediaItem> =
        entries.map { entry ->
            MediaItem.Builder()
                .setMediaId(entry.id)
                .setMediaMetadata(
                    MediaMetadata.Builder()
                        .setTitle(entry.title.ifBlank { "Unknown" })
                        .setArtist(entry.subtitle.takeIf { it.isNotBlank() })
                        .setArtworkUri(
                            entry.artwork.takeIf { it.startsWith("http") }?.let(Uri::parse),
                        )
                        .setIsBrowsable(!entry.playable)
                        .setIsPlayable(entry.playable)
                        .setFolderType(
                            if (entry.playable) {
                                MediaMetadata.FOLDER_TYPE_NONE
                            } else {
                                MediaMetadata.FOLDER_TYPE_MIXED
                            },
                        )
                        .build(),
                )
                .build()
                .also { rememberServed(it) }
        }

    private fun emptyTimeline(): MediaSession.MediaItemsWithStartPosition =
        MediaSession.MediaItemsWithStartPosition(ImmutableList.of(), 0, 0)

    @Volatile
    private var lastSearchQuery: String? = null

    @Volatile
    private var lastSearchItems: List<MediaItem> = emptyList()

    private val servedLock = Any()
    private val served = HashMap<String, MediaItem>()

    private fun rememberServed(item: MediaItem) {
        synchronized(servedLock) {
            if (served.size > 400) served.clear()
            served[item.mediaId] = item
        }
    }

    private fun servedItem(mediaId: String): MediaItem? = synchronized(servedLock) { served[mediaId] }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PREVIOUS -> emitMediaCommand("previous")
            ACTION_NEXT -> emitMediaCommand("next")
            ACTION_TOGGLE -> togglePlayback()
            ACTION_STOP -> PlaybackHolder.stop()
        }
        val result = super.onStartCommand(intent, flags, startId)
        // Android gives startForegroundService() five seconds to reach
        // startForeground(). MediaSessionService did not do it on its own here,
        // which crashed the app 30 s into playback and took the media session
        // (and its lock-screen controls) with it.
        promoteToForeground()
        scheduleIdleStop()
        return result
    }

    private fun togglePlayback() {
        if (player == null) return
        PlaybackHolder.togglePlayback()
        refreshNotification()
    }

    /**
     * Builds the foreground notification through Media3's own provider instead
     * of a hand-written NotificationCompat/MediaStyle. Media3 puts the live
     * platform session token, playback actions and progress into the
     * notification; SystemUI and MIUI use those to render the media player in
     * the shade and on the lock screen. The custom notification kept the audio
     * service alive but was not treated as a media notification.
     */
    private fun promoteToForeground() {
        val provider = defaultNotificationProvider
        val mediaSession = session
        if (provider != null && mediaSession != null && (player?.mediaItemCount ?: 0) > 0) {
            try {
                val mediaNotification = provider.createNotification(
                    mediaSession,
                    ImmutableList.of(),
                    actionFactory,
                    object : MediaNotification.Provider.Callback {
                        override fun onNotificationChanged(notification: MediaNotification) {
                            try {
                                startForeground(notification.notificationId, notification.notification)
                            } catch (_: Exception) {
                            }
                        }
                    },
                )
                startForeground(mediaNotification.notificationId, mediaNotification.notification)
                return
            } catch (_: Exception) {
            }
        }
        try {
            startForeground(NOTIFICATION_ID, buildNotification())
        } catch (_: Exception) {
        }
    }

    private val actionFactory = object : MediaNotification.ActionFactory {
        override fun createMediaAction(
            session: MediaSession,
            icon: IconCompat,
            title: CharSequence,
            command: Int,
        ): NotificationCompat.Action =
            NotificationCompat.Action.Builder(
                icon,
                title,
                mediaActionIntent(session, command.toLong()),
            ).build()

        override fun createCustomAction(
            session: MediaSession,
            icon: IconCompat,
            title: CharSequence,
            action: String,
            extras: Bundle,
        ): NotificationCompat.Action =
            NotificationCompat.Action.Builder(
                icon,
                title,
                mediaActionIntent(session, PlaybackStateCompat.ACTION_PLAY_PAUSE.toLong()),
            ).build()

        override fun createCustomActionFromCustomCommandButton(
            session: MediaSession,
            customCommandButton: CommandButton,
        ): NotificationCompat.Action =
            NotificationCompat.Action.Builder(
                R.drawable.ic_play,
                customCommandButton.displayName ?: "",
                mediaActionIntent(session, PlaybackStateCompat.ACTION_PLAY_PAUSE.toLong()),
            ).build()

        override fun createMediaActionPendingIntent(
            session: MediaSession,
            command: Long,
        ): PendingIntent = mediaActionIntent(session, command)
    }

    /**
     * Notification buttons reuse this service's action strings, so
     * next/previous/play behave exactly like the ones already handled in
     * [onStartCommand]. Seek is driven by the session token in the notification,
     * not by an action button.
     */
    private fun mediaActionIntent(session: MediaSession, command: Long): PendingIntent {
        val action = when (command) {
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT -> ACTION_NEXT
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS -> ACTION_PREVIOUS
            PlaybackStateCompat.ACTION_STOP -> ACTION_STOP
            else -> ACTION_TOGGLE
        }
        return PendingIntent.getService(
            this,
            command.toInt(),
            Intent(this, PlaybackService::class.java).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    fun refreshNotification() {
        val current = player ?: return
        if (current.mediaItemCount == 0) {
            // Stop (sign-out, task removal) clears the item; leaving the
            // foreground notification behind made the app look alive.
            try {
                getSystemService(NotificationManager::class.java).cancel(NOTIFICATION_ID)
                stopForeground(STOP_FOREGROUND_REMOVE)
            } catch (_: Exception) {
            }
            return
        }
        promoteToForeground()
        loadArtwork(current.mediaMetadata.artworkUri?.toString())
    }

    private fun buildNotification(): android.app.Notification {
        val current = player
        val metadata = current?.mediaMetadata
        val title = metadata?.title?.toString()?.takeIf { it.isNotBlank() }
            ?: getString(R.string.app_name)
        val artist = metadata?.artist?.toString()?.takeIf { it.isNotBlank() }
            ?: getString(R.string.playback_preparing)
        val playing = current?.isPlaying == true

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val contentIntent = launchIntent?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        val builder = NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(artist)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setSilent(true)
            .setOngoing(playing)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(
                R.drawable.ic_skip_prev,
                getString(R.string.notification_previous),
                serviceIntent(ACTION_PREVIOUS, 1),
            )
            .addAction(
                if (playing) R.drawable.ic_pause else R.drawable.ic_play,
                getString(if (playing) R.string.notification_pause else R.string.notification_play),
                serviceIntent(ACTION_TOGGLE, 2),
            )
            .addAction(
                R.drawable.ic_skip_next,
                getString(R.string.notification_next),
                serviceIntent(ACTION_NEXT, 3),
            )

        if (contentIntent != null) builder.setContentIntent(contentIntent)
        currentArtwork?.let { builder.setLargeIcon(it) }

        val mediaSession = session
        if (mediaSession != null) {
            builder.setStyle(
                MediaStyle()
                    .setMediaSession(MediaSessionCompat.Token.fromToken(mediaSession.platformToken))
                    .setShowActionsInCompactView(0, 1, 2),
            )
        }
        return builder.build()
    }

    private fun serviceIntent(action: String, requestCode: Int): PendingIntent =
        PendingIntent.getService(
            this,
            requestCode,
            Intent(this, PlaybackService::class.java).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun loadArtwork(url: String?) {
        if (url == null || url == currentArtworkUrl) return
        currentArtworkUrl = url
        val cached = artworkCache[url]
        if (cached != null) {
            currentArtwork = cached
            postArtworkRefresh()
            return
        }
        artworkExecutor.execute {
            val bitmap = try {
                val request = okhttp3.Request.Builder().url(url).build()
                Http.client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) return@use null
                    response.body?.byteStream()?.use { stream ->
                        BitmapFactory.decodeStream(stream)
                    }
                }
            } catch (_: Exception) {
                null
            }
            if (bitmap == null) return@execute
            if (artworkCache.size > 12) artworkCache.clear()
            artworkCache[url] = bitmap
            if (currentArtworkUrl == url) {
                currentArtwork = bitmap
                postArtworkRefresh()
            }
        }
    }

    private fun postArtworkRefresh() {
        handler.post { refreshNotification() }
    }

    private fun emitMediaCommand(command: String) {
        if (command == "next") PlaybackHolder.skipToNext()
        else if (command == "previous") PlaybackHolder.skipToPrevious()
    }

    /**
     * Releases the service only when it truly has nothing to keep alive.
     *
     * This used to fire 25 s after any start command whenever the player was
     * not playing — so pausing in the background tore the player down, the
     * notification vanished, and a later resume had no service to talk to
     * (next/previous/seek/autoplay appeared dead). A paused track now keeps
     * the session alive; it is released when playback is stopped or empty.
     */
    private fun scheduleIdleStop() {
        idleCheck?.let { handler.removeCallbacks(it) }
        val check = object : Runnable {
            override fun run() {
                val current = player
                val idle = current == null ||
                    current.mediaItemCount == 0 ||
                    current.playbackState == Player.STATE_IDLE ||
                    current.playbackState == Player.STATE_ENDED
                if (idle && !PlaybackHolder.isPlaying()) {
                    idleCheck = null
                    stopSelf()
                } else {
                    handler.postDelayed(this, IDLE_STOP_DELAY_MS)
                }
            }
        }
        idleCheck = check
        handler.postDelayed(check, IDLE_STOP_DELAY_MS)
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Swiping the task away is how Android users background a music app.
        // Keep the foreground media service and its notification alive while
        // there is a track; `scheduleIdleStop` still releases it once the
        // player is empty, idle or ended. This used to call stop() here, which
        // killed playback the moment the task left Recents.
        val current = player
        if (current != null && current.mediaItemCount > 0) {
            promoteToForeground()
            scheduleIdleStop()
        } else {
            PlaybackHolder.stop()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        idleCheck?.let { handler.removeCallbacks(it) }
        try {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        idleCheck = null
        val currentPlayer = player
        if (currentPlayer != null) {
            PlaybackHolder.detach(currentPlayer)
        }
        session?.release()
        session = null
        currentPlayer?.release()
        player = null
        artworkExecutor.shutdownNow()
        artworkCache.clear()
        super.onDestroy()
    }

    companion object {
        const val NOTIFICATION_CHANNEL_ID = "neritium_playback"
        const val NOTIFICATION_ID = 1102
        const val EXTRA_PROMOTE_TO_FOREGROUND = "app.neritium.android.extra.PROMOTE_FOREGROUND"
        private const val ACTION_TOGGLE = "app.neritium.android.action.TOGGLE"
        private const val ACTION_STOP = "app.neritium.android.action.STOP"
        private const val ACTION_NEXT = "app.neritium.android.action.NEXT"
        private const val ACTION_PREVIOUS = "app.neritium.android.action.PREVIOUS"
        private const val IDLE_STOP_DELAY_MS = 25_000L
    }
}
