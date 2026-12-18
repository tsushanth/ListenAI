package com.listenai.data.models

import org.junit.Assert.assertEquals
import org.junit.Test

class ArticleTest {

    private fun article(wordCount: Int, totalDuration: Long = 0) = Article(
        title = null,
        author = null,
        siteName = null,
        publishDate = null,
        rawText = "",
        wordCount = wordCount,
        language = null,
        heroImageUrl = null,
        sourceType = SourceType.MANUAL,
        sourceUrl = null,
        sourceFileName = null,
        audioFileUrl = null,
        selectedVoiceId = null,
        totalDuration = totalDuration
    )

    @Test fun `zero words estimates zero`() {
        assertEquals(0L, article(0).estimatedDuration)
        assertEquals(0, article(0).estimatedMinutes)
    }

    @Test fun `100 words estimates 40 seconds and shows 1 min`() {
        assertEquals(40_000L, article(100).estimatedDuration)
        assertEquals(1, article(100).estimatedMinutes)
    }

    @Test fun `150 words estimates exactly 1 min`() {
        assertEquals(60_000L, article(150).estimatedDuration)
        assertEquals(1, article(150).estimatedMinutes)
    }

    @Test fun `299 words rounds up to 2 min`() {
        assertEquals(119_600L, article(299).estimatedDuration)
        assertEquals(2, article(299).estimatedMinutes)
    }

    @Test fun `3000 words estimates 20 min`() {
        assertEquals(1_200_000L, article(3000).estimatedDuration)
        assertEquals(20, article(3000).estimatedMinutes)
    }

    @Test fun `real synthesized duration wins over word count estimate`() {
        val a = article(wordCount = 3000, totalDuration = 90_000)
        assertEquals(90_000L, a.estimatedDuration)
        assertEquals(2, a.estimatedMinutes)
    }
}
