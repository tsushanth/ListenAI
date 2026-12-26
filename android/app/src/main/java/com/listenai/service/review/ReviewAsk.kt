package com.listenai.service.review

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import com.kreativekoala.enjoy.Enjoy
import com.kreativekoala.ratingkit.RatingKit
import com.kreativekoala.ratingkit.RatingPolicy
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.lifecycle.FeedbackPrompts
import com.listenai.service.lifecycle.RatingCounters
import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit

/**
 * When ReadAloud asks for a Play review: after a success the user has seen (a listen that finished or went on for a
 * while, a cloned voice, a purchase), from a screen that stays, never while audio plays. Reader flavor only: until [init]
 * runs, everything here does nothing.
 */
object ReviewAsk {
    /**
     * The first counted listen is the moment: no second listen or waiting day needed (MeetingMind's config, the one app whose
     * asks reached Play). With RatingKit's defaults (2 moments, 2 days) no moment ever became eligible: every GA moment from
     * 20 Nov to 17 Dec was the user's only listen, on install day, and a waiting success expires after 48 h, when the day
     * gate would have opened. Caps stay: 3 asks per install, 30 then 60 days apart, nothing within 2 h of an error.
     */
    val CONFIG = RatingPolicy.Config(minMoments = 1, minDaysSinceFirstOpen = 0, gapsDays = listOf(30, 60))

    /** How long the screen must have been at rest before the ask. */
    const val SETTLE_MILLIS = 1_500L

    private const val PREFS = "ra_review"

    @Volatile private var appContext: Context? = null

    fun init(context: Context) {
        // rating_ask = requested, rating_flow = finished, rating_request_failed = failed. Counters and reasons only: to
        // Firebase (dropped unless the user allowed analytics) and as id-free daily counts ([RatingCounters]).
        RatingKit.setEventListener {
            FirebaseAnalyticsHelper.logRating(it.analyticsName, it.analyticsParams)
            RatingCounters.onRating(it)
        }
        RatingKit.init(context, appId = "readaloud", config = CONFIG)
        appContext = context.applicationContext
    }

    /** Follows the player for the life of the process, so a listen that ends with the screen off is remembered. */
    fun watch(states: Flow<AudioPlaybackState>, scope: CoroutineScope) {
        val tracker = ListenTracker(SystemClock::elapsedRealtime) { articleId ->
            // Hearing the bundled sample is a demo, not a success worth a review ask.
            if (com.listenai.service.sample.SampleArticle.isSample(articleId)) return@ListenTracker
            val context = appContext ?: return@ListenTracker
            val day = TimeUnit.MILLISECONDS.toDays(System.currentTimeMillis())
            // Review card: one moment per article per day. "Enjoying?": every counted listen is a success this session.
            if (CountedListens(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)).firstTime(articleId, day)) {
                RatingKit.recordSuccess(context)
            }
            Enjoy.recordSuccess(context, "listen_finished")
        }
        scope.launch {
            var failed = false
            states.collect { state ->
                tracker.onState(state)
                val nowFailed = state.status == AudioPlaybackStatus.ERROR
                if (nowFailed && !failed) onVisibleError()
                failed = nowFailed
            }
        }
    }

    /** A success other than listening. */
    fun recordSuccess() {
        appContext?.let {
            RatingKit.recordSuccess(it)
            Enjoy.recordSuccess(it, "voice_cloned")
        }
    }

    /** Where "Enjoying ReadAloud AI?" was offered (sent with every answer and event). */
    const val PLACEMENT_HOME = "home"
    const val PLACEMENT_LISTEN_DONE = "listen_finished"
    const val PLACEMENT_VOICE_CLONED = "voice_cloned"

    /**
     * From a screen at rest: asks only if a remembered success is waiting and the policy agrees. Then, at the same moment,
     * "Enjoying ReadAloud AI?" (RatingKit-Android :enjoy) at [placement]. The library owns eligibility, with no app-side
     * override: only in a session where a success was recorded, from the first one, at most once per session, 14 days after
     * Yes, 3 after No, next session after a dismissal; never in a session where the review flow was requested, the WhatsNew
     * card or the "What kept you away?" check-in showed. Feedback only: the answer never decides whether Play's review card shows.
     */
    fun askIfPending(activity: Activity?, placement: String) {
        if (appContext == null) return
        RatingKit.askIfPending(activity)
        if (activity != null && !FeedbackPrompts.returnPromptThisProcess) Enjoy.maybeShow(activity, placement)
    }

    fun onPurchase(activity: Activity) {
        if (appContext != null) RatingKit.trackPurchase(activity)
    }

    /** A visible failure: stay quiet for a while. */
    fun onVisibleError() {
        if (appContext != null) RatingKit.reportError()
    }
}
