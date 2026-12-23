package com.listenai.service.lifecycle

import com.listenai.service.ConsentState

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * not the voice flavor, an endpoint and key compiled in, a switch is on (local override, else the remote value from
 * GET /api/config, else the build default, which is OFF), the user opted in to analytics, AND the user accepted the
 * wording or notice that names the data sent to our own server ([wordingAcked], already checked against the region by the
 * caller, see [ConsentBasis.satisfied]). Someone who agreed to the older Firebase-only wording is asked again (Allow step regions)
 * or shown the notice (elsewhere) before anything is sent.
 */
object LifecycleGate {
    /** The switch part only: would the feature run if the user had agreed? Decides which consent wording is shown. */
    fun featureOn(
        voiceFlavor: Boolean,
        baseUrl: String,
        appKey: String,
        override: Boolean?,
        remote: Boolean?,
        buildDefault: Boolean,
    ): Boolean {
        if (voiceFlavor) return false
        if (HeartbeatSender.validUrl(baseUrl) == null || appKey.isBlank()) return false
        return override ?: remote ?: buildDefault
    }

    fun active(
        voiceFlavor: Boolean,
        baseUrl: String,
        appKey: String,
        consentGranted: Boolean,
        wordingAcked: Boolean,
        override: Boolean?,
        remote: Boolean?,
        buildDefault: Boolean,
    ): Boolean = featureOn(voiceFlavor, baseUrl, appKey, override, remote, buildDefault) && consentGranted && wordingAcked

    /** `{"lifecycle":{"enabled":true}}` from GET /api/config. Absent or non-boolean gives null (= the build default). */
    fun parseRemote(json: String): Boolean? {
        val body = Regex("\"lifecycle\"\\s*:\\s*\\{([^}]*)\\}").find(json)?.groupValues?.get(1) ?: return null
        return Regex("\"enabled\"\\s*:\\s*(true|false)").find(body)?.groupValues?.get(1)?.let { it == "true" }
    }
}

enum class ConsentPrompt { NONE, ASK, REASK, NOTICE }

/** How the person agreed to the daily usage record. Stored as a short string; unknown values count as "not acked". */
object ConsentBasis {
    /** They tapped Allow (or switched the Settings toggle on). Valid everywhere. */
    const val ALLOW = "allow"
    /** They were shown the one-time notice (notice-only regions). Valid only where no Allow step is required. */
    const val NOTICE = "notice"

    /** Whether the stored basis still counts for this phone's region. A notice never counts where an Allow step is required (fail closed). */
    fun satisfied(basis: String?, needsAllow: Boolean): Boolean = basis == ALLOW || (basis == NOTICE && !needsAllow)
}

/**
 * Where an explicit Allow step is kept (owner decision 2026-12-12): EU, EEA, UK and Switzerland, and anything unknown.
 * Everywhere else a one-time notice plus the Settings switch is enough. Fails closed: no usable country signal = Allow step,
 * and one signal in a listed country is enough (the phone's language region, SIM country, network country).
 */
object ConsentRegion {
    private val ALLOW_STEP: Set<String> = setOf(
        // EU 27
        "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
        // EEA
        "IS", "LI", "NO",
        // UK and Switzerland, plus the crown dependencies and Gibraltar (UK rules apply)
        "GB", "CH", "GI", "GG", "JE", "IM",
        // EU overseas territories and the Aland islands, which carry an EU country's rules
        "GP", "MQ", "GF", "RE", "YT", "MF", "AX",
    )

    fun needsAllow(signals: List<String?>): Boolean {
        val codes = signals.mapNotNull { it?.trim()?.uppercase()?.takeIf { c -> c.length == 2 && c.all { ch -> ch in 'A'..'Z' } } }
        if (codes.isEmpty()) return true
        return codes.any { it in ALLOW_STEP }
    }
}

/**
 * What the one-time notice does (notice-only regions). Owner decision 2026-12-23, version 2.15.11 (124): showing the notice
 * changes nothing and sends nothing. Until the person taps OK or "Turn off", the choice stays pending: no heartbeat, no
 * Firebase event, no counter. Before 2.15.11 the notice switched capture on the moment it appeared.
 */
object NoticeChoice {
    /** OK: capture starts now, the same as a notice shown before 2.15.11 that was left on. */
    fun accept(manager: com.listenai.service.AnalyticsConsentManager, acknowledgeNotice: () -> Unit) {
        if (!manager.isGranted) manager.setGranted(true)
        acknowledgeNotice()
    }

    /** "Turn off": the same as declining, nothing is sent. */
    fun turnOff(manager: com.listenai.service.AnalyticsConsentManager) = manager.setGranted(false)
}

object ConsentWording {
    /**
     * Flag off: exactly today's behaviour (ASK while unset, nothing else).
     * Flag on: a decline is respected everywhere. Where an Allow step is required, ASK while unset and REASK for an earlier
     * yes whose wording was not accepted for this region. Elsewhere the one-time NOTICE replaces both (the capture then starts,
     * on by default, with the Settings switch to turn it off).
     */
    fun prompt(featureOn: Boolean, state: ConsentState, wordingOk: Boolean, needsAllow: Boolean = true): ConsentPrompt = when {
        !featureOn -> if (state == ConsentState.UNSET) ConsentPrompt.ASK else ConsentPrompt.NONE
        state == ConsentState.DECLINED -> ConsentPrompt.NONE
        state == ConsentState.UNSET -> if (needsAllow) ConsentPrompt.ASK else ConsentPrompt.NOTICE
        wordingOk -> ConsentPrompt.NONE
        needsAllow -> ConsentPrompt.REASK
        else -> ConsentPrompt.NOTICE
    }
}
