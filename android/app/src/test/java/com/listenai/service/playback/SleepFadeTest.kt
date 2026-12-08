package com.listenai.service.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SleepFadeTest {
    @Test fun startsNearFullAndEndsSilent() {
        assertEquals(0.95f, SleepFade.volumeAt(1, 20), 0.0001f)
        assertEquals(0.5f, SleepFade.volumeAt(10, 20), 0.0001f)
        assertEquals(0f, SleepFade.volumeAt(20, 20), 0.0001f)
    }

    @Test fun fallsSteadily() {
        val volumes = (1..SleepFade.STEPS).map { SleepFade.volumeAt(it, SleepFade.STEPS) }
        assertTrue(volumes.zipWithNext().all { (a, b) -> b < a })
    }

    @Test fun staysInRange() {
        assertEquals(1f, SleepFade.volumeAt(0, 20), 0.0001f)
        assertEquals(0f, SleepFade.volumeAt(25, 20), 0.0001f)
        assertEquals(0f, SleepFade.volumeAt(1, 0), 0.0001f)
    }
}
