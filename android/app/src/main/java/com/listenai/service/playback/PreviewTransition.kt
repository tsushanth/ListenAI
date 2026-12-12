package com.listenai.service.playback

/** Where the player goes when a longer preview replaces the one it is on (see AudioPlaybackService.extendPreview). Pure, so it is unit tested. */
object PreviewTransition {
    /** [positionMs] to continue from, and whether to keep playing. */
    data class Target(val positionMs: Long, val play: Boolean)

    /**
     * [ranOut]: the preview reached its end while the longer one was still being made. It carries on from its end, playing: the
     * listener never chose to stop. Otherwise the position stays and playing stays playing, paused stays paused (a player still
     * loading counts as playing).
     */
    fun target(ranOut: Boolean, currentMs: Long, playerDurationMs: Long, previewDurationSec: Double?, wasPlaying: Boolean, loading: Boolean): Target {
        if (ranOut) {
            val end = playerDurationMs.takeIf { it > 0 } ?: ((previewDurationSec ?: 0.0) * 1000).toLong()
            return Target(end, true)
        }
        return Target(currentMs, wasPlaying || loading)
    }
}
