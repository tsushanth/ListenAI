package com.listenai.service.billing

import android.content.Context
import com.kreativekoala.paywallkit.models.PaywallProduct
import com.revenuecat.purchases.PackageType
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset

/**
 * The free daily limit on the cloud voice. ReadAloud is free; the paywall appears only when the server says a free user has
 * used up today's cloud-voice sessions: `POST /api/realtime-tts/authorize` answers 402 with
 * `{"error":"FREE_LIMIT_REACHED","code":"free_limit_daily",...}`. Reading itself carries on with the phone's own voice
 * (the speech chain falls back on any 402), so the paywall is an offer, never a wall.
 *
 * Pro users send [PRO_HEADER] on that request and the server skips the free limit (its cost caps still apply).
 */
object FreeLimit {
    const val PRO_HEADER = "X-ReadAloud-Pro"
    /** Sent on every authorize: this build understands FREE_LIMIT_REACHED. The server enforces the free limit only when it is present. */
    const val CAPABILITY_HEADER = "X-ReadAloud-Free-Limit"
    const val ERROR = "FREE_LIMIT_REACHED"

    /** True only for the free-limit 402; other 402s (the server's cost caps) keep their old meaning and show no paywall. */
    fun isFreeLimit(status: Int, body: String?): Boolean {
        if (status != 402 || body.isNullOrBlank()) return false
        return try {
            JSONObject(body).optString("error") == ERROR
        } catch (_: Exception) {
            false
        }
    }

    /** How long to leave the ReadAloud voice alone after a free-limit answer: Retry-After (up to a day), else null (the chain's default). */
    fun retryAfterMs(header: String?): Long? = header?.trim()?.toLongOrNull()?.takeIf { it in 1..86_400 }?.times(1000)

    /** The UTC day ("2026-12-16") of [nowMs]; the server's limit resets at 00:00 UTC, so the paywall's once-a-day does too. */
    fun utcDay(nowMs: Long): String = Instant.ofEpochMilli(nowMs).atOffset(ZoneOffset.UTC).toLocalDate().toString()

    /** At most once per UTC day, never for Pro users. */
    fun shouldShow(isPremium: Boolean, lastShownDay: String?, nowMs: Long): Boolean =
        !isPremium && lastShownDay != utcDay(nowMs)

    private val _hits = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    /** Emits when the server reported a free-limit hit; MainActivity decides (via [shouldShow]) whether to show the paywall. */
    val hits: SharedFlow<Unit> = _hits.asSharedFlow()

    fun report() {
        _hits.tryEmit(Unit)
    }

    private const val PREFS = "free_limit"
    private const val KEY_LAST_SHOWN_DAY = "last_shown_day"

    fun lastShownDay(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_LAST_SHOWN_DAY, null)

    fun markShown(context: Context, nowMs: Long = System.currentTimeMillis()) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_LAST_SHOWN_DAY, utcDay(nowMs)).apply()
    }
}

/**
 * Which store packages the paywall may offer. Weekly is never offered. PaywallKit can only label monthly, yearly and
 * lifetime periods, so 3- and 6-month packages are left out rather than shown under a wrong period.
 */
object PaywallPackages {
    fun periodOf(type: PackageType): PaywallProduct.Period? = when (type) {
        PackageType.MONTHLY -> PaywallProduct.Period.MONTHLY
        PackageType.ANNUAL -> PaywallProduct.Period.YEARLY
        PackageType.LIFETIME -> PaywallProduct.Period.LIFETIME
        else -> null // WEEKLY, TWO_MONTH, THREE_MONTH, SIX_MONTH, CUSTOM, UNKNOWN
    }
}
