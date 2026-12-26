package com.listenai.service.notification

import com.listenai.service.notification.ContinueListening.Rules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.TimeUnit

class ContinueListeningRulesTest {
    private val day = TimeUnit.DAYS.toMillis(1)

    @Test fun `only full audio paused with more than 2 minutes left qualifies`() {
        assertTrue(Rules.qualifies(fullAudio = true, remainingSec = 121.0, alreadyNotified = false))
        assertFalse(Rules.qualifies(fullAudio = true, remainingSec = 120.0, alreadyNotified = false))
        assertFalse(Rules.qualifies(fullAudio = false, remainingSec = 900.0, alreadyNotified = false))
    }

    @Test fun `at most once per article`() {
        assertFalse(Rules.qualifies(fullAudio = true, remainingSec = 900.0, alreadyNotified = true))
        assertFalse(Rules.shouldPost(true, true, true, alreadyNotified = true, shownTimes = emptyList(), now = 0L))
    }

    @Test fun `minutes left rounds`() {
        assertEquals(2, Rules.minutesLeft(121.0))
        assertEquals(11, Rules.minutesLeft(650.0))
    }

    @Test fun `usual hour is the most common start hour, else the fallback`() {
        assertEquals(21, Rules.usualHour(IntArray(24), 21))
        val h = IntArray(24).also { it[8] = 3; it[20] = 5; it[22] = 1 }
        assertEquals(20, Rules.usualHour(h, 9))
        h[7] = 5
        assertEquals(20, Rules.usualHour(h, 9)) // tie: later hour
    }

    @Test fun `fires tomorrow at the usual hour`() {
        val tz = TimeZone.getTimeZone("America/Los_Angeles")
        val now = Calendar.getInstance(tz).apply { set(2026, Calendar.DECEMBER, 25, 23, 40, 0) }.timeInMillis
        val at = Calendar.getInstance(tz).apply { timeInMillis = Rules.nextFireAt(now, 8, tz) }
        assertEquals(26, at.get(Calendar.DAY_OF_MONTH))
        assertEquals(8, at.get(Calendar.HOUR_OF_DAY))
        assertEquals(0, at.get(Calendar.MINUTE))
    }

    @Test fun `at most 2 a week`() {
        val now = 100 * day
        assertTrue(Rules.shouldPost(true, true, true, false, listOf(now - 2 * day), now))
        assertFalse(Rules.shouldPost(true, true, true, false, listOf(now - 2 * day, now - 3 * day), now))
        assertTrue(Rules.shouldPost(true, true, true, false, listOf(now - 8 * day, now - 3 * day), now))
        assertEquals(listOf(now - 3 * day), Rules.keepRecent(listOf(now - 8 * day, now - 3 * day), now))
    }

    @Test fun `switch, permission and article state all gate the notice`() {
        assertFalse(Rules.shouldPost(switchOn = false, permitted = true, articleAvailable = true, alreadyNotified = false, shownTimes = emptyList(), now = 0L))
        assertFalse(Rules.shouldPost(switchOn = true, permitted = false, articleAvailable = true, alreadyNotified = false, shownTimes = emptyList(), now = 0L))
        assertFalse(Rules.shouldPost(switchOn = true, permitted = true, articleAvailable = false, alreadyNotified = false, shownTimes = emptyList(), now = 0L))
    }
}
