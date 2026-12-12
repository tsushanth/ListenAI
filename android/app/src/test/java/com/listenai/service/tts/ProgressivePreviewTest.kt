package com.listenai.service.tts

import com.listenai.service.tts.chain.Pcm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.RandomAccessFile

class ProgressivePreviewTest {
    @get:Rule val tmp = TemporaryFolder()

    // ---- when to publish ----

    @Test fun `first preview needs 8 s of audio and a wait of 3 s`() {
        assertFalse(PreviewSchedule.shouldPublish(audioSec = 7.9, elapsedMs = 5_000, remainingMs = 60_000, lastPublishedSec = null))
        assertFalse("not worth it for a user who has barely waited", PreviewSchedule.shouldPublish(20.0, 1_000, 60_000, null))
        assertTrue(PreviewSchedule.shouldPublish(8.0, 3_000, 60_000, null))
    }

    @Test fun `no preview when the read is about to finish anyway`() {
        assertFalse(PreviewSchedule.shouldPublish(60.0, 10_000, remainingMs = 4_999, lastPublishedSec = null))
        assertTrue(PreviewSchedule.shouldPublish(60.0, 10_000, remainingMs = 5_000, lastPublishedSec = null))
        // Unknown time left: go ahead.
        assertTrue(PreviewSchedule.shouldPublish(60.0, 10_000, remainingMs = null, lastPublishedSec = null))
    }

    @Test fun `later previews wait until the audio has doubled and grown by 30 s`() {
        assertFalse(PreviewSchedule.shouldPublish(59.9, 20_000, 60_000, lastPublishedSec = 30.0))
        assertTrue(PreviewSchedule.shouldPublish(60.0, 20_000, 60_000, lastPublishedSec = 30.0))
        // Short first preview: the 30 s step, not the doubling, is the floor.
        assertFalse(PreviewSchedule.shouldPublish(20.0, 20_000, 60_000, lastPublishedSec = 10.0))
        assertTrue(PreviewSchedule.shouldPublish(40.0, 20_000, 60_000, lastPublishedSec = 10.0))
        // The 23-page PDF: 104 minutes of audio is reached with a handful of previews, not hundreds.
        var last: Double? = null; var n = 0
        var audio = 0.0
        while (audio < 6262.0) {
            audio += 13.0
            if (PreviewSchedule.shouldPublish(audio, 20_000, 400_000, last)) { last = audio; n++ }
        }
        assertTrue("previews: $n", n in 5..10)
    }

    @Test fun `remaining time comes from the share of text done`() {
        assertNull(PreviewSchedule.remainingSec(elapsedMs = 0, charsDone = 100, charsTotal = 1000))
        assertNull(PreviewSchedule.remainingSec(elapsedMs = 5_000, charsDone = 0, charsTotal = 1000))
        assertNull(PreviewSchedule.remainingSec(elapsedMs = 5_000, charsDone = 1000, charsTotal = 1000))
        // 10% in 10 s: 90 s left.
        assertEquals(90.0, PreviewSchedule.remainingSec(10_000, 100, 1000)!!, 0.001)
    }

    // ---- the playable copy ----

    private fun growingFile(pcmBytes: Int, rate: Int = 24_000): File {
        val f = tmp.newFile("tts_x.wav")
        RandomAccessFile(f, "rw").use { raf ->
            raf.write(ByteArray(44)) // header is patched at the end, as the synthesizer does
            raf.write(ByteArray(pcmBytes) { (it % 251).toByte() })
        }
        return f
    }

    @Test fun `a preview is a complete WAV of the first part of the growing file`() {
        val src = growingFile(pcmBytes = 100_000)
        val target = tmp.newFile("preview.wav")
        WavPrefix.writePrefix(src, pcmBytes = 48_000, sampleRate = 24_000, target = target)
        assertEquals(44L + 48_000, target.length())
        val parsed = Pcm.parseWav(target.readBytes())
        assertNotNull(parsed)
        assertEquals(24_000, parsed!!.sampleRate)
        assertEquals(48_000, parsed.pcm.size)
        assertEquals(1_000L, parsed.durationMs)
        // The audio is the file's own first bytes, not shifted.
        val expected = ByteArray(48_000) { (it % 251).toByte() }
        assertTrue(expected.contentEquals(parsed.pcm))
    }

    @Test fun `previews are named from the audio file and removed with it`() {
        val audio = File(tmp.root, "tts_abc.wav").also { it.writeBytes(ByteArray(10)) }
        val p1 = WavPrefix.previewFile(audio, 1); val p2 = WavPrefix.previewFile(audio, 2)
        assertEquals("tts_abc_pv1.wav", p1.name)
        p1.writeBytes(ByteArray(1)); p2.writeBytes(ByteArray(1))
        val other = File(tmp.root, "tts_other_pv1.wav").also { it.writeBytes(ByteArray(1)) }
        WavPrefix.deletePreviews(audio)
        assertFalse(p1.exists()); assertFalse(p2.exists())
        assertTrue("another file's preview is not touched", other.exists())
        assertTrue(audio.exists())
    }
}
