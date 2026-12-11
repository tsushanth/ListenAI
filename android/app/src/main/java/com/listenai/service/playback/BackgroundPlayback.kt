package com.listenai.service.playback

import androidx.media3.common.C
import androidx.media3.common.Player

/**
 * The decisions behind background playback, kept free of Android services so they can be unit tested.
 * The player itself lives in [AudioPlaybackService]; [PlaybackMediaService] puts a media session and a
 * foreground-service notification around it.
 */
object BackgroundPlayback {
    /** Length of the lock-screen / notification skip buttons. Matches the in-app skip buttons. */
    const val SKIP_MS = 10_000L

    /** How long the service stays around after an article ends, so the next chapter can start without a new service start. */
    const val ENDED_GRACE_MS = 5 * 60 * 1000L

    /**
     * Wake mode for a media URI. Streamed audio holds the Wi-Fi radio awake as well as the CPU; a file on
     * disk (the usual case, the reader plays the synthesized file) only needs the CPU.
     */
    fun wakeModeFor(uri: String?): Int {
        val u = uri?.trim()?.lowercase().orEmpty()
        return if (u.startsWith("http://") || u.startsWith("https://")) C.WAKE_MODE_NETWORK else C.WAKE_MODE_LOCAL
    }

    /** What the media service should do when the player enters [playbackState]. */
    enum class ServiceAction { KEEP, STOP_NOW, STOP_AFTER_GRACE }

    fun serviceActionFor(playbackState: Int): ServiceAction = when (playbackState) {
        // Idle: stopped, dismissed from the notification, or failed. Nothing left to control.
        Player.STATE_IDLE -> ServiceAction.STOP_NOW
        // Ended: the notification goes away by itself; keep the service briefly in case the next chapter follows.
        Player.STATE_ENDED -> ServiceAction.STOP_AFTER_GRACE
        else -> ServiceAction.KEEP
    }

    /**
     * Whether a swiped-away app (task removed) should end the service. Playing audio keeps going; a paused,
     * finished or empty player has nothing to keep alive.
     */
    fun stopOnTaskRemoved(playWhenReady: Boolean, mediaItemCount: Int, playbackState: Int): Boolean =
        !playWhenReady || mediaItemCount == 0 ||
            playbackState == Player.STATE_IDLE || playbackState == Player.STATE_ENDED

    /** A service started with nothing loaded (restarted after a process kill, a stray media button) has no reason to run. */
    fun hasNothingToPlay(mediaItemCount: Int): Boolean = mediaItemCount == 0

    /** Position after skipping [deltaMs] from [currentMs], kept inside the audio. [durationMs] may be unknown (<= 0). */
    fun skipTarget(currentMs: Long, deltaMs: Long, durationMs: Long): Long {
        val target = currentMs + deltaMs
        val upper = if (durationMs > 0) durationMs else Long.MAX_VALUE
        return target.coerceIn(0L, upper)
    }

    /** Seek position limited to [maxMs] (the preview length) when seeking is restricted, never below 0. */
    fun clampSeek(positionMs: Long, maxMs: Long?): Long {
        val p = positionMs.coerceAtLeast(0L)
        return if (maxMs == null) p else p.coerceAtMost(maxMs.coerceAtLeast(0L))
    }

    /** Player commands the notification and lock screen should not offer: this player has one item, so previous/next make no sense. */
    val HIDDEN_COMMANDS: IntArray = intArrayOf(
        Player.COMMAND_SEEK_TO_PREVIOUS,
        Player.COMMAND_SEEK_TO_NEXT,
        Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
    )
}

/**
 * When to ask for the notification permission (Android 13+). Without it the media notification and its
 * lock-screen controls may not show, but audio keeps playing, so the ask is made once and never repeated.
 */
object NotificationPermissionPolicy {
    const val PREFS = "playback_prefs"
    const val KEY_ASKED = "notification_permission_asked"

    fun shouldAsk(sdkInt: Int, granted: Boolean, alreadyAsked: Boolean): Boolean =
        sdkInt >= 33 && !granted && !alreadyAsked
}
