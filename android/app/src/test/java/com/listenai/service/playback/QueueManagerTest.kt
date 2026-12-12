package com.listenai.service.playback

import com.listenai.data.models.Article
import com.listenai.data.models.SourceType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QueueManagerTest {
    private fun article(id: String) = Article(
        id = id, title = id, author = null, siteName = null, publishDate = null,
        rawText = "", wordCount = 0, language = null, heroImageUrl = null,
        sourceType = SourceType.WEB, sourceUrl = null, sourceFileName = null,
        audioFileUrl = null, selectedVoiceId = null,
    )

    @Test fun advancesToTheNextQueuedArticleWhenTheCurrentOneFinishes() {
        val queue = QueueManager()
        queue.addToQueue(article("a"))
        queue.addToQueue(article("b"))

        assertEquals("b", queue.advanceAfter("a")?.id)
        assertEquals("b", queue.currentItem.value?.article?.id)
    }

    @Test fun staysStoppedAtTheEndOfTheQueue() {
        val queue = QueueManager()
        queue.addToQueue(article("a"))

        assertNull(queue.advanceAfter("a"))
    }

    @Test fun doesNotAdvanceWhenTheFinishedArticleIsNotTheCurrentQueueItem() {
        val queue = QueueManager()
        queue.addToQueue(article("a"))
        queue.addToQueue(article("b"))

        assertNull(queue.advanceAfter("other"))
        assertEquals("a", queue.currentItem.value?.article?.id)
    }

    @Test fun advancesFromWhereTheFinishedArticleSitsWhenTheCurrentItemIsStale() {
        val queue = QueueManager()
        queue.addToQueue(article("a"))
        queue.addToQueue(article("b"))
        // The user opened "x" from the library while the queue's current item is still "a",
        // then tapped Add to queue in the player.
        queue.playNext(article("x"))

        assertEquals(listOf("a", "x", "b"), queue.queue.value.map { it.article.id })
        assertEquals("b", queue.advanceAfter("x")?.id)
        assertEquals("b", queue.currentItem.value?.article?.id)
    }

    @Test fun repeatOneDoesNotReloadTheSameArticle() {
        val queue = QueueManager()
        queue.addToQueue(article("a"))
        queue.addToQueue(article("b"))
        queue.setRepeatMode(QueueManager.RepeatMode.ONE)

        assertNull(queue.advanceAfter("a"))
    }

    @Test fun playNextInsertsRightAfterTheCurrentItemSoItPlaysNext() {
        val queue = QueueManager()
        queue.addToQueue(article("a"))
        queue.addToQueue(article("b"))
        queue.playNext(article("c"))

        assertEquals(listOf("a", "c", "b"), queue.queue.value.map { it.article.id })
        assertEquals("c", queue.advanceAfter("a")?.id)
    }

    @Test fun playNextOnAnEmptyQueueBecomesTheCurrentItem() {
        val queue = QueueManager()
        queue.playNext(article("a"))
        queue.playNext(article("b"))

        assertEquals("a", queue.currentItem.value?.article?.id)
        assertEquals(0, queue.currentIndex.value)
        assertEquals("b", queue.advanceAfter("a")?.id)
    }
}
