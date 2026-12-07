package com.listenai.data.models

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackSpeedTest {

    @Test fun `speed list used by the player and settings pickers runs from 0_5x to 3x`() {
        val rates = PlaybackSpeed.speeds.map { it.rate }
        assertEquals(0.5f, rates.first())
        assertEquals(3.0f, rates.last())
        assertTrue(rates.contains(2.5f))
        assertEquals(rates.sorted(), rates)
    }
}
