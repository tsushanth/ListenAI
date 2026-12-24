package com.listenai.service.lifecycle

import android.content.Context
import android.os.Build
import android.provider.Settings
import com.kreativekoala.ratingkit.RatingEvent
import com.kreativekoala.usersignal.CounterEvent
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.LifecycleEvent
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.Transports
import com.listenai.BuildConfig
import com.listenai.service.AnalyticsConsent
import com.listenai.service.ConsentState
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Play review card and "Enjoying ReadAloud AI?" events as id-free daily counters (Supabase app_lifecycle.prompt_counters,
 * app "readaloud"), so the card is measurable without an install id. Each event
 * adds 1 to a (day, family "pulse", trigger, event) row: no install id, no version, no text.
 *
 * Sent only from release builds of the reader flavor while the lifecycle switch is on (build default / remote
 * `lifecycle.enabled`), never before the user answered the usage-statistics choice or after they declined or turned it off. Store robots, emulators and non-Play installs are tagged ".robot" on the trigger (RatingKit RobotDevice), not dropped.
 * Fire and forget: a counter that cannot be sent (offline) is lost, so the counts are a floor.
 */
object RatingCounters {
    /** (trigger, event) for a RatingKit event, or null when it is not counted. */
    fun forRating(event: RatingEvent): Pair<String, LifecycleEvent>? = when (event) {
        is RatingEvent.AskAttempted -> "rating_ask" to LifecycleEvent.SHOWN
        is RatingEvent.FlowResult -> "rating_card" to if (event.likelyShown) LifecycleEvent.SHOWN else LifecycleEvent.IGNORED
        is RatingEvent.FlowRequestFailed -> "rating_request_failed" to LifecycleEvent.SHOWN
        // Why a due ask did not happen (too_early, cooldown, ask_gate, pending_expired, ...): one trigger per reason, so the
        // card's reach can be read without GA4 (2026-12-23).
        is RatingEvent.Blocked -> blockedTrigger(event.reason) to LifecycleEvent.SHOWN
        is RatingEvent.MomentRecorded, is RatingEvent.Eligible -> null
    }

    /** "rating_blocked_" + the reason in lower case, e.g. rating_blocked_too_early. */
    fun blockedTrigger(reason: RatingEvent.BlockReason): String = "rating_blocked_" + reason.name.lowercase(Locale.US)

    /** (trigger, event) for a RatingKit-Android :enjoy event, or null when it is not counted. [params] carries `step` for enjoy_abandoned. */
    fun forEnjoy(name: String, params: Map<String, String> = emptyMap()): Pair<String, LifecycleEvent>? = when (name) {
        "enjoy_prompt_shown" -> "enjoy" to LifecycleEvent.SHOWN
        "enjoy_yes" -> "enjoy_yes" to LifecycleEvent.ANSWERED
        "enjoy_no" -> "enjoy_no" to LifecycleEvent.ANSWERED
        "enjoy_dismissed" -> "enjoy" to LifecycleEvent.DISMISSED
        "enjoy_skip" -> "enjoy_feedback" to LifecycleEvent.DISMISSED
        "enjoy_feedback_sent" -> "enjoy_feedback_sent" to LifecycleEvent.ANSWERED
        "enjoy_email_opened" -> "enjoy_email_opened" to LifecycleEvent.ANSWERED
        "enjoy_abandoned" -> (if (params["step"] == "feedback") "enjoy_feedback" else "enjoy") to LifecycleEvent.IGNORED
        else -> null
    }

    /**
     * The send gate, pure so the JVM tests can pin it. Since 2.15.11 (owner decision 2026-12-23) also nothing while the
     * usage-statistics choice is still pending (UNSET): every region shows a notice or a choice while the switch is on, and
     * nothing is sent before the person has answered it.
     */
    fun allowed(debug: Boolean, voiceFlavor: Boolean, featureOn: Boolean, consent: ConsentState?, testLab: Boolean): Boolean =
        !debug && !voiceFlavor && featureOn && consent == ConsentState.GRANTED && !testLab

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "rating-counters").apply { isDaemon = true } }
    @Volatile private var testLab = false
    /** Why this install looks like a store robot or a non-Play install (RobotDevice), or null. Tagged on the trigger, never dropped. */
    @Volatile private var robot: String? = null
    /** Blocked reasons already sent today by this process: a blocked ask repeats at every placement, the count only needs one per day. */
    private val blockedSent = java.util.Collections.synchronizedSet(HashSet<String>())

    /** Call once from Application.onCreate, after LifecycleReporter.init. */
    fun init(context: Context) {
        testLab = try {
            Settings.System.getString(context.contentResolver, "firebase.test.lab") == "true"
        } catch (_: Throwable) { false }
        robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(context) } catch (_: Throwable) { null }
    }

    fun onRating(event: RatingEvent) { forRating(event)?.let { send(it) } }

    fun onEnjoy(name: String, params: Map<String, String> = emptyMap()) { forEnjoy(name, params)?.let { send(it) } }

    private fun send(counter: Pair<String, LifecycleEvent>) {
        val ok = allowed(
            debug = BuildConfig.DEBUG, voiceFlavor = BuildConfig.FLAVOR == "voice", featureOn = LifecycleReporter.featureOn,
            consent = AnalyticsConsent.get()?.state?.value, testLab = false,
        )
        if (!ok || Build.VERSION.SDK_INT < 26) return
        val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
        if (counter.first.startsWith("rating_blocked_") && !blockedSent.add("$day|${counter.first}")) return
        val payload = Payload.CounterPayload(CounterEvent(HeartbeatPayload.APP, day, FormFamily.PULSE, com.kreativekoala.ratingkit.RobotDevice.tagTrigger(counter.first, robot), counter.second))
        try {
            io.execute {
                try { Transports.create(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY).send(payload) } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {
        }
    }
}
