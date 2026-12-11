package com.listenai.service.lifecycle

import com.listenai.service.ConsentState

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * not the voice flavor, an endpoint and key compiled in, a switch is on (local override, else the remote value from
 * GET /api/config, else the build default, which is OFF), the user opted in to analytics, AND the user accepted the
 * wording that names the data sent to our own server ([wordingAcked]). Someone who agreed to the older Firebase-only
 * wording is asked again before anything is sent.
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

enum class ConsentPrompt { NONE, ASK, REASK }

object ConsentWording {
    /**
     * ASK: nothing chosen yet (shown with the new wording while the feature is on). REASK: the user said yes under the old
     * Firebase-only wording and the feature has since been switched on, so the new wording must be accepted first.
     * Declining a re-ask turns analytics off entirely; nothing is sent under wording the user did not accept.
     */
    fun prompt(featureOn: Boolean, state: ConsentState, wordingAcked: Boolean): ConsentPrompt = when {
        state == ConsentState.UNSET -> ConsentPrompt.ASK
        featureOn && state == ConsentState.GRANTED && !wordingAcked -> ConsentPrompt.REASK
        else -> ConsentPrompt.NONE
    }
}
