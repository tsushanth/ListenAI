package com.listenai.service.review

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** "Enjoying ReadAloud AI?" is offered only at the settled review moment, after the review ask, never while audio plays. */
class EnjoyPlacementTest {
    private val src = File("src/main/java/com/listenai")

    @Test fun maybeShowOnlyFromReviewAskAfterTheReviewAsk() {
        val callers = src.walkTopDown().filter { it.extension == "kt" && it.readText().contains("Enjoy.maybeShow") }
            .map { it.name }.toSet()
        assertEquals(setOf("ReviewAsk.kt"), callers)
        val text = File(src, "service/review/ReviewAsk.kt").readText()
        assertTrue(text.indexOf("RatingKit.askIfPending(activity)") < text.indexOf("Enjoy.maybeShow"))
    }

    @Test fun everySettledAskNamesAPlacement() {
        val calls = src.walkTopDown().filter { it.extension == "kt" }
            .flatMap { f ->
                val text = f.readText()
                Regex("AskForReviewWhenSettled\\(").findAll(text).map { f.name to text.substring(it.range.first, minOf(text.length, it.range.first + 800)) }
            }
            .filter { (name, _) -> name != "AskForReviewWhenSettled.kt" }.toList()
        assertEquals(3, calls.size)
        for ((name, args) in calls) assertTrue(name, args.contains("placement = "))
    }

    @Test fun placementsAreValidIds() {
        for (p in listOf(ReviewAsk.PLACEMENT_HOME, ReviewAsk.PLACEMENT_LISTEN_DONE, ReviewAsk.PLACEMENT_VOICE_CLONED)) {
            assertTrue(p, Regex("[a-z0-9_]{1,40}").matches(p))
        }
    }

    /** Every counted listen records the Enjoy success (the review card keeps one moment per article per day). */
    @Test fun everyCountedListenRecordsTheEnjoySuccess() {
        val text = File(src, "service/review/ReviewAsk.kt").readText()
        val watch = text.substring(text.indexOf("fun watch("), text.indexOf("scope.launch"))
        val firstTime = watch.indexOf(".firstTime(articleId, day)) {")
        val closeIf = watch.indexOf("}", watch.indexOf("RatingKit.recordSuccess(context)"))
        assertTrue(firstTime >= 0 && watch.indexOf("Enjoy.recordSuccess(context, \"listen_finished\")") > closeIf)
        // Other successes (voice cloned) record both.
        val other = text.substring(text.indexOf("fun recordSuccess()"))
        assertTrue(other.indexOf("Enjoy.recordSuccess(it, \"voice_cloned\")") in 0 until other.indexOf("const val PLACEMENT_HOME"))
    }
}
