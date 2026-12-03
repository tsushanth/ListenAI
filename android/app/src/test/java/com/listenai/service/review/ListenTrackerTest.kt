package com.listenai.service.review

import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import com.listenai.service.playback.AudioPlaybackStatus.COMPLETED
import com.listenai.service.playback.AudioPlaybackStatus.LOADING
import com.listenai.service.playback.AudioPlaybackStatus.PAUSED
import com.listenai.service.playback.AudioPlaybackStatus.PLAYING
import com.listenai.service.playback.PlayerMode
import org.junit.Assert.assertEquals
import org.junit.Test

class ListenTrackerTest {
    private var now = 0L
    private val listens = mutableListOf<String>()
    private val tracker = ListenTracker({ now }) { listens += it }

    private fun at(millis: Long, status: AudioPlaybackStatus, id: String = "a", mode: PlayerMode = PlayerMode.FULL) {
        now = millis
        tracker.onState(AudioPlaybackState(status = status, articleId = id, playerMode = mode))
    }

    @Test fun startingPlaybackIsNotASuccess() {
        at(0, LOADING)
        at(500, PLAYING)
        at(5_000, PLAYING)
        assertEquals(emptyList<String>(), listens)
    }

    @Test fun aMinuteHeardCountsOnce() {
        at(0, PLAYING)
        at(59_999, PLAYING)
        assertEquals(emptyList<String>(), listens)
        at(60_000, PLAYING)
        at(200_000, PLAYING)
        assertEquals(listOf("a"), listens)
    }

    @Test fun pausedTimeDoesNotCount() {
        at(0, PLAYING)
        at(30_000, PAUSED)
        at(500_000, PAUSED)
        at(500_001, PLAYING)
        at(520_000, PAUSED)
        assertEquals(emptyList<String>(), listens)
        at(600_000, PLAYING)
        at(610_100, PAUSED)
        assertEquals(listOf("a"), listens)
    }

    @Test fun aShortArticleHeardToTheEndCounts() {
        at(0, PLAYING)
        at(12_000, COMPLETED)
        assertEquals(listOf("a"), listens)
    }

    @Test fun jumpingToTheEndDoesNotCount() {
        at(0, PLAYING)
        at(2_000, COMPLETED)
        assertEquals(emptyList<String>(), listens)
    }

    @Test fun aPreviewRunningOutIsNotAFinishedListen() {
        at(0, PLAYING, mode = PlayerMode.PREVIEW)
        at(20_000, COMPLETED, mode = PlayerMode.PREVIEW)
        assertEquals(emptyList<String>(), listens)
        at(25_000, PLAYING)
        at(30_000, COMPLETED)
        assertEquals(listOf("a"), listens)
    }

    @Test fun timeIsNotCarriedToTheNextArticle() {
        at(0, PLAYING, "a")
        at(50_000, PLAYING, "a")
        at(51_000, LOADING, "b")
        at(52_000, PLAYING, "b")
        at(70_000, PAUSED, "b")
        assertEquals(emptyList<String>(), listens)
    }

    @Test fun switchingAwayAfterAMinuteStillCreditsTheOneThatPlayed() {
        at(0, PLAYING, "a")
        at(65_000, LOADING, "b")
        assertEquals(listOf("a"), listens)
    }
}
