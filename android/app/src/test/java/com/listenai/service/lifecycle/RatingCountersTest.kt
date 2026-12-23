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
        assertNull(RatingCounters.forRating(RatingEvent.Blocked(Source.TRACK_ACTION, RatingEvent.BlockReason.TOO_EARLY)))
    }

    @Test fun enjoyAnswersBecomeCounters() {
        assertEquals("enjoy" to LifecycleEvent.SHOWN, RatingCounters.forEnjoy("enjoy_prompt_shown"))
        assertEquals("enjoy_yes" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_yes"))
        assertEquals("enjoy_no" to LifecycleEvent.ANSWERED, RatingCounters.forEnjoy("enjoy_no"))
        assertNull(RatingCounters.forEnjoy("enjoy_feedback_sent"))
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
        assertTrue(app.contains("RatingCounters.onEnjoy(name)"))
        assertTrue(app.indexOf("RatingCounters.init(this)") > app.indexOf("LifecycleReporter.init(this)"))
    }

    @Test fun subscriberSettingsRowAsksOnReturn() {
        val s = File("src/main/java/com/listenai/ui/settings/SettingsScreen.kt").readText()
        assertTrue(s.contains("FeedbackPrompts.onSubscriptionPageOpened(context)"))
    }
}
