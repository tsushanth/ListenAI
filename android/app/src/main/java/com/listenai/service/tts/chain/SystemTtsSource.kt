package com.listenai.service.tts.chain

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import com.listenai.service.tts.LanguagePrefs
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlin.coroutines.resume

/**
 * The phone's own TextToSpeech engines, chosen explicitly (see [TtsEnginePicker]): never the system default, which
 * may be ReadAloud's own engine and would send this request straight back into the API path.
 *
 * A phone can have several engines (Google's, Samsung's) and each has its own languages: Google with only English
 * data does not speak Spanish while Samsung's Spanish voice is installed. So for a language this asks the engines in
 * order (Google, Samsung, the rest) and uses the first that can really speak it now: `isLanguageAvailable`, and the
 * default voice for it is installed and (when we are offline) does not need the network. An engine is only started
 * when the ones before it could not speak the language, so English on a Google phone never starts a second engine.
 */
class SystemTtsSource(
    context: Context,
    private val isOnline: () -> Boolean,
    /** Test/benchmark hook: use this engine package if it is installed, instead of the preference order. */
    private val forcedEngine: String? = null,
) : TtsSource {

    private val app = context.applicationContext
    override val id = SourceId.SYSTEM

    private val lock = Mutex()
    private val engines = LinkedHashMap<String, TextToSpeech>()
    /** Engines that did not start (or timed out): not asked again until [refresh]. */
    private val failedInit = HashSet<String>()
    /** "engine/language" pairs already logged, so a long read does not log every chunk. */
    private val logged = HashSet<String>()
    /**
     * Voice names of each started engine. Some engines refuse other apps (Samsung's "private engine": Android then binds
     * the default engine instead), and an engine that answers with exactly another's voices is that same engine again:
     * it is dropped, not asked twice.
     */
    private val voiceSets = HashMap<String, Set<String>>()
    /** The engine that last spoke a language, asked first next time. */
    private val engineForLanguage = HashMap<String, String>()

    /** An engine and whether it can speak the language asked about. */
    private class Located(val tts: TextToSpeech, val pkg: String, val usable: Boolean)

    /** Packages that declare a TextToSpeechService. Needs the TTS_SERVICE `<queries>` entry in the manifest. */
    fun installedEngines(): List<String> {
        val pm = app.packageManager
        val intent = Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE)
        @Suppress("DEPRECATION")
        return pm.queryIntentServices(intent, 0).mapNotNull { it.serviceInfo?.packageName }.distinct()
    }

    /** Every engine this source may use, in the order to try them. */
    fun candidateEngines(): List<String> {
        val installed = installedEngines()
        val order = TtsEnginePicker.order(installed, app.packageName)
        if (forcedEngine != null && forcedEngine in installed && !forcedEngine.startsWith("com.listenai")) {
            return listOf(forcedEngine) + order.filter { it != forcedEngine }
        }
        return order
    }

    /** The engine to send the user to for installing voice data: the first in the order, not necessarily the one that speaks a language. */
    fun chosenEngine(): String? = candidateEngines().firstOrNull()

    private suspend fun open(pkg: String): TextToSpeech? {
        engines[pkg]?.let { return it }
        if (pkg in failedInit) return null
        val tts = withTimeoutOrNull(INIT_TIMEOUT_MS) {
            suspendCancellableCoroutine<TextToSpeech?> { cont ->
                var created: TextToSpeech? = null
                created = TextToSpeech(app, { status ->
                    if (cont.isActive) cont.resume(if (status == TextToSpeech.SUCCESS) created else null)
                }, pkg)
                cont.invokeOnCancellation { created?.shutdown() }
            }
        }
        if (tts == null) { failedInit += pkg; return null }
        val names = rawVoices(tts).map { it.name }.toSet()
        if (names.isNotEmpty() && voiceSets.values.any { it == names }) {
            Log.i("TTS_CHAIN", "engine=$pkg answered with another engine's voices (not allowed to bind?); not used")
            runCatching { tts.shutdown() }
            failedInit += pkg
            return null
        }
        voiceSets[pkg] = names
        engines[pkg] = tts
        return tts
    }

    /** True when [tts] can speak [language] now: the language is available, and its voice is installed (a network voice only counts online). */
    private fun canSpeak(tts: TextToSpeech, language: String, pkg: String = ""): Boolean {
        val avail = try { tts.isLanguageAvailable(localeFor(language)) } catch (e: Exception) { TextToSpeech.LANG_NOT_SUPPORTED }
        val infos = if (avail >= TextToSpeech.LANG_AVAILABLE) voiceInfosOf(tts) else emptyList()
        // The language can be "available" yet its voice not installed, or installed only as a network voice.
        val status = VoiceSelection.status(infos, language, isOnline())
        val ok = avail >= TextToSpeech.LANG_AVAILABLE && status != VoiceSelection.Status.NOT_USABLE
        // One line per engine and language the first time, and whenever it cannot speak it; no text.
        if (!ok || logged.add("$pkg/${LanguageKey.of(language)}")) {
            Log.i("TTS_CHAIN", "engine=$pkg lang=${LanguageKey.of(language)} available=$avail voices=${VoiceSelection.forLanguage(infos, language).size} status=$status speak=$ok")
        }
        return ok
    }

    /**
     * The engine to speak [language] with: the one holding the user's [preferredVoice] if it can speak it, else the first
     * engine in order that can (the one that spoke it last time first). When none can, the first engine that started, marked
     * not usable. Null when no engine starts at all.
     */
    private suspend fun engineFor(language: String, preferredVoice: String? = null): Located? {
        val candidates = candidateEngines()
        if (candidates.isEmpty()) return null
        val key = LanguageKey.of(language)
        val ordered = (listOfNotNull(engineForLanguage[key]).filter { it in candidates } + candidates).distinct()
        if (!preferredVoice.isNullOrBlank()) {
            for (pkg in ordered) {
                val tts = open(pkg) ?: continue
                if (rawVoices(tts).any { it.name == preferredVoice } && canSpeak(tts, language, pkg)) {
                    engineForLanguage[key] = pkg
                    return Located(tts, pkg, true)
                }
            }
        }
        var fallback: Located? = null
        for (pkg in ordered) {
            val tts = open(pkg)
            if (tts == null) { Log.i("TTS_CHAIN", "engine=$pkg did not start"); continue }
            if (canSpeak(tts, language, pkg)) {
                engineForLanguage[key] = pkg
                return Located(tts, pkg, true)
            }
            if (fallback == null) fallback = Located(tts, pkg, false)
        }
        return fallback
    }

    override suspend fun unavailableReason(request: TtsRequest): FallbackReason? = lock.withLock {
        val found = engineFor(request.language, LanguagePrefs.get(app).preferredVoice(request.language)) ?: return FallbackReason.ENGINE_MISSING
        if (!found.usable) return FallbackReason.LANGUAGE_MISSING
        null
    }

    override suspend fun synthesize(text: String, request: TtsRequest): PcmChunk = lock.withLock {
        val found = engineFor(request.language, LanguagePrefs.get(app).preferredVoice(request.language)) ?: throw SourceFailure(FallbackReason.ENGINE_MISSING)
        if (!found.usable) throw SourceFailure(FallbackReason.LANGUAGE_MISSING)
        val tts = found.tts
        val locale = localeFor(request.language)
        tts.language = locale
        chooseVoice(tts, request.language)
        tts.setSpeechRate(request.speed.coerceIn(0.25f, 4f))
        val file = File.createTempFile("sys_tts_", ".wav", app.cacheDir)
        val utt = UUID.randomUUID().toString()
        val done = CompletableDeferred<Boolean>()
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {}
            override fun onDone(utteranceId: String?) { if (utteranceId == utt) done.complete(true) }
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) { if (utteranceId == utt) done.complete(false) }
            override fun onError(utteranceId: String?, errorCode: Int) { if (utteranceId == utt) done.complete(false) }
        })
        try {
            val rc = tts.synthesizeToFile(text, Bundle(), file, utt)
            if (rc != TextToSpeech.SUCCESS) throw SourceFailure(FallbackReason.ENGINE_MISSING, message = "synthesizeToFile rc=$rc")
            val ok = try { done.await() } catch (e: kotlinx.coroutines.CancellationException) { tts.stop(); throw e }
            if (!ok) throw SourceFailure(FallbackReason.LANGUAGE_MISSING, message = "engine reported an error")
            val pcm = Pcm.parseWav(file.readBytes()) ?: throw SourceFailure(FallbackReason.SERVER_ERROR, message = "engine wrote no PCM16 WAV")
            if (pcm.pcm.isEmpty()) throw SourceFailure(FallbackReason.SERVER_ERROR, message = "engine wrote no audio")
            pcm
        } finally {
            file.delete()
        }
    }

    /** The engine's voices as plain data; empty when it lists none or throws. */
    private fun voiceInfosOf(tts: TextToSpeech): List<SystemVoiceInfo> = voiceInfosOf(rawVoices(tts))

    private fun rawVoices(tts: TextToSpeech): Set<android.speech.tts.Voice> =
        try { tts.voices } catch (e: Exception) { null } ?: emptySet()

    private fun voiceInfosOf(voices: Set<android.speech.tts.Voice>): List<SystemVoiceInfo> =
        voices.mapNotNull { v ->
            val loc = v.locale ?: return@mapNotNull null
            SystemVoiceInfo(
                name = v.name,
                language = loc.language.lowercase(),
                region = loc.country.orEmpty(),
                quality = v.quality,
                networkRequired = v.isNetworkConnectionRequired,
                installed = v.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true,
            )
        }

    /**
     * Sets the voice for one synthesis. English keeps the behaviour it had before other languages were supported: the
     * engine's default voice for Locale.US, unless the user picked an English voice. Other languages use the user's pick,
     * else the best voice (see [VoiceSelection]); the engine's default if none. The engine's voice list is read once.
     */
    private fun chooseVoice(tts: TextToSpeech, language: String) {
        try {
            val preferred = LanguagePrefs.get(app).preferredVoice(language)
            if (LanguageKey.of(language) == "en" && preferred == null) return
            val raw = rawVoices(tts)
            val pick = VoiceSelection.choose(
                voices = voiceInfosOf(raw),
                language = language,
                preferredName = preferred,
                online = isOnline(),
                deviceRegion = Locale.getDefault().country,
            ) ?: return
            raw.firstOrNull { it.name == pick.name }?.let { tts.voice = it }
        } catch (e: Exception) {
            Log.w(TAG, "could not select a voice for $language: ${e.message}")
        }
    }

    /**
     * What became of the user's stored voice pick for [language]: see [VoiceSelection.PickState]. The ReadAloud
     * synthesizer uses it so a voice that was uninstalled stops steering the order of sources. The pick belongs to one
     * engine, so it is valid if any engine has it; stale only when every engine that answered lists voices without it.
     */
    suspend fun pickState(language: String, preferredName: String?): VoiceSelection.PickState = lock.withLock {
        if (preferredName.isNullOrBlank()) return VoiceSelection.PickState.NONE
        val states = candidateEngines().mapNotNull { open(it) }
            .map { VoiceSelection.pickState(voiceInfosOf(it), language, preferredName, isOnline()) }
        when {
            states.isEmpty() -> VoiceSelection.PickState.UNUSABLE_NOW
            VoiceSelection.PickState.VALID in states -> VoiceSelection.PickState.VALID
            VoiceSelection.PickState.UNUSABLE_NOW in states -> VoiceSelection.PickState.UNUSABLE_NOW
            else -> VoiceSelection.PickState.GONE
        }
    }

    /** Voices that work now for [language], best first within each engine (the first engine's first), for the voice picker. */
    suspend fun voicesFor(language: String): List<SystemVoiceInfo> = lock.withLock {
        candidateEngines().mapNotNull { open(it) }
            .flatMap { VoiceSelection.usable(voiceInfosOf(it), language, isOnline(), Locale.getDefault().country) }
            .distinctBy { it.name }
    }

    /**
     * 2-letter codes of the languages this phone can speak now, over all its engines: those with a working voice, or, when
     * an engine lists no voices at all, the languages it says it supports. Empty when there is no engine.
     */
    suspend fun supportedLanguages(): Set<String> = lock.withLock {
        candidateEngines().mapNotNull { open(it) }.flatMapTo(HashSet()) { tts ->
            val infos = voiceInfosOf(tts)
            if (infos.isNotEmpty()) VoiceSelection.speakableLanguages(infos, isOnline())
            else try { tts.availableLanguages?.map { it.language }?.filter { it.isNotBlank() }?.toSet() ?: emptySet() } catch (e: Exception) { emptySet() }
        }
    }

    /** Whether this phone can speak [language] now (see [LanguageVoiceState]), by the best of its engines. Used at import and when the user comes back from installing voices. */
    suspend fun voiceState(language: String): LanguageVoiceState = lock.withLock {
        val ttsList = candidateEngines().mapNotNull { open(it) }
        LanguageVoiceState.best(ttsList.map { tts ->
            val available = try { tts.isLanguageAvailable(localeFor(language)) >= TextToSpeech.LANG_AVAILABLE } catch (e: Exception) { false }
            LanguageVoiceState.from(true, available, VoiceSelection.status(voiceInfosOf(tts), language, isOnline()))
        })
    }

    /** Drops the engine connections so the next call sees voice data installed in the meantime. */
    suspend fun refresh() = lock.withLock { release() }

    fun release() {
        engines.values.forEach { runCatching { it.shutdown() } }
        engines.clear(); failedInit.clear(); engineForLanguage.clear(); voiceSets.clear(); logged.clear()
    }

    companion object {
        private const val INIT_TIMEOUT_MS = 5_000L
        private const val TAG = "SystemTtsSource"

        fun localeFor(language: String): Locale = Locale.forLanguageTag(language.replace('_', '-')).let {
            if (it.language == "en" && it.country.isEmpty()) Locale.US else it
        }
    }
}
