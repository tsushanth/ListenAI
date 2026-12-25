package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.FormFamily
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Owner 2026-12-25: exit-question counts are sent without the usage-statistics opt-in (id-free counters, exit family only). */
class ExitCountersTest {
    private fun counts(family: FormFamily = FormFamily.EXIT, debug: Boolean = false, voice: Boolean = false, featureOn: Boolean = true,
                       usageStatsOn: Boolean = false, optedOut: Boolean = false) =
        ExitCounters.counts(family, debug, voice, featureOn, usageStatsOn, optedOut)

    @Test fun `exit counts go without the usage statistics opt-in`() = assertTrue(counts())

    @Test fun `with the opt-in the kit counts them, so nothing is sent twice`() = assertFalse(counts(usageStatsOn = true))

    @Test fun `other families stay behind the opt-in`() {
        FormFamily.values().filter { it != FormFamily.EXIT }.forEach { assertFalse(it.name, counts(family = it)) }
    }

    @Test fun `nothing from debug, the voice flavor, with the switch off or after dont ask again`() {
        assertFalse(counts(debug = true)); assertFalse(counts(voice = true)); assertFalse(counts(featureOn = false)); assertFalse(counts(optedOut = true))
    }

    @Test fun `wired as the kit event listener`() {
        val s = File("src/main/java/com/listenai/service/lifecycle/FeedbackPrompts.kt").readText()
        assertTrue(s.contains("engine.setEventListener { ev -> ExitCounters.onEvent(ev) { engine.isOptedOut() } }"))
    }
}
