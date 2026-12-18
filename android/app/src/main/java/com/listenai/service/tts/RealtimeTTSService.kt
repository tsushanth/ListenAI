package com.listenai.service.tts

import com.listenai.R
import android.content.Context
import com.listenai.ListenAIApplication
import com.listenai.data.models.VoicePreset
import com.listenai.data.models.VoiceProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * TTS backend that talks to the realtime-tts platform (api.readaloudai.org) instead of
 * listenai-backend.fly.dev's Chatterbox/Kokoro job queue.
 *
 * This is a "shim", not a true streaming integration: the real gateway protocol is a
 * WebSocket that streams raw PCM16/24kHz chunks as they're synthesized (sub-second
 * time-to-first-byte on Piper), but this class waits for every chunk before returning,
 * builds one WAV file, and hands it back through the exact same synchronous
 * "file on disk" contract CloudTTSService already fulfills - so PlayerScreen,
 * AudioPlaybackService, and everything downstream of TTSService needs zero changes.
 * A follow-up that actually plays audio as it streams in (for the real latency win)
 * would replace this with a proper incremental-playback pipeline; that's future work,
 * not part of this migration.
 *
 * Auth: synthesis itself still goes straight to the realtime-tts gateway's WebSocket (that
 * protocol needs no platform key, only the short-lived token `authorize()` hands back), but
 * `authorize()` no longer talks to the gateway directly. It goes through ReadAloudAI's own
 * backend (POST /api/realtime-tts/authorize on listenai-backend.fly.dev), which holds the real
 * platform API key server-side and forwards the authorize call on the app's behalf - mirroring
 * how CloudTTSService already relies on listenai-backend.fly.dev to hold provider credentials
 * for the old Chatterbox path. The app never sees a raw platform API key.
 *
 * Voice selection: each built-in voice is mapped to a real Piper catalog voice via
 * PiperVoiceMapping, so the voice the user picked is the voice that gets synthesized.
 */
class RealtimeTTSService(
    private val context: Context,
    // Overridable only for tests (see RealtimeTTSServiceTest), which point these at a local
    // MockWebServer instead of the real backend/gateway. Production call sites (TTSService.kt)
    // use the defaults, which reuse the real hosts below.
    private val backendBaseUrl: String = DEFAULT_BACKEND_BASE_URL,
    private val gatewayBaseUrl: String = GATEWAY_BASE_URL,
    // The same random per-install id the speech source chain sends (chain/InstallId.kt, same file), so the backend's daily
    // listening totals can tell installs apart on this older path too. Null = none (tests).
    private val installId: () -> String? = { InstallIds.forContext(context) },
    // The signed-in account's token (chain/AccountToken.kt), or null: the anonymous bearer as before.
    private val accountToken: () -> String? = { com.listenai.service.tts.chain.AccountToken.current() },
) : TTSService {

    companion object {
        private const val TAG = "RealtimeTTSService"

        /** `X-Install-Id` when there is a valid id, else nothing (the call goes as before). */
        internal fun installIdHeaders(id: String?): List<Pair<String, String>> =
            if (id != null && com.listenai.service.tts.chain.InstallId.valid(id)) listOf(com.listenai.service.tts.chain.InstallId.HEADER to id) else emptyList()

        // Reuses ListenAIApplication.BACKEND_URL (same module, public companion const - already the
        // mechanism CloudTTSService/AuthService/etc. rely on) rather than duplicating the literal
        // again; see ListenAIApplication.kt.
        private val DEFAULT_BACKEND_BASE_URL = ListenAIApplication.BACKEND_URL

        private const val GATEWAY_BASE_URL = "https://api.readaloudai.org"
        private const val SAMPLE_RATE = 24000

        /**
         * How long the optional alignment worker gets to send its first message before we give up on word timings and use
         * the normal Piper worker. The alignment worker scales to zero; a cold start takes 20+ seconds and Fly's proxy
         * holds the request for a stopped machine for about 35 s, which must never be the user's wait for audio.
         * (Connecting still wakes the machine, so a later read usually finds it warm.)
         */
        internal const val ALIGNMENT_FIRST_MESSAGE_TIMEOUT_MS = 7_000L
        private const val CHANNELS = 1
        private const val BITS_PER_SAMPLE = 16
    }

    override val provider = VoiceProvider.SELF_HOSTED
    override val maxTextLength = 5000
    override val supportsStreaming = false
    override val supportsSSML = false

    private val activeTasks = mutableMapOf<UUID, Boolean>()

    /** One daemon thread for the alignment first-message watchdog. */
    private val alignmentWatchdog: java.util.concurrent.ScheduledExecutorService =
        java.util.concurrent.Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "tts-align-watchdog").apply { isDaemon = true } }

    private val httpClient = OkHttpClient.Builder()
        .addInterceptor(com.listenai.FailureReporterInterceptor())
        .addInterceptor(com.listenai.data.remote.AcceptLanguageInterceptor())
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    /**
     * Real synthesis needs BOTH hops to be up: the backend-proxy's /api/realtime-tts/authorize
     * (listenai-backend, which mints the session token) and the realtime-tts gateway itself
     * (api.readaloudai.org, which actually streams audio over the authorized WebSocket).
     *
     * Previously this only probed the gateway's /health, which is why an undeployed/broken
     * backend-proxy route surfaced as a confusing 404 mid-synthesis (after the user tapped play)
     * instead of a clean "service unavailable" signal shown up front. Checking both here means a
     * broken backend-proxy now shows up as unavailable before the user ever taps play.
     */
    override suspend fun isAvailable(): Boolean = withContext(Dispatchers.IO) {
        try {
            coroutineScope {
                val backendUp = async { probeHealth("$backendBaseUrl/health") }
                val gatewayUp = async { probeHealth("$gatewayBaseUrl/health") }
                backendUp.await() && gatewayUp.await()
            }
        } catch (e: Exception) {
            false
        }
    }

    private fun probeHealth(url: String): Boolean {
        return try {
            val request = Request.Builder().url(url).get().build()
            httpClient.newCall(request).execute().use { it.isSuccessful }
        } catch (e: Exception) {
            false
        }
    }

    override suspend fun synthesize(
        text: String,
        voice: VoicePreset,
        options: SynthesisOptions
    ): SynthesisResult {
        val section = TextSection(
            index = 0,
            type = SectionType.PARAGRAPH,
            text = text,
            characterRange = 0 until text.length
        )
        return synthesize(listOf(section), voice, options) {}
    }

    override suspend fun synthesize(
        sections: List<TextSection>,
        voice: VoicePreset,
        options: SynthesisOptions,
        onProgress: (SynthesisProgress) -> Unit
    ): SynthesisResult = withContext(Dispatchers.IO) {
        val totalText = sections.joinToString(" ") { it.text }

        if (totalText.isEmpty()) throw TTSError.TextEmpty
        if (totalText.length > maxTextLength) throw TTSError.TextTooLong(totalText.length, maxTextLength)

        val taskId = UUID.randomUUID()
        val startTime = System.currentTimeMillis()
        activeTasks[taskId] = false

        try {
            onProgress(
                SynthesisProgress.INITIAL.copy(
                    statusMessage = context.getString(R.string.tts_status_authorizing),
                    totalSections = sections.size,
                    totalCharacters = totalText.length
                )
            )

            // Ask for word timings; the alignment worker is optional, so a failure there falls back to the plain Piper worker.
            val auth = authorize(alignment = true)

            onProgress(
                SynthesisProgress.INITIAL.copy(
                    overallProgress = 0.1f,
                    statusMessage = context.getString(R.string.player_generating_audio),
                    totalSections = sections.size,
                    totalCharacters = totalText.length
                )
            )

            val streamed = try {
                synthesizeOverWebSocket(auth, totalText, voice, options, taskId)
            } catch (e: TTSError.NetworkError) {
                if (!auth.alignment) throw e
                android.util.Log.w("RealtimeTTSService", "alignment worker failed (${e.message}); retrying without word timings")
                synthesizeOverWebSocket(authorize(alignment = false), totalText, voice, options, taskId)
            } catch (e: TTSError.ApiError) {
                if (!auth.alignment) throw e
                android.util.Log.w("RealtimeTTSService", "alignment worker rejected the request (${e.message}); retrying without word timings")
                synthesizeOverWebSocket(authorize(alignment = false), totalText, voice, options, taskId)
            }

            onProgress(
                SynthesisProgress(
                    overallProgress = 1.0f,
                    currentSectionIndex = sections.size - 1,
                    sectionsCompleted = sections.size,
                    totalSections = sections.size,
                    estimatedTimeRemaining = 0.0,
                    statusMessage = context.getString(R.string.tts_status_complete),
                    charactersProcessed = totalText.length,
                    totalCharacters = totalText.length
                )
            )

            buildResult(streamed.pcm, sections, totalText, voice, startTime, streamed.timings?.build(totalText))
        } finally {
            activeTasks.remove(taskId)
        }
    }

    private data class AuthResponse(val token: String, val wsUrl: String, val alignment: Boolean = false)

    /** PCM plus, when the alignment worker was used, the word timings collected from its chunk_meta messages. */
    private class StreamedAudio(val pcm: ByteArray, val timings: WordTimings.Collector?)

    private fun authorize(alignment: Boolean = false): AuthResponse {
        val body = JSONObject().apply {
            put("engine", "piper")
            if (alignment) put("alignment", true)
        }
        val request = Request.Builder()
            .url("$backendBaseUrl/api/realtime-tts/authorize")
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .addHeader("Content-Type", "application/json")
            // Same auth CloudTTSService's requests to listenai-backend already send
            // (empty bearer token - backend defaults to pro user).
            .addHeader("Authorization", com.listenai.service.tts.chain.AccountToken.bearer(runCatching(accountToken).getOrNull()))
            .apply { for ((name, value) in installIdHeaders(runCatching(installId).getOrNull())) addHeader(name, value) }
            .build()

        httpClient.newCall(request).execute().use { response ->
            val responseBody = response.body?.string() ?: ""
            if (!response.isSuccessful) handleErrorResponse(response.code, responseBody)
            val json = JSONObject(responseBody)
            return AuthResponse(token = json.getString("token"), wsUrl = json.getString("url"), alignment = alignment && json.optBoolean("alignment", false))
        }
    }

    private suspend fun synthesizeOverWebSocket(
        auth: AuthResponse,
        text: String,
        voice: VoicePreset,
        options: SynthesisOptions,
        taskId: UUID
    ): StreamedAudio = suspendCancellableCoroutine { cont ->
        val pcmBuffer = ByteArrayOutputStream()
        val collector = if (auth.alignment) WordTimings.Collector() else null
        val gotFirstMessage = java.util.concurrent.atomic.AtomicBoolean(false)
        var watchdog: java.util.concurrent.ScheduledFuture<*>? = null
        val wsUrl = "${auth.wsUrl}?token=${auth.token}"
        val request = Request.Builder().url(wsUrl).build()

        var socket: WebSocket? = null
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val message = JSONObject().apply {
                    put("type", "synthesize")
                    put("text", text)
                    put("voice", PiperVoiceMapping.resolve(voice))
                    put("speed", options.speed.toDouble())
                    if (auth.alignment) put("alignment", true)
                }
                webSocket.send(message.toString())
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                gotFirstMessage.set(true)
                if (activeTasks[taskId] == true) {
                    webSocket.close(1000, "cancelled")
                    return
                }
                pcmBuffer.write(bytes.toByteArray())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                gotFirstMessage.set(true)
                try {
                    val json = JSONObject(text)
                    when (json.optString("type")) {
                        "chunk_meta" -> collector?.add(json)
                        "done" -> {
                            webSocket.close(1000, "done")
                            if (cont.isActive) cont.resume(StreamedAudio(pcmBuffer.toByteArray(), collector))
                        }
                        "error" -> {
                            webSocket.close(1000, "error")
                            if (cont.isActive) {
                                cont.resumeWithException(
                                    TTSError.ApiError("ReadAloud AI", 0, json.optString("message", "synthesis error"))
                                )
                            }
                        }
                    }
                } catch (e: Exception) {
                    if (cont.isActive) cont.resumeWithException(TTSError.AudioEncodingFailed(e.message ?: "bad control message"))
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (cont.isActive) cont.resumeWithException(TTSError.NetworkError(t.message ?: "websocket failure"))
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                // If we closed cleanly after "done"/"error" the continuation is already
                // resolved; this only matters if the socket closes unexpectedly first.
                if (cont.isActive) {
                    cont.resumeWithException(TTSError.NetworkError("connection closed before synthesis completed ($code $reason)"))
                }
            }
        }

        socket = httpClient.newWebSocket(request, listener)
        if (auth.alignment) {
            watchdog = alignmentWatchdog.schedule({
                if (!gotFirstMessage.get() && cont.isActive) {
                    socket?.cancel()
                    cont.resumeWithException(TTSError.NetworkError("alignment worker did not answer within ${ALIGNMENT_FIRST_MESSAGE_TIMEOUT_MS / 1000}s"))
                }
            }, ALIGNMENT_FIRST_MESSAGE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        }
        cont.invokeOnCancellation { watchdog?.cancel(false); socket.close(1000, "task cancelled") }
    }

    private fun buildResult(
        pcm: ByteArray,
        sections: List<TextSection>,
        totalText: String,
        voice: VoicePreset,
        startTime: Long,
        timings: WordTimings? = null
    ): SynthesisResult {
        val wavBytes = pcmToWav(pcm, SAMPLE_RATE, CHANNELS, BITS_PER_SAMPLE)
        val outputFile = File(context.cacheDir, "tts_${UUID.randomUUID()}.wav")
        outputFile.writeBytes(wavBytes)
        // Sidecar next to the audio so a cached article keeps its word highlighting (see WordTimings).
        timings?.let { WordTimings.save(outputFile, it) }
        var sectionOffset = 0
        val sectionStarts = sections.map { s -> val start = sectionOffset; sectionOffset += s.text.length + 1; start }  // sections are joined with " "

        val endTime = System.currentTimeMillis()
        val bytesPerSecond = SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8)
        val duration = pcm.size.toDouble() / bytesPerSecond
        val sectionTimestamps = buildSectionTimestamps(sections, duration)

        return SynthesisResult(
            audioFile = outputFile,
            duration = duration,
            sectionTimestamps = sectionTimestamps,
            wordTimestamps = timings?.toWordTimestamps(sectionStarts),
            fileSizeBytes = outputFile.length(),
            cost = SynthesisCost(
                charactersUsed = totalText.length,
                costUSD = 0.0,
                quotaUsed = totalText.length,
                provider = "ReadAloud AI (realtime-tts)"
            ),
            metadata = SynthesisMetadata(
                voiceId = voice.id,
                voiceName = voice.name,
                provider = "ReadAloud AI (realtime-tts)",
                startedAt = startTime,
                completedAt = endTime,
                inputCharacterCount = totalText.length,
                outputSampleRate = SAMPLE_RATE
            )
        )
    }

    private fun buildSectionTimestamps(sections: List<TextSection>, totalDuration: Double): List<SectionTimestamp> {
        val totalChars = sections.sumOf { it.text.length }.coerceAtLeast(1)
        var currentTime = 0.0
        return sections.map { section ->
            val sectionDuration = (section.text.length.toDouble() / totalChars) * totalDuration
            val timestamp = SectionTimestamp(
                sectionIndex = section.index,
                startTime = currentTime,
                endTime = currentTime + sectionDuration
            )
            currentTime += sectionDuration + section.type.pauseAfterSeconds
            timestamp
        }
    }

    /** Wraps raw PCM16LE mono bytes in a standard 44-byte RIFF/WAVE header. */
    private fun pcmToWav(pcm: ByteArray, sampleRate: Int, channels: Int, bitsPerSample: Int): ByteArray {
        val byteRate = sampleRate * channels * (bitsPerSample / 8)
        val blockAlign = channels * (bitsPerSample / 8)
        val header = ByteArrayOutputStream(44)

        fun writeString(s: String) = header.write(s.toByteArray(Charsets.US_ASCII))
        fun writeIntLE(v: Int) {
            header.write(v and 0xff)
            header.write((v shr 8) and 0xff)
            header.write((v shr 16) and 0xff)
            header.write((v shr 24) and 0xff)
        }
        fun writeShortLE(v: Int) {
            header.write(v and 0xff)
            header.write((v shr 8) and 0xff)
        }

        writeString("RIFF")
        writeIntLE(36 + pcm.size)
        writeString("WAVE")
        writeString("fmt ")
        writeIntLE(16)
        writeShortLE(1) // PCM
        writeShortLE(channels)
        writeIntLE(sampleRate)
        writeIntLE(byteRate)
        writeShortLE(blockAlign)
        writeShortLE(bitsPerSample)
        writeString("data")
        writeIntLE(pcm.size)

        val out = ByteArrayOutputStream(44 + pcm.size)
        out.write(header.toByteArray())
        out.write(pcm)
        return out.toByteArray()
    }

    // internal (not private) so RealtimeTTSServiceTest can exercise it directly - JSONObject
    // request-body construction elsewhere in this class relies on the real org.json impl, which
    // isn't available on the plain-JVM unit test classpath (only a "not mocked" stub is), so
    // full-flow tests through synthesize()/authorize() can't reach this reliably in that
    // environment. This method itself doesn't touch anything Android-specific.
    internal fun handleErrorResponse(code: Int, body: String) {
        val message = try {
            JSONObject(body).optString("error", body)
        } catch (e: Exception) {
            body
        }
        when (code) {
            // The client no longer holds a platform API key - the backend-proxy does - so a
            // 401/500 here means the backend's REALTIME_TTS_API_KEY is missing/misconfigured
            // server-side, not that this app sent a bad key.
            401 -> throw TTSError.InvalidConfiguration("Realtime TTS is misconfigured on the server (401 from backend)")
            402 -> throw TTSError.QuotaExceeded(0, 0)
            404 -> throw TTSError.ApiError(
                "ReadAloud AI (realtime-tts)",
                code,
                "Backend route not found - check that /api/realtime-tts/authorize is deployed on the backend"
            )
            429 -> throw TTSError.RateLimited(60.0)
            500 -> throw TTSError.InvalidConfiguration("Realtime TTS is misconfigured on the server (500 from backend)")
            else -> throw TTSError.ApiError("ReadAloud AI (realtime-tts)", code, message)
        }
    }

    override fun synthesizeStreaming(
        text: String,
        voice: VoicePreset,
        options: SynthesisOptions
    ): Flow<AudioChunk> = flow {
        throw TTSError.InvalidConfiguration("Streaming not yet supported")
    }

    override suspend fun cancelSynthesis(taskId: UUID) {
        activeTasks[taskId] = true
    }

    override suspend fun cancelAllSynthesis() {
        activeTasks.keys.forEach { activeTasks[it] = true }
    }

    override suspend fun isVoiceAvailable(voice: VoicePreset): Boolean {
        return voice.provider == VoiceProvider.SELF_HOSTED
    }

    override suspend fun availableVoices(): List<VoicePreset> {
        return VoicePreset.builtInVoices
    }

    override suspend fun downloadVoice(voice: VoicePreset) {
        // Cloud voices don't need download
    }

    override fun estimate(text: String, voice: VoicePreset): SynthesisEstimate {
        val wordCount = text.split("\\s+".toRegex()).size
        val estimatedDuration = (wordCount / 150.0) * 60.0
        // Piper's warm time-to-first-audio is ~250ms and synthesis runs well faster
        // than real-time, so processing time is dominated by network RTT, not compute.
        val estimatedProcessingTime = estimatedDuration * 0.15

        return SynthesisEstimate(
            estimatedDuration = estimatedDuration,
            estimatedProcessingTime = estimatedProcessingTime,
            characterCount = text.length,
            estimatedCostUSD = 0.0,
            quotaImpact = null
        )
    }
}

/** One [com.listenai.service.tts.chain.InstallId] per process for this path; the file is the one TtsChainProvider uses. */
private object InstallIds {
    @Volatile private var ids: com.listenai.service.tts.chain.InstallId? = null
    fun forContext(context: Context): String? {
        val current = ids ?: synchronized(this) {
            ids ?: com.listenai.service.tts.chain.InstallId(File(context.applicationContext.noBackupFilesDir, "tts_install_id")).also { ids = it }
        }
        return current.get()
    }
}
