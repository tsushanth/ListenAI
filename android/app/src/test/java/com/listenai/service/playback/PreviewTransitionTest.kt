package com.listenai.service.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PreviewTransitionTest {
    @Test fun `playing stays playing at the same position`() {
        val t = PreviewTransition.target(ranOut = false, currentMs = 12_345, playerDurationMs = 30_000, previewDurationSec = 30.0, wasPlaying = true, loading = false)
        assertEquals(12_345L, t.positionMs); assertTrue(t.play)
    }

    @Test fun `paused stays paused`() {
        val t = PreviewTransition.target(false, 9_000, 30_000, 30.0, wasPlaying = false, loading = false)
        assertEquals(9_000L, t.positionMs); assertFalse(t.play)
    }

    @Test fun `a player still loading counts as playing`() {
        assertTrue(PreviewTransition.target(false, 0, -1, 30.0, wasPlaying = false, loading = true).play)
    }

    @Test fun `a preview that ran out carries on from its end, playing`() {
        val t = PreviewTransition.target(ranOut = true, currentMs = 29_990, playerDurationMs = 30_000, previewDurationSec = 30.0, wasPlaying = false, loading = false)
        assertEquals(30_000L, t.positionMs); assertTrue(t.play)
    }

    @Test fun `a preview that ran out with an unknown player duration uses the preview length`() {
        val t = PreviewTransition.target(true, 0, playerDurationMs = -9_223_372_036_854_775_807L, previewDurationSec = 12.5, wasPlaying = false, loading = false)
        assertEquals(12_500L, t.positionMs)
    }
}
