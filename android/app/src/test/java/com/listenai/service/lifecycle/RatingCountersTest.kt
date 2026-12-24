package com.listenai.service.lifecycle

import com.kreativekoala.ratingkit.RatingEvent
import com.kreativekoala.ratingkit.RatingEvent.Source
import com.kreativekoala.usersignal.LifecycleEvent
import com.listenai.service.ConsentState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class RatingCountersTest {
    @Test fun reviewCardEventsBecomeCounters() {
        assertEquals("rating_ask" to LifecycleEvent.SHOWN, RatingCounters.forRating(RatingEvent.AskAttempted(Source.TRACK_ACTION, 1)))
        assertEquals("rating_card" to LifecycleEvent.SHOWN, RatingCounters.forRating(RatingEvent.FlowResult(Source.TRACK_ACTION, 1500, true)))
        assertEquals("rating_card" to LifecycleEvent.IGNORED, RatingCounters.forRating(RatingEvent.FlowResult(Source.TRACK_ACTION, 80, false)))
        assertEquals("rating_request_failed" to LifecycleEvent.SHOWN, RatingCounters.forRating(RatingEvent.FlowRequestFailed(Source.TRACK_ACTION)))
        assertNull(RatingCounters.forRating(RatingEvent.MomentRecorded(Source.TRACK_ACTION, 2)))
        assertEquals("rating_blocked_too_early" to LifecycleEvent.SHOWN, RatingCounters.forRating(RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.TOO_EARLY)))
        assertEquals("rating_blocked_ask_gate" to LifecycleEvent.SHOWN, RatingCounters.forRating(RatingEvent.Blocked(Source.TRACK_PURCHASE, RatingEvent.BlockReason.ASK_GATE)))
        for (r in RatingEvent.BlockReason.values()) {
            assertTrue(Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(RatingCounters.blockedTrigger(r)))
        }
    }

    @Test fun enjoyAnswersBecomeCounters() {
        assertEquals("enjoy" to LifecycleEvent.SHOWN, RatingCounters.forEnjoy("enjoy_prompt_shown"))
        assertEquals("enjoy_yes" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_yes"))
        assertEquals("enjoy_no" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_no"))
    }

    @Test fun triggersPassTheServerPattern() {
        val triggers = listOf(RatingEvent.AskAttempted(Source.TRACK_ACTION, 1), RatingEvent.FlowRequestFailed(Source.TRACK_ACTION))
            .mapNotNull { RatingCounters.forRating(it)?.first } +
            listOf("enjoy_prompt_shown", "enjoy_yes", "enjoy_no").mapNotNull { RatingCounters.forEnjoy(it)?.first }
        for (t in triggers) assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
    }

    @Test fun sentOnlyAfterYesNeverWhilePendingOrAfterNoOrInDebugOrVoice() {
        assertFalse(RatingCounters.allowed(debug = false, voiceFlavor = false, featureOn = true, consent = ConsentState.UNSET, testLab = false))
        assertTrue(RatingCounters.allowed(debug = false, voiceFlavor = false, featureOn = true, consent = ConsentState.GRANTED, testLab = false))
        assertFalse(RatingCounters.allowed(debug = false, voiceFlavor = false, featureOn = true, consent = ConsentState.DECLINED, testLab = false))
        assertFalse(RatingCounters.allowed(debug = true, voiceFlavor = false, featureOn = true, consent = ConsentState.GRANTED, testLab = false))
        assertFalse(RatingCounters.allowed(debug = false, voiceFlavor = true, featureOn = true, consent = ConsentState.GRANTED, testLab = false))
        assertFalse(RatingCounters.allowed(debug = false, voiceFlavor = false, featureOn = false, consent = ConsentState.GRANTED, testLab = false))
        assertFalse(RatingCounters.allowed(debug = false, voiceFlavor = false, featureOn = true, consent = null, testLab = true))
    }

    @Test fun wiredForBothCardAndEnjoy() {
        val ask = File("src/main/java/com/listenai/service/review/ReviewAsk.kt").readText()
        assertTrue(ask.contains("RatingCounters.onRating(it)"))
        val app = File("src/main/java/com/listenai/ListenAIApplication.kt").readText()
        assertTrue(app.contains("RatingCounters.onEnjoy(name, params)"))
        // Enjoy keeps only the last listener: exactly one call site (Firebase + counters in the same listener).
        val sites = File("src/main/java").walkTopDown().filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .sumOf { f -> Regex("""Enjoy\.setEventListener\s*\{""").findAll(f.readText()).count() }
        assertEquals(1, sites)
        assertTrue(app.indexOf("RatingCounters.init(this)") > app.indexOf("LifecycleReporter.init(this)"))
    }

    @Test fun subscriberSettingsRowAsksOnReturn() {
        val s = File("src/main/java/com/listenai/ui/settings/SettingsScreen.kt").readText()
        assertTrue(s.contains("FeedbackPrompts.onSubscriptionPageOpened(context)"))
    }

    @Test fun testLabUsesTheStandardSettingsKey() {
        val src = File("src/main/java/com/listenai/service/lifecycle/RatingCounters.kt").readText()
        assertTrue(src.contains("\"firebase.test.lab\""))
        assertFalse(src.contains("\"firebase.testlab\""))
    }

    @Test fun enjoyFeedbackStepAndAbandonedBecomeCounters() {
        assertEquals("enjoy_feedback" to LifecycleEvent.DISMISSED, RatingCounters.forEnjoy("enjoy_skip", mapOf("via" to "button")))
        assertEquals("enjoy_feedback" to LifecycleEvent.DISMISSED, RatingCounters.forEnjoy("enjoy_skip", mapOf("via" to "close")))
        assertEquals("enjoy_feedback_sent" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_feedback_sent", mapOf("has_text" to "true")))
        assertEquals("enjoy_email_opened" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_email_opened", mapOf("has_text" to "false")))
        assertEquals("enjoy" to LifecycleEvent.IGNORED, RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "question", "how" to "detached")))
        assertEquals("enjoy_feedback" to LifecycleEvent.IGNORED, RatingCounters.forEnjoy("enjoy_abandoned", mapOf("step" to "feedback", "how" to "process_ended")))
        assertEquals("enjoy" to LifecycleEvent.IGNORED, RatingCounters.forEnjoy("enjoy_abandoned"))
        assertNull(RatingCounters.forEnjoy("enjoy_something_new"))
        for (t in listOf("enjoy_feedback", "enjoy_feedback_sent", "enjoy_email_opened")) {
            assertTrue(t, Regex("^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$").matches(t))
        }
    }
}
