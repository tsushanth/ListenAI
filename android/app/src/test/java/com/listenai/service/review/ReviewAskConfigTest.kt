package com.listenai.service.review

import com.kreativekoala.ratingkit.RatingPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

/** The review ask config. With RatingKit's defaults (2 moments, 2 days) no GA moment from 20 Nov to 17 Dec became eligible. */
class ReviewAskConfigTest {
    private val now = 1_800_000_000_000L
    private val day = TimeUnit.DAYS.toMillis(1)
    private fun decide(s: RatingPolicy.State) = RatingPolicy.decide(s, now, ReviewAsk.CONFIG, RatingPolicy.Trigger.MOMENT)

    @Test fun theFirstListenOnInstallDayIsEnough() =
        assertEquals(RatingPolicy.Decision.Ask, decide(RatingPolicy.State(firstOpenAt = now - 60_000, moments = 1)))

    @Test fun noListenNoAsk() =
        assertEquals(RatingPolicy.Decision.Wait("not_enough_moments"), decide(RatingPolicy.State(firstOpenAt = now - 60_000)))

    @Test fun atMostOneAskPer30Days() {
        val asked = RatingPolicy.State(firstOpenAt = now - 90 * day, moments = 1, attempts = 1, lastAttemptAt = now - 29 * day)
        assertEquals(RatingPolicy.Decision.Wait("gap"), decide(asked))
        assertEquals(RatingPolicy.Decision.Ask, decide(asked.copy(lastAttemptAt = now - 30 * day)))
        assertEquals(RatingPolicy.Decision.Wait("gap"), decide(asked.copy(attempts = 2, lastAttemptAt = now - 59 * day)))
    }

    @Test fun lifetimeCapIsKept() {
        assertTrue(ReviewAsk.CONFIG.maxAttempts in 1..4)
        assertTrue(ReviewAsk.CONFIG.gapsDays.all { it >= 30 })
        val capped = RatingPolicy.State(firstOpenAt = now - 400 * day, moments = 3, attempts = ReviewAsk.CONFIG.maxAttempts, lastAttemptAt = now - 200 * day)
        assertEquals(RatingPolicy.Decision.Wait("max_attempts"), decide(capped))
    }

    @Test fun aPlaybackErrorStillQuietsTheAsk() =
        assertEquals(RatingPolicy.Decision.Wait("recent_error"), decide(RatingPolicy.State(firstOpenAt = now - day, moments = 1, lastErrorAt = now - 60_000)))

    @Test fun initPassesTheConfig() =
        assertTrue(File("src/main/java/com/listenai/service/review/ReviewAsk.kt").readText().contains("config = CONFIG"))
}
