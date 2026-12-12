package com.listenai.ui.playback

import com.listenai.ui.components.blockTexts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ParagraphStartSecondsTest {

    // 10 + 0 (blank line block) + 30 + 0 + 60 = 100 characters over 200 seconds.
    private val paragraphs = listOf("a".repeat(10), "", "b".repeat(30), "", "c".repeat(60))

    @Test fun `first paragraph starts at zero`() {
        assertEquals(0.0, paragraphStartSeconds(0, paragraphs, 200.0)!!, 1e-9)
    }

    @Test fun `middle paragraph starts after the characters before it`() {
        assertEquals(20.0, paragraphStartSeconds(2, paragraphs, 200.0)!!, 1e-9)
    }

    @Test fun `last paragraph starts after all earlier characters`() {
        assertEquals(80.0, paragraphStartSeconds(4, paragraphs, 200.0)!!, 1e-9)
    }

    @Test fun `out of range or empty input gives null`() {
        assertNull(paragraphStartSeconds(5, paragraphs, 200.0))
        assertNull(paragraphStartSeconds(-1, paragraphs, 200.0))
        assertNull(paragraphStartSeconds(0, paragraphs, 0.0))
        assertNull(paragraphStartSeconds(0, listOf(""), 200.0))
    }

    @Test fun `seeking to a paragraph start highlights that paragraph, even after millisecond truncation`() {
        val duration = 187.3
        for (i in listOf(0, 2, 4)) {
            val seconds = paragraphStartSeconds(i, paragraphs, duration)!!
            val truncated = (seconds * 1000).toLong() / 1000.0
            assertEquals(i, calculateHighlightIndex(truncated, duration, paragraphs))
        }
    }

    @Test fun `end of audio highlights the last paragraph`() {
        assertEquals(4, calculateHighlightIndex(200.0, 200.0, paragraphs))
    }

    @Test fun `block texts are indexed like the rendered blocks`() {
        assertEquals(listOf("One.", "", "Two."), blockTexts("One.\n\nTwo."))
    }
}
