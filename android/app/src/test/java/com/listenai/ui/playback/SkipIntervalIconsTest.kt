package com.listenai.ui.playback

import com.listenai.service.settings.SettingsManager
import org.junit.Assert.assertEquals
import org.junit.Test

class SkipIntervalIconsTest {

    @Test fun `numbered icons for 5, 10 and 30 seconds`() {
        assertEquals("Filled.Replay5", SkipIntervalIcons.back(5).name)
        assertEquals("Filled.Forward5", SkipIntervalIcons.forward(5).name)
        assertEquals("Filled.Replay10", SkipIntervalIcons.back(10).name)
        assertEquals("Filled.Forward10", SkipIntervalIcons.forward(10).name)
        assertEquals("Filled.Replay30", SkipIntervalIcons.back(30).name)
        assertEquals("Filled.Forward30", SkipIntervalIcons.forward(30).name)
    }

    @Test fun `default 15 and 60 seconds use generic icons, not the 10 second ones`() {
        for (seconds in listOf(SettingsManager.DEFAULT_SKIP_INTERVAL, 60)) {
            assertEquals("Filled.FastRewind", SkipIntervalIcons.back(seconds).name)
            assertEquals("Filled.FastForward", SkipIntervalIcons.forward(seconds).name)
        }
    }
}
