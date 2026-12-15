package com.listenai.service.billing

import com.kreativekoala.paywallkit.manager.PurchaseOutcome
import com.revenuecat.purchases.PurchasesErrorCode

/**
 * RevenueCat's error for a purchase attempt as a [PurchaseOutcome]. [underlying] is RevenueCat's text about Google Play's answer; only the fixed
 * response name in it (such as BILLING_UNAVAILABLE) is used, never the text.
 */
internal fun purchaseOutcome(code: Int, underlying: String?): PurchaseOutcome = when (code) {
    PurchasesErrorCode.PurchaseCancelledError.code -> PurchaseOutcome.Cancelled
    PurchasesErrorCode.PaymentPendingError.code -> PurchaseOutcome.Pending
    PurchasesErrorCode.ProductAlreadyPurchasedError.code -> PurchaseOutcome.AlreadyOwned
    else -> PurchaseOutcome.Error(code, playResponseName(underlying))
}

// Longest names first, so ITEM_ALREADY_OWNED is never read as a shorter one; plain ERROR is too common a word to look for.
private val PLAY_NAMES = (PurchaseOutcome.PLAY_RESPONSES - "error").sortedByDescending { it.length }

private fun playResponseName(underlying: String?): String? {
    val text = underlying?.lowercase() ?: return null
    return PLAY_NAMES.firstOrNull { it in text }
}
