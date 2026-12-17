package com.listenai.service

/**
 * What the paywall screen shows while the store products load. The products come from one request that is not retried by itself,
 * so with no network (or a store that has not got the products) they never arrive: after [TIMEOUT_MS] the screen says so and
 * offers Retry and Close instead of spinning for ever.
 */
object PaywallLoad {
    const val TIMEOUT_MS = 9_000L

    enum class Phase { LOADING, FAILED, READY }

    fun phase(hasProducts: Boolean, waitedMs: Long): Phase = when {
        hasProducts -> Phase.READY
        waitedMs >= TIMEOUT_MS -> Phase.FAILED
        else -> Phase.LOADING
    }
}
