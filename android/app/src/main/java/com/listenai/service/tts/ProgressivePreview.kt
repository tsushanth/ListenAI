package com.listenai.service.tts

import java.io.File
import java.io.RandomAccessFile

/**
 * Plays a long document while the rest of it is still being made. As the synthesizer finishes chunks it publishes
 * "previews": a playable WAV of everything made so far. The player starts the first one, and each later, longer one
 * replaces it at the same position (see AudioPlaybackService.extendPreview). The final full file replaces the last one.
 *
 * Plain `java.io` and arithmetic, so a unit test covers it.
 */
object PreviewSchedule {
    /** The first preview needs this much audio, so playback does not start and stall straight away. */
    const val FIRST_PREVIEW_AUDIO_SEC = 8.0
    /** ... and is only worth it when the user would otherwise wait this long (the whole read is estimated to take longer, and has been running this long). */
    const val MIN_WAIT_MS = 3_000L
    const val MIN_REMAINING_MS = 5_000L
    /** A later preview needs at least this much more audio than the last one, and at least twice as much in total, so the copying stays small. */
    const val MIN_STEP_SEC = 30.0

    /**
     * Whether to publish a preview now. [audioSec] is the audio made so far, [elapsedMs] how long the read has run,
     * [remainingMs] the estimated time left (null when unknown), [lastPublishedSec] the length of the last preview (null = none yet).
     * Never when the read is about to finish anyway.
     */
    fun shouldPublish(audioSec: Double, elapsedMs: Long, remainingMs: Long?, lastPublishedSec: Double?): Boolean {
        if (remainingMs != null && remainingMs < MIN_REMAINING_MS) return false
        if (lastPublishedSec == null) return audioSec >= FIRST_PREVIEW_AUDIO_SEC && elapsedMs >= MIN_WAIT_MS
        return audioSec >= maxOf(lastPublishedSec * 2, lastPublishedSec + MIN_STEP_SEC)
    }

    /** Seconds left, from the share of text done so far; null until there is something to go on. */
    fun remainingSec(elapsedMs: Long, charsDone: Int, charsTotal: Int): Double? {
        if (charsDone <= 0 || elapsedMs <= 0 || charsTotal <= charsDone) return null
        return elapsedMs / 1000.0 / charsDone * (charsTotal - charsDone)
    }
}

object WavPrefix {
    private const val HEADER = 44

    /** The 44-byte header of a 16-bit mono PCM WAV holding [pcmBytes] bytes. */
    fun header(pcmBytes: Long, sampleRate: Int): ByteArray {
        val h = ByteArray(HEADER)
        fun put(o: Int, s: String) { s.forEachIndexed { i, c -> h[o + i] = c.code.toByte() } }
        fun le32(o: Int, v: Long) { for (i in 0..3) h[o + i] = (v shr (8 * i)).toByte() }
        fun le16(o: Int, v: Int) { h[o] = v.toByte(); h[o + 1] = (v shr 8).toByte() }
        put(0, "RIFF"); le32(4, 36 + pcmBytes); put(8, "WAVE"); put(12, "fmt "); le32(16, 16)
        le16(20, 1); le16(22, 1); le32(24, sampleRate.toLong()); le32(28, sampleRate * 2L); le16(32, 2); le16(34, 16)
        put(36, "data"); le32(40, pcmBytes)
        return h
    }

    /**
     * Writes the first [pcmBytes] bytes of audio of [source] (a WAV being written: 44 header bytes, then PCM) to [target] as a
     * complete WAV. The source may still be growing; only bytes already written are read.
     */
    fun writePrefix(source: File, pcmBytes: Long, sampleRate: Int, target: File) {
        target.outputStream().buffered().use { out ->
            out.write(header(pcmBytes, sampleRate))
            RandomAccessFile(source, "r").use { raf ->
                raf.seek(HEADER.toLong())
                val buf = ByteArray(64 * 1024)
                var left = pcmBytes
                while (left > 0) {
                    val n = raf.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                    if (n <= 0) break
                    out.write(buf, 0, n); left -= n
                }
            }
        }
    }

    /** Where the [index]th preview of [audio] lives: next to it, named from it, so it can be found and removed with it. */
    fun previewFile(audio: File, index: Int): File = File(audio.parentFile, audio.name.removeSuffix(".wav") + "_pv$index.wav")

    /** Removes every preview made for [audio]. */
    fun deletePreviews(audio: File) {
        val prefix = audio.name.removeSuffix(".wav") + "_pv"
        audio.parentFile?.listFiles { f -> f.name.startsWith(prefix) && f.name.endsWith(".wav") }?.forEach { it.delete() }
    }
}
