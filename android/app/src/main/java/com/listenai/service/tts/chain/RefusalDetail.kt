package com.listenai.service.tts.chain

import org.json.JSONObject

/**
 * Why the ReadAloud API refused or failed a cloud-voice request, as a short code for analytics (the `detail` of `tts_fallback`):
 * `<status>_<server error code>` such as `402_free_limit_reached`, `429_rate_limited`, `502_realtime_tts_gateway_unreachable`,
 * or the exception class for a connection problem (`io_sockettimeoutexception`). Only the server's own `error` field and class
 * names are used, never the response text or a URL, cleaned to [a-z0-9_] and at most [MAX] characters.
 */
object RefusalDetail {
    const val MAX = 40

    fun fromHttp(status: Int, body: String?): String {
        val code = runCatching { JSONObject(body.orEmpty()).optString("error") }.getOrNull().orEmpty()
        return clean(if (code.isBlank()) "$status" else "${status}_$code")
    }

    fun fromThrowable(t: Throwable): String = clean("io_${t.javaClass.simpleName}")

    fun fromWs(kind: String, code: Int? = null): String = clean(if (code != null) "${kind}_$code" else kind)

    fun clean(raw: String): String =
        raw.lowercase().replace(Regex("[^a-z0-9]+"), "_").trim('_').take(MAX).trimEnd('_')
}

/** The same failure with a [RefusalDetail] code attached (keeps reason, retry hint, message and cause). */
fun SourceFailure.withDetail(detail: String?): SourceFailure = SourceFailure(reason, retryAfterMs, message, cause, detail)
