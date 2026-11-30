package com.listenai.service.tts.chain

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/** Where the install token is kept. The Android implementation is [SharedPrefsInstallStore]; tests use a map. */
interface InstallStore {
    fun token(): String?
    fun save(token: String)
    /** Epoch ms before which no new registration is tried (the backend said "not enabled", or the call failed). */
    fun retryNotBefore(): Long
    fun setRetryNotBefore(ms: Long)
}

/**
 * A signed install token from the app's backend (POST /api/install/register), kept on the phone and sent as `X-Install-Token`
 * on the calls that cost the backend money (speech authorize, article extraction). The backend then counts this install on its
 * own instead of lumping it in with everyone behind the same network address. The id inside is chosen and signed by the server;
 * the app never makes one up.
 *
 * Inert until the backend turns it on: the backend answers 404 `not_enabled` until it has a signing secret, and this class then
 * does not ask again for [NOT_ENABLED_BACKOFF_MS]. A failed call waits [FAILURE_BACKOFF_MS]. It never blocks or fails a read:
 * every problem leaves the app exactly as it was (no header, anonymous).
 */
class InstallTokens(
    private val store: InstallStore,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    /** The token to send, or null. Registers first when there is none and a try is allowed. Blocking: call it from an IO thread. */
    fun ensure(http: OkHttpClient, backendBaseUrl: String): String? {
        store.token()?.let { return it }
        if (nowMs() < store.retryNotBefore()) return null
        return try {
            val req = Request.Builder()
                .url("$backendBaseUrl/api/install/register")
                .post("{}".toRequestBody("application/json".toMediaType()))
                .build()
            http.newCall(req).execute().use { resp ->
                when {
                    resp.code == 404 -> { store.setRetryNotBefore(nowMs() + NOT_ENABLED_BACKOFF_MS); null }
                    resp.isSuccessful -> {
                        val t = JSONObject(resp.body?.string().orEmpty()).optString("installToken")
                        if (looksLikeToken(t)) { store.save(t); t } else { store.setRetryNotBefore(nowMs() + FAILURE_BACKOFF_MS); null }
                    }
                    else -> { store.setRetryNotBefore(nowMs() + FAILURE_BACKOFF_MS); null }
                }
            }
        } catch (e: Exception) {
            store.setRetryNotBefore(nowMs() + FAILURE_BACKOFF_MS)
            null
        }
    }

    /** What is already stored, without any network call. */
    fun current(): String? = store.token()

    companion object {
        const val HEADER = "X-Install-Token"
        const val NOT_ENABLED_BACKOFF_MS = 24L * 60 * 60 * 1000
        const val FAILURE_BACKOFF_MS = 15L * 60 * 1000
        private val SHAPE = Regex("^v1\\.[0-9a-f]{32}\\.[0-9a-z]{1,10}\\.[A-Za-z0-9_-]{43}$")
        fun looksLikeToken(t: String) = SHAPE.matches(t)
    }
}

/** SharedPreferences-backed store. Not backed up differently from the rest of the app's preferences. */
class SharedPrefsInstallStore(app: android.content.Context) : InstallStore {
    private val prefs = app.applicationContext.getSharedPreferences("install_token", android.content.Context.MODE_PRIVATE)
    override fun token(): String? = prefs.getString("token", null)?.takeIf { InstallTokens.looksLikeToken(it) }
    override fun save(token: String) { prefs.edit().putString("token", token).apply() }
    override fun retryNotBefore(): Long = prefs.getLong("retry_not_before", 0L)
    override fun setRetryNotBefore(ms: Long) { prefs.edit().putLong("retry_not_before", ms).apply() }
}
