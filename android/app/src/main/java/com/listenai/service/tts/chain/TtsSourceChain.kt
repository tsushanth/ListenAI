package com.listenai.service.tts.chain

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withTimeout
import java.util.concurrent.ConcurrentHashMap

/**
 * Speaks text through an ordered list of [TtsSource]s with one interface.
 *
 * - The text is cut into sentence groups. Up to [ChainConfig.prefetch] chunks are synthesized ahead of the one
 *   being consumed, so a player that drains the flow at playback speed never waits for the next chunk.
 * - A chunk is looked up in the [ChunkCache] first (works offline); API audio is stored there.
 * - Each chunk goes to the first source in the session's order that is not cooling down and reports itself usable.
 *   A failure moves the whole rest of the session to the next source (one voice, not a patchwork), and the failing
 *   source is skipped by later sessions for a while that depends on why it failed (429 honours Retry-After).
 * - When every source failed for a chunk, the flow throws [NoSourceAvailableException] carrying the action to offer.
 *
 * [order] is evaluated at the start of every session (it sees the request, so it can leave out sources that cannot
 * speak the language), which is how the remote flag switches the default source.
 */
class TtsSourceChain(
    private val sources: Map<SourceId, TtsSource>,
    private val order: (TtsRequest) -> List<SourceId>,
    private val cache: ChunkCache? = null,
    private val config: ChainConfig = ChainConfig(),
    private val telemetry: TtsTelemetry = TtsTelemetry.None,
    /** Monotonic milliseconds. Tests pass virtual time. */
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    // A failure that depends on the language (a bad voice id, a slow Spanish worker) must not silence the source for
    // other languages, so those are kept per (source, language). Reasons that hold for the whole source (no network,
    // the account's quota, rate limits) apply to every language.
    private val cooldownUntil = ConcurrentHashMap<Pair<SourceId, String>, Long>()
    private val cooldownReasons = ConcurrentHashMap<Pair<SourceId, String>, FallbackReason>()

    /** Forget cooldowns, e.g. after the network comes back. */
    fun resetCooldowns() = cooldownUntil.clear()

    private class Session(val order: List<SourceId>, val request: TtsRequest) {
        /** Language key (2 letters) of the request, for cooldowns and cache keys. */
        val lang = request.language.substringBefore('-').lowercase()
        /** Voice name to put in the cache key; null = this session may neither read nor write the cache (see [resolveCacheVoice]). */
        @Volatile var cacheVoice: String? = null
        @Volatile var minIndex = 0
        val reasons = java.util.Collections.synchronizedList(ArrayList<Pair<SourceId, FallbackReason>>())
        val lastReason = ConcurrentHashMap<SourceId, FallbackReason>()
        /** For a source that answered "rate limited": how long it asked us to wait (or our default). Set by the chunk that met it. */
        val rateLimitWait = ConcurrentHashMap<SourceId, Long>()
        val bySource = ConcurrentHashMap<SourceId, Int>()
        @Volatile var cacheHits = 0
        // Availability of a source does not change within a session; ask once.
        val checked = ConcurrentHashMap<SourceId, CompletableDeferred<FallbackReason?>>()
        // Per source, the request as fixed once for this read (see TtsSource.pin).
        val pins = ConcurrentHashMap<SourceId, CompletableDeferred<TtsRequest>>()
        @Volatile var firstDetail: String? = null
        fun note(id: SourceId, r: FallbackReason, detail: String? = null) {
            synchronized(reasons) { if (reasons.isEmpty()) firstDetail = detail; reasons += id to r }
            lastReason[id] = r
        }
        fun demote(id: SourceId) {
            val i = order.indexOf(id)
            if (i >= minIndex) minIndex = i + 1
        }
    }

    /**
     * The pieces [text] is cut into for [request]: sentence groups, shorter when the cloud voice of another language will read
     * it ([cloudWillRead]: it does not stream inside a chunk, so a long chunk delays the first sound). A language the cloud
     * has no voice for (or while offline, or while the cloud is cooling down) keeps the usual sizes.
     */
    internal fun chunkPlan(text: String, request: TtsRequest, cloudWillRead: Boolean): List<String> {
        val lang = request.language.substringBefore('-').lowercase()
        if (cloudWillRead && lang != "en") {
            val (first, max) = config.nonEnglishChunkSizes[lang] ?: (config.nonEnglishFirstChunkChars to config.nonEnglishMaxChunkChars)
            return TextChunker.split(text, max, first)
        }
        return TextChunker.split(text, config.maxChunkChars, config.firstChunkChars)
    }

    /** True when the first source this read would try is the cloud and it can read the language now. */
    private suspend fun cloudWillRead(s: Session): Boolean {
        if (s.lang == "en") return false
        val firstId = s.order.firstOrNull { sources[it] != null } ?: return false
        if (firstId != SourceId.API || activeCooldown(firstId, s.lang) != null) return false
        val api = sources.getValue(firstId)
        return checkOnce(s, api, requestFor(s, api)) == null
    }

    /** The request as fixed for [src] at the start of this read; later calls (and every chunk) get the same one. */
    private suspend fun requestFor(s: Session, src: TtsSource): TtsRequest {
        val mine = CompletableDeferred<TtsRequest>()
        val existing = s.pins.putIfAbsent(src.id, mine)
        if (existing != null) return existing.await()
        return try {
            src.pin(s.request).also { mine.complete(it) }
        } catch (e: CancellationException) {
            mine.cancel(); throw e
        } catch (e: Exception) {
            s.request.also { mine.complete(it) }
        }
    }

    fun speak(text: String, request: TtsRequest): Flow<SpokenChunk> = flow {
        val session = Session(order(request), request)
        val chunks = chunkPlan(text, request, cloudWillRead(session))
        session.cacheVoice = resolveCacheVoice(session)
        val started = nowMs()
        var firstAudioAt: Long? = null
        var emitted = 0
        var audioMs = 0L
        var firstSource: SourceId? = null
        var finished = false
        try {
            if (chunks.isEmpty()) { finished = true; return@flow }
            supervisorScope {
                val window = ArrayDeque<Deferred<SpokenChunk>>()
                var next = 0
                fun fill() {
                    while (window.size < config.prefetch.coerceAtLeast(1) && next < chunks.size) {
                        val idx = next++
                        window.addLast(async { synthesizeChunk(idx, chunks.size, chunks[idx], session) })
                    }
                }
                fill()
                while (window.isNotEmpty()) {
                    val chunk = window.removeFirst().await()
                    if (firstAudioAt == null) { firstAudioAt = nowMs(); firstSource = chunk.source }
                    emitted++
                    audioMs += chunk.audio.durationMs
                    emit(chunk)
                    fill()
                }
            }
            finished = true
        } finally {
            if (emitted > 0 || session.reasons.isNotEmpty()) {
                telemetry.report(
                    SessionReport(
                        firstSource = firstSource,
                        chunksBySource = session.bySource.toMap(),
                        cacheHits = session.cacheHits,
                        chunks = chunks.size,
                        chars = text.length,
                        fallbackReasons = session.reasons.toList(),
                        timeToFirstAudioMs = firstAudioAt?.let { it - started },
                        totalMs = nowMs() - started,
                        audioMs = audioMs,
                        succeeded = finished,
                        language = request.language.substringBefore('-').lowercase(),
                        fallbackDetail = session.firstDetail,
                    )
                )
            }
        }
    }

    private suspend fun synthesizeChunk(index: Int, total: Int, text: String, s: Session): SpokenChunk {
        val key = s.cacheVoice?.let { v -> cache?.let { ChunkCache.key(v, s.request.speed, text) } }
        if (key != null) {
            cache?.get(key)?.let { hit ->
                s.cacheHits++
                s.bySource.merge(SourceId.API, 1, Int::plus)
                return SpokenChunk(index, total, Pcm.resample(hit, config.outputSampleRate), SourceId.API, true, text.length, text)
            }
        }
        val failures = LinkedHashMap<SourceId, FallbackReason>()
        // Sources skipped only because an EARLIER read left them cooling down after a passing failure (timeout, server error).
        val skippedForEarlierRead = LinkedHashSet<SourceId>()
        var round = 0
        while (true) {
        failures.clear()
        skippedForEarlierRead.clear()
        var i = s.minIndex
        while (i < s.order.size) {
            val id = s.order[i]
            val src = sources[id]
            if (src == null) { i++; continue }
            val coolingReason = activeCooldown(id, s.lang)
            if (coolingReason != null) {
                val why = coolingReason
                if (why == FallbackReason.RATE_LIMITED && s.rateLimitWait[id] == null) s.rateLimitWait[id] = config.rateLimitRetryWaitMs
                failures[id] = why
                if (s.lastReason[id] == null && why in TRANSIENT) skippedForEarlierRead += id
                if (s.lastReason[id] == null) s.note(id, why)
                s.demote(id)
                i++; continue
            }
            val pinned = requestFor(s, src)
            val unavailable = checkOnce(s, src, pinned)
            if (unavailable != null) {
                failures[id] = unavailable
                s.note(id, unavailable)
                coolDown(id, s.lang, SourceFailure(unavailable))
                s.demote(id)
                i++; continue
            }
            val attempts = if (id == SourceId.API) 1 + config.retries.coerceAtLeast(0) else 1
            var attempt = 0
            while (attempt < attempts) {
                attempt++
                val t0 = nowMs()
                try {
                    val deadline = chunkDeadlineMs(id, s.lang, index, text.length)
                    val pcm = withTimeout(deadline) { src.synthesize(text, pinned) }
                    if (pcm.pcm.isEmpty()) throw SourceFailure(FallbackReason.SERVER_ERROR, message = "empty audio")
                    src.onChunkMeasured(nowMs() - t0, pcm.durationMs)
                    if (key != null && id in config.cacheableSources && pcm.words == null) cache?.put(key, pcm)
                    s.bySource.merge(id, 1, Int::plus)
                    return SpokenChunk(index, total, Pcm.resample(pcm, config.outputSampleRate), id, false, text.length, text)
                } catch (e: TimeoutCancellationException) {
                    failures[id] = FallbackReason.TIMEOUT
                    if (attempt < attempts) { delay(config.retryBackoffMs); continue }
                    s.note(id, FallbackReason.TIMEOUT); coolDown(id, s.lang, SourceFailure(FallbackReason.TIMEOUT))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: SourceFailure) {
                    failures[id] = e.reason
                    val transient = e.reason == FallbackReason.TIMEOUT || e.reason == FallbackReason.SERVER_ERROR
                    if (transient && attempt < attempts) { delay(config.retryBackoffMs); continue }
                    if (e.reason == FallbackReason.RATE_LIMITED) s.rateLimitWait[id] = e.retryAfterMs ?: config.rateLimitRetryWaitMs
                    s.note(id, e.reason, e.detail); coolDown(id, s.lang, e, refused = true)
                } catch (e: Exception) {
                    failures[id] = FallbackReason.UNKNOWN
                    s.note(id, FallbackReason.UNKNOWN); coolDown(id, s.lang, SourceFailure(FallbackReason.UNKNOWN))
                }
                break
            }
            s.demote(id)
            i++
        }
        // A source an earlier chunk of this read already gave up on was not asked again, but it is part of why nothing could speak.
        for ((id, reason) in s.lastReason) failures.putIfAbsent(id, reason)
        // Every source failed. A source that said "rate limited" usually recovers within seconds, so wait for it once (a read
        // that lost its voice to a busy moment is better delayed than ended), then try the sources again from that one.
        val waitMs = if (round == 0) failures.keys.filter { failures[it] == FallbackReason.RATE_LIMITED }
            .mapNotNull { s.rateLimitWait[it] }.minOrNull()?.takeIf { it <= config.rateLimitMaxWaitMs } else null
        // Nothing else can speak, and a source was skipped only because a previous read had a passing failure with it: ask it
        // once now instead of ending this read without trying (a phone with no voice of its own would otherwise get "no audio"
        // for every read in the cooldown after one server blip).
        if (waitMs == null && round == 0 && skippedForEarlierRead.isNotEmpty()) {
            round++
            for (id in skippedForEarlierRead) {
                cooldownUntil.remove(id to s.lang); cooldownUntil.remove(id to ANY_LANGUAGE)
                s.lastReason.remove(id)
                s.minIndex = minOf(s.minIndex, s.order.indexOf(id).coerceAtLeast(0))
            }
            continue
        }
        if (waitMs == null) throw NoSourceAvailableException(failures, actionFor(failures, s.request))
        round++
        delay(waitMs)
        for (id in failures.keys.filter { failures[it] == FallbackReason.RATE_LIMITED }) {
            cooldownUntil.remove(id to ANY_LANGUAGE)
            s.minIndex = minOf(s.minIndex, s.order.indexOf(id).coerceAtLeast(0))
        }
        }
    }

    /**
     * How long [id] gets for one chunk. The first chunk of a non-English cloud read gets a longer base (see
     * ChainConfig.nonEnglishFirstChunkBaseTimeoutMs); so does the first chunk on the phone's own engines, which may first have
     * to load the language's voice (issue #260: Chinese and Ukrainian reads timed out on the phone voice after 5 s with nothing
     * else able to speak). Chinese, Japanese and Korean characters each carry about a syllable, so they get more time per character.
     */
    internal fun chunkDeadlineMs(id: SourceId, lang: String, index: Int, chars: Int): Long {
        val base = when {
            index != 0 -> config.chunkBaseTimeoutMs
            id == SourceId.API -> if (lang != "en") config.nonEnglishFirstChunkBaseTimeoutMs else config.firstChunkBaseTimeoutMs
            else -> maxOf(config.firstChunkBaseTimeoutMs, config.deviceFirstChunkBaseTimeoutMs)
        }
        val perChar = if (lang in config.nonEnglishChunkSizes) maxOf(config.perCharTimeoutMs, config.denseScriptPerCharTimeoutMs) else config.perCharTimeoutMs
        return base + perChar * chars
    }

    private fun activeCooldown(id: SourceId, lang: String): FallbackReason? {
        for (k in listOf(id to ANY_LANGUAGE, id to lang)) {
            if (cooldownUntil[k]?.let { nowMs() < it } == true) return cooldownReasons[k] ?: FallbackReason.UNKNOWN
        }
        return null
    }

    /**
     * What the cache key says about the voice, or null for "do not use the cache in this session". Audio in the cache
     * was made by a cacheable source (the cloud), so it may only be replayed when that source is the one this session
     * would use first (not when the user chose the phone's voice, or the cloud is switched off) and still offers the
     * voice (not when the catalog stopped listing it). The key carries the language and the resolved voice, never
     * just the English app voice id.
     */
    private suspend fun resolveCacheVoice(s: Session): String? {
        if (cache == null) return null
        val first = s.order.firstOrNull { sources[it] != null } ?: return null
        if (first !in config.cacheableSources) return null
        val voice = try { sources.getValue(first).let { it.cacheVoice(requestFor(s, it)) } } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            ?: return null
        return if (s.lang == "en") voice else "${s.lang}:$voice"
    }

    private suspend fun checkOnce(s: Session, src: TtsSource, req: TtsRequest = s.request): FallbackReason? {
        val mine = CompletableDeferred<FallbackReason?>()
        val existing = s.checked.putIfAbsent(src.id, mine)
        if (existing != null) return existing.await()
        return try {
            src.unavailableReason(req).also { mine.complete(it) }
        } catch (e: CancellationException) {
            mine.cancel(); throw e
        } catch (e: Exception) {
            FallbackReason.UNKNOWN.also { mine.complete(it) }
        }
    }

    /** [refused]: the source itself answered "not this language" (as opposed to the pre-check saying so), which is remembered for this language only. */
    private fun coolDown(id: SourceId, lang: String, f: SourceFailure, refused: Boolean = false) {
        val ms = when (f.reason) {
            FallbackReason.UNSUPPORTED_LANGUAGE -> if (refused && lang != "en") config.cooldownUnsupportedMs else 0L
            FallbackReason.OFFLINE -> config.cooldownOfflineMs
            FallbackReason.QUOTA, FallbackReason.FREE_LIMIT -> f.retryAfterMs ?: config.cooldownQuotaMs
            FallbackReason.RATE_LIMITED -> f.retryAfterMs ?: config.cooldownRateLimitMs
            FallbackReason.TIMEOUT, FallbackReason.SERVER_ERROR, FallbackReason.UNKNOWN -> config.cooldownTransientMs
            // Missing engine, language data or model: not time-dependent, and the user may fix them any moment, so
            // do not remember it across sessions (the per-session check is cheap).
            else -> 0L
        }
        if (ms > 0) {
            val wholeSource = f.reason == FallbackReason.OFFLINE || f.reason == FallbackReason.QUOTA ||
                f.reason == FallbackReason.FREE_LIMIT || f.reason == FallbackReason.RATE_LIMITED
            val k = id to (if (wholeSource) ANY_LANGUAGE else lang)
            cooldownUntil[k] = nowMs() + ms; cooldownReasons[k] = f.reason
        }
    }

    private companion object {
        const val ANY_LANGUAGE = "*"
        val TRANSIENT = setOf(FallbackReason.TIMEOUT, FallbackReason.SERVER_ERROR, FallbackReason.UNKNOWN)
    }

    internal fun actionFor(failures: Map<SourceId, FallbackReason>, request: TtsRequest): UserAction {
        val all = failures.values
        val lang = request.language.substringBefore('-').lowercase()
        return when {
            // Today's free ReadAloud voice is used up and the phone could not read it either: say that (Upgrade or come back
            // tomorrow), not "install a voice" or "something went wrong".
            failures[SourceId.API] == FallbackReason.FREE_LIMIT -> UserAction.FreeLimitReached
            // The cloud voice could read it but stayed busy after the one wait, and the phone has no voice for the language:
            // "try again in a minute" is the true answer (and it is what fixes it), not "install a voice".
            failures[SourceId.API] == FallbackReason.RATE_LIMITED -> UserAction.CloudBusy
            FallbackReason.LANGUAGE_MISSING in all -> UserAction.InstallVoiceData(lang)
            failures[SourceId.SYSTEM] == FallbackReason.ENGINE_MISSING -> UserAction.InstallEngine
            FallbackReason.OFFLINE in all -> UserAction.CheckConnection
            else -> UserAction.TryLater
        }
    }
}
