package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.HttpClient
import com.kreativekoala.usersignal.UrlConnectionHttpClient
import org.json.JSONObject
import java.io.IOException

/** DELETED only when the server confirmed (2xx). Anything else is FAILED and nothing on the phone changes. */
enum class DeleteOutcome { DELETED, FAILED }

/**
 * POST {baseUrl}/v1/delete  {"app","iid"} with X-Report-Key. The server removes every row for that install id (idempotent: a repeat
 * call also answers 200) and refuses the id afterwards. Never throws.
 */
class DataDeleter(
    baseUrl: String,
    private val appKey: String,
    private val client: HttpClient = UrlConnectionHttpClient,
) {
    private val url: String? = HeartbeatSender.validUrl(baseUrl, "/v1/delete")

    fun delete(app: String, installId: String): DeleteOutcome {
        val u = url ?: return DeleteOutcome.FAILED
        if (appKey.isBlank() || installId.isBlank()) return DeleteOutcome.FAILED
        val body = JSONObject().put("app", app).put("iid", installId).toString()
        return try {
            val r = client.post(u, mapOf("Content-Type" to "application/json; charset=utf-8", "X-Report-Key" to appKey), body.toByteArray(Charsets.UTF_8), 8_000, 8_000)
            if (r.code in 200..299) DeleteOutcome.DELETED else DeleteOutcome.FAILED
        } catch (e: IOException) {
            DeleteOutcome.FAILED
        } catch (e: RuntimeException) {
            DeleteOutcome.FAILED
        }
    }
}

/** The decisions around deleting, with no Android in them so they are unit tested on the JVM. */
object LifecycleDeletion {
    /** Not active (feature off, consent off, no id) means there is nothing to delete: FAILED and no request. Capture stops only after the server confirms. */
    fun deleteMyData(active: Boolean, installId: String?, deleter: DataDeleter, stopCapture: () -> Unit): DeleteOutcome {
        if (!active || installId.isNullOrBlank()) return DeleteOutcome.FAILED
        val out = deleter.delete(HeartbeatPayload.APP, installId)
        if (out == DeleteOutcome.DELETED) stopCapture()
        return out
    }

    /** SENT and RETRY_LATER update the recorder's back-off; DELETED (HTTP 410) means the server holds nothing for this id and wants no more: stop capture. */
    fun afterHeartbeat(outcome: SendOutcome, recorder: LifecycleRecorder, nowMs: Long, stopCapture: () -> Unit) {
        when (outcome) {
            SendOutcome.SENT -> recorder.markHeartbeatSent(nowMs)
            SendOutcome.RETRY_LATER -> recorder.markHeartbeatFailed(nowMs)
            SendOutcome.DELETED -> stopCapture()
        }
    }
}
