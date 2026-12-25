package com.listenai.service.lifecycle

import android.os.Build
import com.kreativekoala.usersignal.CounterEvent
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.Payload
import com.kreativekoala.usersignal.SignalEvent
import com.kreativekoala.usersignal.Transports
import com.listenai.BuildConfig
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Exit-question counts for people without the usage-statistics opt-in (owner 2026-12-25, coverage gap g5): the exit question
 * is asked of everyone since 2.15.10, but its shown / answered / dismissed / ignored counts were sent only with the opt-in, so
 * they undercounted. Same id-free daily counters as the other apps (app_lifecycle.prompt_counters, app "readaloud"): each event
 * adds 1 to a (day, family "exit", trigger, event) row. Trigger and event names only: no install id, no version, no text, no
 * chips (the picked choices travel only in the answer the person sends, as before).
 *
 * With the opt-in the kit's own aggregate counters already send these, so nothing is sent here then (no double count).
 * Nothing is sent from debug builds, the voice flavor, while the lifecycle switch is off, or after "don't ask again".
 * Robots and non-Play installs are tagged ".robot" on the trigger (RatingKit RobotDevice), never dropped.
 */
object ExitCounters {
    /** Should this kit event be counted here? Pure, for tests. */
    fun counts(family: FormFamily, debug: Boolean, voiceFlavor: Boolean, featureOn: Boolean, usageStatsOn: Boolean, optedOut: Boolean): Boolean =
        family == FormFamily.EXIT && !debug && !voiceFlavor && featureOn && !FeedbackConsent.countersAllowed(usageStatsOn) && !optedOut

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "exit-counters").apply { isDaemon = true } }
    @Volatile var robot: String? = null

    /** The kit's event listener (FeedbackPrompts.engine). Never throws. */
    fun onEvent(event: SignalEvent, optedOut: () -> Boolean) {
        try {
            if (!counts(event.family, BuildConfig.DEBUG, BuildConfig.FLAVOR == "voice", LifecycleReporter.featureOn,
                    LifecycleReporter.enabled, optedOut())) return
            if (Build.VERSION.SDK_INT < 26) return
            val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(event.atMillis))
            val payload = Payload.CounterPayload(CounterEvent(HeartbeatPayload.APP, day, FormFamily.EXIT,
                com.kreativekoala.ratingkit.RobotDevice.tagTrigger(event.trigger, robot), event.type))
            io.execute {
                try { Transports.create(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY).send(payload) } catch (_: Throwable) {}
            }
        } catch (_: Throwable) {
        }
    }
}
