package com.listenai.service.playback

import android.app.PendingIntent
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.listenai.MainActivity
import com.listenai.R
import org.koin.core.context.GlobalContext

/**
 * Background playback: a media session and foreground service around the app's one player (the one
 * [AudioPlaybackService] owns). While audio plays this service is a `mediaPlayback` foreground service with a media
 * notification, so playback survives the screen turning off, the app going to the background, and the activity being
 * destroyed, and the lock screen and notification shade offer play/pause, seek and 10-second skips.
 *
 * The service does not own the player and never releases it; the app's own screens keep controlling it through
 * [AudioPlaybackService]. [AudioPlaybackService] starts this service whenever audio is about to play.
 */
@OptIn(UnstableApi::class)
class PlaybackMediaService : MediaSessionService() {

    private var mediaSession: MediaSession? = null
    private var playback: AudioPlaybackService? = null
    private val handler = Handler(Looper.getMainLooper())
    private val stopAfterGrace = Runnable { stopSelf() }

    companion object {
        private const val NOTIFICATION_ID = 1001
        private const val CHANNEL_ID = "listenai_playback"
        private const val SESSION_ID = "readaloud_playback"

        // Custom session commands behind the notification's skip buttons
        const val ACTION_SKIP_FORWARD = "com.listenai.action.SKIP_FORWARD"
        const val ACTION_SKIP_BACKWARD = "com.listenai.action.SKIP_BACKWARD"
    }

    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) {
            handler.removeCallbacks(stopAfterGrace)
            when (BackgroundPlayback.serviceActionFor(playbackState)) {
                BackgroundPlayback.ServiceAction.STOP_NOW -> stopSelf()
                BackgroundPlayback.ServiceAction.STOP_AFTER_GRACE ->
                    handler.postDelayed(stopAfterGrace, BackgroundPlayback.ENDED_GRACE_MS)
                BackgroundPlayback.ServiceAction.KEEP -> Unit
            }
        }
    }

    private val skipBackCommand = SessionCommand(ACTION_SKIP_BACKWARD, Bundle.EMPTY)
    private val skipForwardCommand = SessionCommand(ACTION_SKIP_FORWARD, Bundle.EMPTY)

    private fun customLayout(): ImmutableList<CommandButton> = ImmutableList.of(
        CommandButton.Builder()
            .setDisplayName(getString(R.string.player_skip_back_10))
            .setIconResId(R.drawable.ic_playback_skip_back_10)
            .setSessionCommand(skipBackCommand)
            .build(),
        CommandButton.Builder()
            .setDisplayName(getString(R.string.player_skip_forward_10))
            .setIconResId(R.drawable.ic_playback_skip_forward_10)
            .setSessionCommand(skipForwardCommand)
            .build(),
    )

    override fun onCreate() {
        super.onCreate()
        val service = runCatching { GlobalContext.get().get<AudioPlaybackService>() }.getOrNull()
        val player = service?.sessionPlayer()
        if (service == null || player == null) {
            // Nothing to wrap (the player was released): do not run.
            stopSelf()
            return
        }
        playback = service

        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this)
                .setNotificationId(NOTIFICATION_ID)
                .setChannelId(CHANNEL_ID)
                .setChannelName(R.string.playback_notif_channel_name)
                .build()
                .apply { setSmallIcon(R.drawable.ic_notification) }
        )

        val sessionActivity = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val session = MediaSession.Builder(this, SessionPlayer(player, service))
            .setId(SESSION_ID)
            .setCallback(SessionCallback())
            .setCustomLayout(customLayout())
            .setSessionActivity(sessionActivity)
            .build()
        mediaSession = session
        // Registered explicitly: the service is started by the app, not bound by a controller, and only sessions the
        // service knows about get a notification and foreground promotion.
        addSession(session)
        player.addListener(playerListener)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val result = super.onStartCommand(intent, flags, startId)
        // Restarted by the system after a process kill, or started by a stray media button, with nothing loaded.
        if (BackgroundPlayback.hasNothingToPlay(playback?.sessionPlayer()?.mediaItemCount ?: 0)) {
            stopSelf()
        }
        return result
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Swiping the app away keeps audio that is playing going; anything else has nothing to keep alive.
        val p = playback?.sessionPlayer()
        if (p == null || BackgroundPlayback.stopOnTaskRemoved(p.playWhenReady, p.mediaItemCount, p.playbackState)) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        playback?.sessionPlayer()?.removeListener(playerListener)
        // Releases the session, not the player: the app keeps using the player.
        mediaSession?.release()
        mediaSession = null
        super.onDestroy()
    }

    private inner class SessionCallback : MediaSession.Callback {
        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo
        ): MediaSession.ConnectionResult {
            val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
                .add(skipBackCommand)
                .add(skipForwardCommand)
                .build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(commands)
                .setCustomLayout(customLayout())
                .build()
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle
        ): ListenableFuture<SessionResult> {
            when (customCommand.customAction) {
                ACTION_SKIP_FORWARD -> playback?.seekForward(BackgroundPlayback.SKIP_MS / 1000.0)
                ACTION_SKIP_BACKWARD -> playback?.seekBackward(BackgroundPlayback.SKIP_MS / 1000.0)
            }
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }
    }

    /**
     * What the notification and lock screen see: no previous/next (one item), and seeking limited to the preview
     * length while only a preview exists.
     */
    private class SessionPlayer(player: Player, private val playback: AudioPlaybackService) : ForwardingPlayer(player) {
        override fun getAvailableCommands(): Player.Commands =
            super.getAvailableCommands().buildUpon().removeAll(*BackgroundPlayback.HIDDEN_COMMANDS).build()

        override fun isCommandAvailable(command: Int): Boolean =
            command !in BackgroundPlayback.HIDDEN_COMMANDS && super.isCommandAvailable(command)

        override fun seekTo(positionMs: Long) = super.seekTo(playback.clampSeekMs(positionMs))

        override fun seekTo(mediaItemIndex: Int, positionMs: Long) =
            super.seekTo(mediaItemIndex, playback.clampSeekMs(positionMs))
    }
}
