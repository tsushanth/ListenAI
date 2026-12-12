package com.listenai.ui.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SleepTimerDefaultTest {

    @Test fun `default of 30 minutes starts a 30 minute timer`() {
        assertEquals(30, SleepTimerDefault.minutesToStart(30, null, false, false))
    }

    @Test fun `default off starts nothing`() {
        assertNull(SleepTimerDefault.minutesToStart(0, null, false, false))
    }

    @Test fun `timer set by hand is not replaced`() {
        assertNull(SleepTimerDefault.minutesToStart(30, 600, false, false))
    }

    @Test fun `end of chapter timer is not replaced`() {
        assertNull(SleepTimerDefault.minutesToStart(30, null, true, false))
    }

    @Test fun `not restarted once applied in this session, e g on an auto advanced chapter`() {
        assertNull(SleepTimerDefault.minutesToStart(30, null, false, true))
    }
}
