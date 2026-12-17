package com.listenai.service.billing

import com.kreativekoala.paywallkit.manager.PurchaseOutcome
import com.revenuecat.purchases.PurchasesErrorCode
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PurchaseOutcomesTest {

    private fun event(code: PurchasesErrorCode, underlying: String? = null) = purchaseOutcome(code.code, underlying).eventName(winback = false)

    @Test fun `cancelled, pending and already owned have their own names`() {
        assertEquals("purchase_cancelled", event(PurchasesErrorCode.PurchaseCancelledError))
        assertEquals("purchase_pending", event(PurchasesErrorCode.PaymentPendingError))
        assertEquals("purchase_already_owned", event(PurchasesErrorCode.ProductAlreadyPurchasedError))
    }

    @Test fun `every other error carries its code and Google Play's response name`() {
        assertEquals("purchase_error_3_billing_unavailable", event(PurchasesErrorCode.PurchaseNotAllowedError, "Billing is not available. DebugMessage: x. ErrorCode: BILLING_UNAVAILABLE."))
        assertEquals("purchase_error_5_item_unavailable", event(PurchasesErrorCode.ProductNotAvailableForPurchaseError, "ErrorCode: ITEM_UNAVAILABLE."))
        assertEquals("purchase_error_10", event(PurchasesErrorCode.NetworkError))
    }

    @Test fun `text from the store is never sent`() {
        assertEquals("purchase_error_2", event(PurchasesErrorCode.StoreProblemError, "Error for someone@example.com order GPA.1234"))
    }

    @Test fun `every error code gives a name the server accepts`() {
        val accepted = Regex("purchase_(cancelled|pending|already_owned)|purchase_error_\\d{1,3}(_[a-z]+(_[a-z]+){0,3})?")
        PurchasesErrorCode.values().forEach { c ->
            (PurchaseOutcome.PLAY_RESPONSES + null).forEach { r -> assertTrue("$c $r", accepted.matches(event(c, r?.uppercase()))) }
        }
    }

    @Test fun `every paywall reports the store's answer`() {
        val src = File("src/main/java/com/listenai")
        val paywalls = src.walkTopDown().filter { it.extension == "kt" && Regex("\\bPaywallView\\(").containsMatchIn(it.readText()) }.toList()
        // One shared paywall (ReadAloudPaywall in SubscriptionScreen.kt) serves Settings and the free-limit offer.
        assertEquals(1, paywalls.size)
        paywalls.forEach {
            assertTrue(it.name, "purchaseFromPaywall(" in it.readText())
            assertFalse(it.name, Regex("revenueCatManager\\.purchase\\(").containsMatchIn(it.readText()))
        }
        assertTrue("hostReportsPurchaseResult = true" in File(src, "ListenAIApplication.kt").readText())
    }
}
