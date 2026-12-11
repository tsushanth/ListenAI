package com.listenai.service.lifecycle

/**
 * The single place that decides whether any lifecycle code may run or send. Everything must hold:
 * not the voice flavor, an endpoint and key compiled in, the user opted in to analytics, and a switch is on
 * (local override, else the remote value from GET /api/config, else the build default, which is OFF).
 */
object LifecycleGate {
    fun active(
        voiceFlavor: Boolean,
        baseUrl: String,
        appKey: String,
        consentGranted: Boolean,
        override: Boolean?,
        remote: Boolean?,
        buildDefault: Boolean,
    ): Boolean {
        if (voiceFlavor) return false
        if (HeartbeatSender.validUrl(baseUrl) == null || appKey.isBlank()) return false
        if (!consentGranted) return false
        return override ?: remote ?: buildDefault
    }

    /** `{"lifecycle":{"enabled":true}}` from GET /api/config. Absent or non-boolean gives null (= the build default). */
    fun parseRemote(json: String): Boolean? {
        val body = Regex("\"lifecycle\"\\s*:\\s*\\{([^}]*)\\}").find(json)?.groupValues?.get(1) ?: return null
        return Regex("\"enabled\"\\s*:\\s*(true|false)").find(body)?.groupValues?.get(1)?.let { it == "true" }
    }
}
