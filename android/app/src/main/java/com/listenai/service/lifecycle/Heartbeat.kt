package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.HttpClient
import com.kreativekoala.usersignal.UrlConnectionHttpClient
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset

/** Device facts attached to the heartbeat. Country is the phone's locale region, not a location. */
data class DeviceFacts(
    val appVersion: String,
    val versionCode: Int,
    val osSdk: Int,
    val model: String,
    val country: String?,
    val lang: String?,
    /** UTC epoch day of PackageInfo.firstInstallTime, or null. Day precision only. */
    val installedDay: Long?,
    /** How the person agreed: [ConsentBasis.ALLOW] or [ConsentBasis.NOTICE]. */
    val basis: String = ConsentBasis.ALLOW,
    /** RatingKit DeviceTags (robot filtering, owner 2026-12-25): sent as top-level keys the body does not already have. */
    val tags: Map<String, Any?> = emptyMap(),
)

object HeartbeatPayload {
    const val APP = "readaloud"
    /** The body of POST {base}/v1/heartbeat. Short keys, fixed vocabulary, under 400 bytes. */
    fun build(state: LifecycleState, facts: DeviceFacts): String {
        val o = JSONObject()
            .put("app", APP).put("iid", state.installId)
            .put("ver", facts.appVersion).put("vc", facts.versionCode).put("os", facts.osSdk)
            .put("model", facts.model.take(48)).put("sessions", state.sessions).put("basis", facts.basis.take(24))
        facts.country?.takeIf { it.length == 2 }?.let { o.put("country", it.uppercase()) }
        facts.lang?.takeIf { it.length in 2..3 }?.let { o.put("lang", it.lowercase()) }
        facts.installedDay?.let { o.put("installed_day", Instant.ofEpochSecond(it * 86_400L).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
        state.lastScreen?.let { o.put("last_screen", it) }
        state.lastError?.let { o.put("last_error", it) }
        for ((k, v) in facts.tags) if (!o.has(k)) o.put(k, v ?: org.json.JSONObject.NULL)
        return o.toString()
    }
}

/** DELETED: the server says this install id was deleted (HTTP 410). The caller switches capture off on the device. */
enum class SendOutcome { SENT, RETRY_LATER, DELETED }

/**
 * POST {baseUrl}/v1/heartbeat with X-Report-Key. Never throws. 2xx = sent; everything else (network, 4xx, 5xx) = try again
 * after the recorder's back-off, so a rejected key or a down server never turns into a request loop.
 */
class HeartbeatSender(
    baseUrl: String,
    private val appKey: String,
    private val client: HttpClient = UrlConnectionHttpClient,
) {
    private val url: String? = validUrl(baseUrl)

    val configured: Boolean get() = url != null && appKey.isNotBlank()

    fun send(body: String): SendOutcome {
        val u = url ?: return SendOutcome.RETRY_LATER
        if (appKey.isBlank()) return SendOutcome.RETRY_LATER
        return try {
            val r = client.post(u, mapOf("Content-Type" to "application/json; charset=utf-8", "X-Report-Key" to appKey), body.toByteArray(Charsets.UTF_8), 8_000, 8_000)
            if (r.code in 200..299) SendOutcome.SENT else if (r.code == 410) SendOutcome.DELETED else SendOutcome.RETRY_LATER
        } catch (e: IOException) {
            SendOutcome.RETRY_LATER
        } catch (e: RuntimeException) {
            SendOutcome.RETRY_LATER
        }
    }

    companion object {
        /** https only (http for localhost tests). */
        fun validUrl(base: String, path: String = "/v1/heartbeat"): String? {
            val b = base.trim().trimEnd('/')
            if (b.isEmpty()) return null
            val uri = try { URI(b) } catch (e: Exception) { return null }
            val host = uri.host ?: return null
            val local = host == "localhost" || host == "127.0.0.1"
            if (uri.scheme != "https" && !(uri.scheme == "http" && local)) return null
            return "$b$path"
        }
    }
}
