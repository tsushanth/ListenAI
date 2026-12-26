package com.listenai.service.sample

import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import org.junit.Assert.assertEquals
import org.junit.Test

class SampleWatcherTest {
    private var played = 0
    private var finished = 0
    private val w = SampleWatcher(onPlayed = { played++ }, onFinished = { finished++ })

    private fun s(status: AudioPlaybackStatus, id: String? = SampleArticle.ID) = w.onState(AudioPlaybackState(status = status, articleId = id))

    @Test fun `one play per start, pause and resume do not count again`() {
        s(AudioPlaybackStatus.LOADING); s(AudioPlaybackStatus.PLAYING)
        s(AudioPlaybackStatus.PAUSED); s(AudioPlaybackStatus.PLAYING)
        assertEquals(1, played)
    }

    @Test fun `finish counted once and a replay counts again`() {
        s(AudioPlaybackStatus.LOADING); s(AudioPlaybackStatus.PLAYING); s(AudioPlaybackStatus.COMPLETED); s(AudioPlaybackStatus.COMPLETED)
        assertEquals(1, finished)
        s(AudioPlaybackStatus.LOADING); s(AudioPlaybackStatus.PLAYING); s(AudioPlaybackStatus.COMPLETED)
        assertEquals(2, played); assertEquals(2, finished)
    }

    @Test fun `other articles never count`() {
        s(AudioPlaybackStatus.LOADING, "other"); s(AudioPlaybackStatus.PLAYING, "other"); s(AudioPlaybackStatus.COMPLETED, "other")
        assertEquals(0, played); assertEquals(0, finished)
    }

    @Test fun `isSample matches only the sample id`() {
        assertEquals(true, SampleArticle.isSample(SampleArticle.ID))
        assertEquals(false, SampleArticle.isSample("x"))
        assertEquals(false, SampleArticle.isSample(null))
    }
}
