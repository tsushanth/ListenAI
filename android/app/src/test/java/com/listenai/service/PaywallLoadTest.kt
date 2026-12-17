package com.listenai.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PaywallLoadTest {
    @Test fun `spinner until the timeout, then the failure screen, and products win at any time`() {
        assertEquals(PaywallLoad.Phase.LOADING, PaywallLoad.phase(hasProducts = false, waitedMs = 0))
        assertEquals(PaywallLoad.Phase.LOADING, PaywallLoad.phase(false, PaywallLoad.TIMEOUT_MS - 1))
        assertEquals(PaywallLoad.Phase.FAILED, PaywallLoad.phase(false, PaywallLoad.TIMEOUT_MS))
        assertEquals(PaywallLoad.Phase.READY, PaywallLoad.phase(true, 0))
        assertEquals(PaywallLoad.Phase.READY, PaywallLoad.phase(true, PaywallLoad.TIMEOUT_MS * 5))
    }

    @Test fun `the timeout is 8 to 10 seconds`() {
        assertTrue(PaywallLoad.TIMEOUT_MS in 8_000..10_000)
    }
}
