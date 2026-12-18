package com.listenai.service.tts

import com.listenai.R
import android.content.Context
import com.listenai.data.models.VoicePreset
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.tts.chain.NoSourceAvailableException
import com.listenai.service.tts.chain.Pcm
import com.listenai.service.tts.chain.SourceId
import com.listenai.service.tts.chain.TimedWord
import com.listenai.service.tts.chain.TtsChainProvider
import com.listenai.service.tts.chain.TtsRequest
import com.listenai.service.tts.chain.UserAction
import com.listenai.service.tts.chain.VoiceSelection
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.Dispatchers
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID

/**
 * Runs the source chain and writes the result as one WAV file, which is the contract the reader and the job tracker
 * already use (a file on disk plus its duration). Audio is appended to the file as chunks arrive, not held in memory.
 * Word timings from the API's alignment worker, when present, are saved in the same sidecar the reader loads.
 */
object ChainSynthesizer {

    suspend fun synthesize(
        context: Context,
        text: String,
        voice: VoicePreset,
        language: String,
        speed: Float,
        /** A forced offline read of a non-English language: the phone's voice goes first (see TtsRouting). */
        forcePhoneVoice: Boolean = false,
        onProgress: (SynthesisProgress) -> Unit,
    ): SynthesisResult {
        val started = System.currentTimeMillis()
        val chain = TtsChainProvider.get(context).inApp
        // A phone voice the user picked for this language means: try the phone's engine first.
        val preferSystem = forcePhoneVoice || phoneVoicePicked(context, language)
        val cloudVoiceId = cloudVoiceFor(context, language, preferSystem)
        val request = TtsRequest(voiceId = voice.id, language = language, speed = speed, wantWords = true, preferSystem = preferSystem, cloudVoiceId = cloudVoiceId)
        val file = File(context.cacheDir, "tts_${UUID.randomUUID()}.wav")

        var rate = 0
        var pcmBytes = 0L
        var sourceUsed: SourceId? = null
        val words = ArrayList<WordTimings.Word>()
        val spoken = StringBuilder()
        var charsDone = 0
        val total = text.length
        var previewsMade = 0
        var lastPreviewSec: Double? = null

        try {
            RandomAccessFile(file, "rw").use { raf ->
                raf.write(ByteArray(44)) // header, patched at the end
                chain.speak(text, request).flowOn(Dispatchers.IO).collect { c ->
                    if (rate == 0) rate = c.audio.sampleRate
                    raf.write(c.audio.pcm)
                    c.audio.words?.let { ws -> addWords(words, ws, spoken.length + (if (spoken.isEmpty()) 0 else 1), pcmBytes, rate) }
                    val piece = c.text
                    if (spoken.isNotEmpty()) spoken.append(' ')
                    spoken.append(piece)
                    pcmBytes += c.audio.pcm.size
                    sourceUsed = sourceUsed ?: c.source
                    charsDone += c.chars
                    // A long read plays as soon as the first part is ready: publish a playable copy of what is made so far, and a
                    // longer one each time the audio has doubled (see PreviewSchedule). The player swaps to each at its position.
                    val elapsedMs = System.currentTimeMillis() - started
                    val remainingSec = PreviewSchedule.remainingSec(elapsedMs, charsDone, total)
                    val audioSec = pcmBytes / 2.0 / rate
                    var previewPath: String? = null
                    if (c.index + 1 < c.total && PreviewSchedule.shouldPublish(audioSec, elapsedMs, remainingSec?.let { (it * 1000).toLong() }, lastPreviewSec)) {
                        val target = WavPrefix.previewFile(file, ++previewsMade)
                        try {
                            WavPrefix.writePrefix(file, pcmBytes, rate, target)
                            previewPath = target.absolutePath
                            lastPreviewSec = audioSec
                            // Keep this one and the one the player is on; older ones are no longer needed.
                            if (previewsMade > 2) WavPrefix.previewFile(file, previewsMade - 2).delete()
                        } catch (e: java.io.IOException) {
                            target.delete() // no room or no file: keep making the full audio, just without a preview
                        }
                    }
                    onProgress(
                        SynthesisProgress.INITIAL.copy(
                            overallProgress = (charsDone.toFloat() / total.coerceAtLeast(1)).coerceAtMost(0.99f),
                            sectionsCompleted = c.index + 1,
                            totalSections = c.total,
                            estimatedTimeRemaining = remainingSec,
                            statusMessage = context.getString(R.string.player_generating_audio),
                            charactersProcessed = charsDone,
                            totalCharacters = total,
                            previewUrl = previewPath,
                            previewDurationSec = previewPath?.let { audioSec },
                        )
                    )
                }
                if (pcmBytes == 0L) throw TTSError.AudioEncodingFailed("no audio produced")
                raf.seek(0)
                raf.write(Pcm.toWav(ByteArray(0), rate).copyOf(44).also {
                    putLe32(it, 4, (36 + pcmBytes).toInt()); putLe32(it, 40, pcmBytes.toInt())
                })
            }
        } catch (e: NoSourceAvailableException) {
            file.delete(); WavPrefix.deletePreviews(file)
            val unavailable = speechUnavailable(e)
            runCatching { FirebaseAnalyticsHelper.logVoiceFallback(language, voiceFallbackReason(unavailable.kind)) }
            com.listenai.service.tts.chain.TtsFailureSignals.noAudio(e.failures, language)
                ?.let { com.listenai.FailureReporter.failure(it.flow, message = it.code, context = it.context) }
            com.listenai.service.lifecycle.LifecycleReporter.onError("tts_no_audio")
            com.listenai.service.lifecycle.FeedbackPrompts.onTtsNoAudio()
            throw unavailable
        } catch (e: Throwable) {
            file.delete(); WavPrefix.deletePreviews(file)
            throw e
        }

        if (words.isNotEmpty()) WordTimings(spoken.toString(), words).let { WordTimings.save(file, it) }
        SynthesizedAudioFiles.writeVoiceKind(file, SynthesizedAudioFiles.kindOf(sourceUsed))
        val durationSec = pcmBytes / 2.0 / rate
        val ended = System.currentTimeMillis()
        val providerLabel = "ReadAloud ${sourceUsed?.name ?: "chain"}"
        return SynthesisResult(
            audioFile = file,
            duration = durationSec,
            sectionTimestamps = listOf(SectionTimestamp(0, 0.0, durationSec)),
            wordTimestamps = null,
            fileSizeBytes = file.length(),
            cost = SynthesisCost(charactersUsed = text.length, costUSD = 0.0, quotaUsed = text.length, provider = providerLabel),
            metadata = SynthesisMetadata(
                voiceId = voice.id, voiceName = voice.name, provider = providerLabel,
                startedAt = started, completedAt = ended, inputCharacterCount = text.length, outputSampleRate = rate,
            ),
        )
    }

    /**
     * The ReadAloud voice id this read prefers for [language]: the user's pick, else the default first seen on this phone
     * (see [LanguagePrefs.resolveCloudVoice]). Null for English, and for a phone-voice read, which does not need the list.
     */
    private suspend fun cloudVoiceFor(context: Context, language: String, preferSystem: Boolean): String? {
        if (LanguageChoice.normalize(language) == "en") return null
        val prefs = LanguagePrefs.get(context)
        if (preferSystem) return prefs.preferredCloudVoice(language)
        val listed = runCatching { TtsChainProvider.get(context).catalog.voices() }.getOrDefault(emptyList())
        return prefs.resolveCloudVoice(language, listed)?.id ?: prefs.preferredCloudVoice(language)
    }

    /**
     * True when the user picked a phone voice for [language] and that voice is still there. A pick whose voice no longer
     * exists (uninstalled, engine changed) is cleared, so the phone-first order and the picker's selection do not outlive it.
     */
    private suspend fun phoneVoicePicked(context: Context, language: String): Boolean {
        if (LanguageChoice.normalize(language) == "en") return false
        val prefs = LanguagePrefs.get(context)
        val pick = prefs.preferredVoice(language) ?: return false
        val system = TtsChainProvider.get(context).system
        return when (system.pickState(language, pick)) {
            VoiceSelection.PickState.VALID -> true
            VoiceSelection.PickState.GONE -> { prefs.setPreferredVoice(language, null); false }
            // Listed but not usable right now (a network voice while offline), or the engine could not be asked: keep the pick, read with the default order this time.
            VoiceSelection.PickState.UNUSABLE_NOW, VoiceSelection.PickState.NONE -> false
        }
    }

    /** Chunk-relative word offsets become offsets into the spoken text, and chunk-relative seconds become absolute. */
    private fun addWords(out: MutableList<WordTimings.Word>, ws: List<TimedWord>, textOffset: Int, pcmBytesBefore: Long, rate: Int) {
        val t0 = pcmBytesBefore / 2.0 / rate
        for (w in ws) out += WordTimings.Word(textOffset + w.startChar, textOffset + w.endChar, t0 + w.start, t0 + w.end)
    }

    private fun putLe32(b: ByteArray, o: Int, v: Int) {
        b[o] = v.toByte(); b[o + 1] = (v shr 8).toByte(); b[o + 2] = (v shr 16).toByte(); b[o + 3] = (v shr 24).toByte()
    }

    /** Reason sent with the voice_fallback event. */
    internal fun voiceFallbackReason(kind: TTSError.SpeechUnavailable.Kind): String = when (kind) {
        TTSError.SpeechUnavailable.Kind.NO_VOICE_DATA -> "no_voice"
        TTSError.SpeechUnavailable.Kind.NO_ENGINE -> "no_engine"
        TTSError.SpeechUnavailable.Kind.OFFLINE -> "offline"
        TTSError.SpeechUnavailable.Kind.FREE_LIMIT -> "free_limit"
        TTSError.SpeechUnavailable.Kind.BUSY, TTSError.SpeechUnavailable.Kind.CLOUD_BUSY, TTSError.SpeechUnavailable.Kind.OTHER -> "engine_error"
    }

    internal fun speechUnavailable(e: NoSourceAvailableException): TTSError.SpeechUnavailable = when (val a = e.action) {
        is UserAction.InstallVoiceData -> TTSError.SpeechUnavailable(
            "This device has no offline voice data for this language. Install it to listen without a connection.",
            installVoiceLanguage = a.language, kind = TTSError.SpeechUnavailable.Kind.NO_VOICE_DATA)
        UserAction.InstallEngine -> TTSError.SpeechUnavailable(
            "No text-to-speech engine is installed on this device. Install Speech Services by Google to listen offline.",
            installEngine = true, kind = TTSError.SpeechUnavailable.Kind.NO_ENGINE)
        UserAction.CheckConnection -> TTSError.SpeechUnavailable(
            "You are offline and this device has no offline voice ready. Connect to the internet and try again.",
            kind = TTSError.SpeechUnavailable.Kind.OFFLINE)
        UserAction.TryLater -> TTSError.SpeechUnavailable(
            "The voice service is busy right now. Please try again in a moment.",
            kind = TTSError.SpeechUnavailable.Kind.BUSY)
        UserAction.FreeLimitReached -> TTSError.SpeechUnavailable(
            "Today's free ReadAloud voice is used up, and this language needs the ReadAloud voice. Upgrade or come back tomorrow.",
            kind = TTSError.SpeechUnavailable.Kind.FREE_LIMIT)
        UserAction.CloudBusy -> TTSError.SpeechUnavailable(
            "The ReadAloud voice is busy. Try again in a minute.",
            kind = TTSError.SpeechUnavailable.Kind.CLOUD_BUSY)
    }
}
