package com.listenai.service.billing

import com.kreativekoala.paywallkit.models.PaywallProduct
import com.revenuecat.purchases.PackageType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FreeLimitTest {
    private val body = """{"error":"FREE_LIMIT_REACHED","code":"free_limit_daily","limit":20,"retryAfterSeconds":3600,"message":"x"}"""

    @Test fun `only the free-limit 402 counts`() {
        assertTrue(FreeLimit.isFreeLimit(402, body))
        assertFalse(FreeLimit.isFreeLimit(429, body))
        assertFalse(FreeLimit.isFreeLimit(402, """{"error":"QUOTA_EXCEEDED","message":"daily"}"""))
        assertFalse(FreeLimit.isFreeLimit(402, """{"error":"Daily budget exceeded"}"""))
        assertFalse(FreeLimit.isFreeLimit(402, "not json"))
        assertFalse(FreeLimit.isFreeLimit(402, ""))
        assertFalse(FreeLimit.isFreeLimit(402, null))
    }

    @Test fun `free-limit Retry-After is honoured up to a day`() {
        assertEquals(600_000L, FreeLimit.retryAfterMs("600"))
        assertEquals(86_400_000L, FreeLimit.retryAfterMs("86400"))
        assertNull(FreeLimit.retryAfterMs("86401"))
        assertNull(FreeLimit.retryAfterMs("0"))
        assertNull(FreeLimit.retryAfterMs("soon"))
        assertNull(FreeLimit.retryAfterMs(null))
    }

    @Test fun `days are UTC days`() {
        assertEquals("1970-01-01", FreeLimit.utcDay(0))
        assertEquals("1970-01-01", FreeLimit.utcDay(86_400_000L - 1))
        assertEquals("1970-01-02", FreeLimit.utcDay(86_400_000L))
    }

    @Test fun `at most once per UTC day and never for Pro`() {
        val t = 1_765_000_000_000L
        val today = FreeLimit.utcDay(t)
        assertTrue(FreeLimit.shouldShow(isPremium = false, lastShownDay = null, nowMs = t))
        assertFalse(FreeLimit.shouldShow(isPremium = false, lastShownDay = today, nowMs = t))
        assertTrue(FreeLimit.shouldShow(isPremium = false, lastShownDay = today, nowMs = t + 86_400_000L))
        assertFalse(FreeLimit.shouldShow(isPremium = true, lastShownDay = null, nowMs = t))
    }

    @Test fun `weekly is never offered, monthly and yearly are`() {
        assertNull(PaywallPackages.periodOf(PackageType.WEEKLY))
        assertEquals(PaywallProduct.Period.MONTHLY, PaywallPackages.periodOf(PackageType.MONTHLY))
        assertEquals(PaywallProduct.Period.YEARLY, PaywallPackages.periodOf(PackageType.ANNUAL))
        // PaywallKit cannot label 3- or 6-month periods, so they are left out rather than mislabelled as monthly.
        assertNull(PaywallPackages.periodOf(PackageType.THREE_MONTH))
        assertNull(PaywallPackages.periodOf(PackageType.SIX_MONTH))
    }
}
