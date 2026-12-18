package com.listenai.service.billing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

class PaywallTrialTest {
    @Test fun `trial days come from the offer's free phase`() {
        // Play Developer API, 2026-12-18: yearly free-trial-7d is P7D; monthly, quarterly, semiannual and weekly are P3D.
        assertEquals(7, PaywallTrial.days("DAY", 7))
        assertEquals(3, PaywallTrial.days("DAY", 3))
        assertEquals(7, PaywallTrial.days("WEEK", 1))
    }

    @Test fun `months, years and empty periods give no day count`() {
        assertNull(PaywallTrial.days("MONTH", 1))
        assertNull(PaywallTrial.days("YEAR", 1))
        assertNull(PaywallTrial.days("DAY", 0))
    }

    private fun mainSources(): List<File> {
        val root = listOf(File("src/main/java"), File("app/src/main/java")).first { it.exists() }
        return root.walkTopDown().filter { it.extension == "kt" }.toList()
    }

    @Test fun `the paywall never states a hard-coded trial length`() {
        // e.g. `trialDays = if (pkg.hasFreeTrial) 3 else null`: any number literal on a trialDays assignment.
        val literal = Regex("""\btrialDays\s*=.*\b\d+\b""")
        val offenders = mainSources().filter { f -> f.readLines().any { literal.containsMatchIn(it) } }
        assertEquals(emptyList<String>(), offenders.map { it.name })
    }

    @Test fun `no Play redeem link carries an offer id as a code`() {
        // An offer id is not a promo code: play.google.com/redeem?code=<offer id> only shows an error.
        val offenders = mainSources().filter { f -> f.readText().contains("play.google.com/redeem?code=") }
        assertEquals(emptyList<String>(), offenders.map { it.name })
    }
}
