package com.listenai.service.tts

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import java.util.concurrent.ConcurrentHashMap

/**
 * One running read of one article, kept in [BackgroundSynthesis] so that leaving the player does not throw the work away: a
 * long document takes minutes to make, and the user who steps out (a call, another app, a tap on Back) finds it still going, or
 * finished, when they come back. Progress and the latest preview are readable from any screen.
 */
class SynthesisEntry(val articleId: String) {
    /** Set once, right after the job is launched. */
    @Volatile var job: Job? = null
    /** The latest progress; the preview fields carry forward from the last preview published. */
    val progress = MutableStateFlow<SynthesisProgress?>(null)
    /** Completes when the job ends, whichever way. */
    val done = CompletableDeferred<Unit>()
    /** True when the audio was saved on the article; false after a failure or a cancel. */
    @Volatile var success = false
    @Volatile var error: Throwable? = null
    /**
     * The screen that handles the end of this read (playing the finished audio). The screen that started it until another one
     * attaches; then the older one only saves the result.
     */
    @Volatile var owner: Any? = null

    val isActive: Boolean get() = job?.isActive == true && !done.isCompleted

    fun publish(p: SynthesisProgress) {
        val prev = progress.value
        progress.value = if (p.previewUrl == null && prev?.previewUrl != null) p.copy(previewUrl = prev.previewUrl, previewDurationSec = prev.previewDurationSec) else p
    }
}

/** The reads in progress, by article id. At most one per article. */
object BackgroundSynthesis {
    /** A document at least this long is worth keeping when the user leaves (the shorter ones are quick to make again). */
    const val KEEP_MIN_CHARS = 4_000

    private val entries = ConcurrentHashMap<String, SynthesisEntry>()

    /** Starts tracking a read of [articleId], replacing (and cancelling) any earlier one. */
    fun begin(articleId: String): SynthesisEntry {
        val entry = SynthesisEntry(articleId)
        entries.put(articleId, entry)?.job?.cancel()
        return entry
    }

    /** The read in progress for [articleId], if one is. */
    fun active(articleId: String): SynthesisEntry? = entries[articleId]?.takeIf { it.isActive }

    /** Ends tracking when the read ends (only if [entry] is still the current one). */
    fun finish(entry: SynthesisEntry) {
        entries.remove(entry.articleId, entry)
        entry.done.complete(Unit)
    }

    /** Cancels the read of [articleId], e.g. because the voice or language changed. */
    fun cancel(articleId: String) {
        entries.remove(articleId)?.let { it.job?.cancel(); it.done.complete(Unit) }
    }

    /**
     * Whether leaving the player keeps the read going: a long document, or one whose preview is playing (the audio carries on
     * into the full version). A short one is cancelled: nothing is lost by making it again.
     */
    fun keepWhenLeaving(textLength: Int, previewPlaying: Boolean): Boolean = previewPlaying || textLength >= KEEP_MIN_CHARS
}
