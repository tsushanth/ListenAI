package com.listenai.service.playback

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackSpeedRangeTest {

    @Test
    fun `stored default speed becomes the initial playback speed`() {
        assertEquals(1.5f, PlaybackSpeedRange.initialState(1.5f).speed, 0f)
    }

    @Test
    fun `out of range stored speed is clamped`() {
        assertEquals(3.0f, PlaybackSpeedRange.initialState(5f).speed, 0f)
        assertEquals(0.5f, PlaybackSpeedRange.initialState(0.1f).speed, 0f)
    }

    @Test
    fun `initial state is otherwise idle`() {
        val state = PlaybackSpeedRange.initialState(2.0f)
        assertEquals(AudioPlaybackState(speed = 2.0f), state)
    }
}
