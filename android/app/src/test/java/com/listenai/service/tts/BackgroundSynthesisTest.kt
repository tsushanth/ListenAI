package com.listenai.service.tts

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BackgroundSynthesisTest {

    @Test fun `only long documents, or one whose preview is playing, are kept when the user leaves`() {
        assertFalse(BackgroundSynthesis.keepWhenLeaving(textLength = 3_999, previewPlaying = false))
        assertTrue(BackgroundSynthesis.keepWhenLeaving(textLength = 4_000, previewPlaying = false))
        assertTrue(BackgroundSynthesis.keepWhenLeaving(textLength = 10, previewPlaying = true))
        // 98,169 characters (the 23-page PDF) is kept.
        assertTrue(BackgroundSynthesis.keepWhenLeaving(98_169, false))
    }

    @Test fun `a running read can be found again by its article, and is gone once it ends`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val entry = BackgroundSynthesis.begin("a1")
        entry.job = launch { gate.await() }
        testScheduler.runCurrent()
        assertSame(entry, BackgroundSynthesis.active("a1"))
        assertNull(BackgroundSynthesis.active("other"))
        gate.complete(Unit)
        BackgroundSynthesis.finish(entry)
        testScheduler.advanceUntilIdle()
        assertNull(BackgroundSynthesis.active("a1"))
        assertTrue(entry.done.isCompleted)
    }

    @Test fun `starting a new read of the same article cancels the old one`() = runTest {
        val old = BackgroundSynthesis.begin("a2")
        old.job = launch { awaitCancellation() }
        testScheduler.runCurrent()
        val fresh = BackgroundSynthesis.begin("a2")
        fresh.job = launch { awaitCancellation() }
        testScheduler.runCurrent()
        assertTrue(old.job!!.isCancelled)
        assertSame(fresh, BackgroundSynthesis.active("a2"))
        // The old read ending late must not remove the new one.
        BackgroundSynthesis.finish(old)
        assertSame(fresh, BackgroundSynthesis.active("a2"))
        BackgroundSynthesis.cancel("a2")
        testScheduler.runCurrent()
        assertTrue(fresh.job!!.isCancelled)
        assertNull(BackgroundSynthesis.active("a2"))
    }

    @Test fun `the latest preview is carried forward in the progress a returning screen reads`() {
        val e = SynthesisEntry("a3")
        assertNull(e.progress.value)
        e.publish(SynthesisProgress.INITIAL.copy(overallProgress = 0.1f, previewUrl = "/c/tts_x_pv1.wav", previewDurationSec = 12.0))
        e.publish(SynthesisProgress.INITIAL.copy(overallProgress = 0.2f))
        val p = e.progress.value!!
        assertEquals(0.2f, p.overallProgress, 0.0001f)
        assertEquals("/c/tts_x_pv1.wav", p.previewUrl)
        assertEquals(12.0, p.previewDurationSec!!, 0.0001)
        e.publish(SynthesisProgress.INITIAL.copy(overallProgress = 0.5f, previewUrl = "/c/tts_x_pv2.wav", previewDurationSec = 40.0))
        assertEquals("/c/tts_x_pv2.wav", e.progress.value!!.previewUrl)
        assertNotNull(e.progress.value)
    }
}
