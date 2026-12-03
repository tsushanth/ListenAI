package com.listenai.service.review

import android.content.SharedPreferences
import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import com.listenai.service.playback.PlayerMode

/**
 * Turns the player's state stream into "the user really listened": the full audio played to its end, or
 * [MEANINGFUL_MILLIS] of one article were heard. Time is wall-clock time spent playing, so seeking never counts.
 * Starting playback never counts.
 */
class ListenTracker(private val clock: () -> Long, private val onListen: (articleId: String) -> Unit) {
    private var articleId: String? = null
    private var heard = 0L
    private var playingSince: Long? = null
    private var reported = false

    fun onState(state: AudioPlaybackState) {
        val now = clock()
        playingSince?.let { heard += now - it }
        playingSince = null
        // The time just added belongs to the article that was playing; report it before moving on.
        reportIf(heard >= MEANINGFUL_MILLIS)
        if (state.articleId != articleId) {
            articleId = state.articleId
            heard = 0L
            reported = false
        }
        when {
            state.status == AudioPlaybackStatus.PLAYING -> playingSince = now
            // A preview that ran out while the rest is still being made is not a finished listen.
            state.status == AudioPlaybackStatus.COMPLETED && state.playerMode == PlayerMode.FULL ->
                reportIf(heard >= FINISHED_MIN_MILLIS)
        }
    }

    private fun reportIf(success: Boolean) {
        val id = articleId ?: return
        if (!success || reported) return
        reported = true
        onListen(id)
    }

    companion object {
        const val MEANINGFUL_MILLIS = 60_000L
        /** Reaching the end counts only if something was actually heard (not a drag of the slider to the end). */
        const val FINISHED_MIN_MILLIS = 10_000L
    }
}

/** An article counts at most once per day, however often it is replayed or the app restarted. */
class CountedListens(private val prefs: SharedPreferences) {
    @Synchronized
    fun firstTime(articleId: String, day: Long): Boolean {
        val ids = if (prefs.getLong(KEY_DAY, -1L) == day) {
            prefs.getString(KEY_IDS, "").orEmpty().split('\n').filter { it.isNotEmpty() }
        } else emptyList()
        if (articleId in ids) return false
        prefs.edit().putLong(KEY_DAY, day).putString(KEY_IDS, (ids + articleId).joinToString("\n")).apply()
        return true
    }

    private companion object {
        const val KEY_DAY = "day"
        const val KEY_IDS = "ids"
    }
}
