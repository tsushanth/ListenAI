package com.listenai.service.lifecycle

import android.content.Context
import android.os.Build
import com.kreativekoala.usersignal.AndroidSignalStores
import com.kreativekoala.usersignal.Answer
import com.kreativekoala.usersignal.AnswerResult
import com.kreativekoala.usersignal.DeviceInfo
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.Origin
import com.kreativekoala.usersignal.PromptHandle
import com.kreativekoala.usersignal.PromptContext
import com.kreativekoala.usersignal.PromptResult
import com.kreativekoala.usersignal.Signals
import com.kreativekoala.usersignal.Transports
import com.listenai.BuildConfig
import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * App-side glue for the feedback prompts: builds the engine when [LifecycleReporter] is on, turns app events into prompt
 * requests, and holds the one prompt the UI ([com.listenai.ui.feedback.FeedbackPromptHost]) should show. All of it is inert
 * (engine = no-op) while the lifecycle feature switch is off. Which questions need the usage-statistics opt-in: [FeedbackConsent]. The kit decides whether a request is allowed; a denial just means nothing is shown.
 */
object FeedbackPrompts {
    private val _pending = MutableStateFlow<PromptHandle?>(null)
    val pending: StateFlow<PromptHandle?> = _pending.asStateFlow()

    @Volatile private var signals: Signals? = null
    @Volatile private var playing = false
    @Volatile private var uiVisible = false
    @Volatile private var deferredNoAudio = false

    /**
     * True while a prompt can exist at all (feature switch on). The Settings row is shown only then. Since 2.15.10 (123) this no
     * longer needs the usage-statistics opt-in: the Settings row asks an exit question ([FeedbackConsent]).
     */
    fun isAvailable(): Boolean = LifecycleReporter.featureOn && engine() != null

    /** Follows the player so no automatic prompt appears while audio plays. */
    fun watchPlayback(states: Flow<AudioPlaybackState>, scope: CoroutineScope) {
        scope.launch { states.collect { playing = it.status == AudioPlaybackStatus.PLAYING } }
    }

    @Volatile private var appCtx: Context? = null
    private const val PREFS = "ra_feedback_prompts"
    private const val KEY_PENDING_TRIGGER = "pending_trigger"
    /** Last cold start, epoch ms. Kept on the phone only (never sent): the return question's gap when the daily record is off. */
    private const val KEY_LAST_OPEN = "last_open_ms"

    /** Call from MainActivity.onCreate on a fresh launch (not a rotation). */
    fun onColdStart(context: Context, daysAway: Long?) {
        appCtx = context.applicationContext
        val e = engine(context) ?: return
        e.onSessionStart()
        flushAsync()
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val localGap = FeedbackConsent.daysAway(prefs.getLong(KEY_LAST_OPEN, 0L), now)
        prefs.edit().putLong(KEY_LAST_OPEN, now).apply()
        // daysAway comes from the daily record (usage statistics on); without it, the phone-only last-open time.
        val gap = daysAway ?: localGap
        if (gap != null && gap >= ReadAloudSignals.RETURN_AFTER_DAYS) scheduleReturn(0)
    }

    // The kit refuses automatic prompts in the first 20 s of a session (and 10 s after a navigation, or while audio plays), so
    // asking at cold start was always refused and the "welcome back" question could never appear. Wait for the quiet period,
    // then retry every 10 s while the refusal is only about timing, for up to about 2.5 minutes of this session.
    private val main by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }
    private const val RETURN_FIRST_DELAY_MS = 21_000L
    private const val RETURN_RETRY_MS = 10_000L
    private const val RETURN_MAX_ATTEMPTS = 14
    private val RETRYABLE = setOf(
        com.kreativekoala.usersignal.DenyReason.SESSION_QUIET, com.kreativekoala.usersignal.DenyReason.NAVIGATION_QUIET,
        com.kreativekoala.usersignal.DenyReason.PERMISSION_QUIET, com.kreativekoala.usersignal.DenyReason.HOST_BUSY,
        com.kreativekoala.usersignal.DenyReason.PROMPT_ACTIVE,
    )

    /** True once the "What kept you away?" check-in was granted in this process ("Enjoying ReadAloud AI?" then stays away). */
    @Volatile var returnPromptThisProcess = false
        private set

    private fun scheduleReturn(attempt: Int) {
        if (attempt >= RETURN_MAX_ATTEMPTS) return
        main.postDelayed({
            // One automatic question per session: not after "Enjoying ReadAloud AI?" (or the WhatsNew card) showed.
            if (com.kreativekoala.ratingkit.RatingKit.otherPromptShownThisSession()) return@postDelayed
            val r = if (uiVisible) request(ReadAloudSignals.TRIGGER_RETURN, FormFamily.RETURN, Origin.AUTOMATIC) else null
            if (r is PromptResult.Granted) returnPromptThisProcess = true
            if (r == null || (r is PromptResult.Denied && r.reason in RETRYABLE)) scheduleReturn(attempt + 1)
        }, if (attempt == 0) RETURN_FIRST_DELAY_MS else RETURN_RETRY_MS)
    }

    fun onNavigation() { signals?.onNavigation() }

    /** MainActivity onStart / onStop. A prompt is never raised while the app is in the background. */
    fun onUiVisible(visible: Boolean) {
        uiVisible = visible
        if (!visible) {
            _pending.value?.let { it.ignore() }
            _pending.value = null
        } else if (takePendingTrigger() == ReadAloudSignals.TRIGGER_CANCEL) {
            // Back from Google Play's subscription page: one optional "Why are you cancelling?" (as VoxKey does it).
            request(ReadAloudSignals.TRIGGER_CANCEL, FormFamily.EXIT, Origin.USER_ACTION)
        } else if (deferredNoAudio) {
            deferredNoAudio = false
            request(ReadAloudSignals.TRIGGER_TTS_NO_AUDIO, FormFamily.FRICTION, Origin.AUTOMATIC)
        }
    }

    /** Reading aloud produced nothing (the same event that is reported as `tts_no_audio`). */
    fun onTtsNoAudio() {
        if (!LifecycleReporter.enabled) return
        if (uiVisible) request(ReadAloudSignals.TRIGGER_TTS_NO_AUDIO, FormFamily.FRICTION, Origin.AUTOMATIC) else deferredNoAudio = true
    }

    /** The user tapped the Settings row. */
    fun onSettingsRow() { request(ReadAloudSignals.TRIGGER_SETTINGS, FormFamily.EXIT, Origin.USER_REQUESTED) }

    /**
     * The user is about to open Google Play's subscription page (manage / cancel). The question waits until they come back to
     * the app ([onUiVisible]); stored on disk so it survives the process being killed while Play is in front.
     */
    fun onSubscriptionPageOpened(context: Context) {
        val c = context.applicationContext
        appCtx = c
        engine(c)
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PENDING_TRIGGER, ReadAloudSignals.TRIGGER_CANCEL).apply()
    }

    private fun takePendingTrigger(): String? {
        val prefs = appCtx?.getSharedPreferences(PREFS, Context.MODE_PRIVATE) ?: return null
        val t = prefs.getString(KEY_PENDING_TRIGGER, null) ?: return null
        prefs.edit().remove(KEY_PENDING_TRIGGER).apply()
        return t
    }

    /** The account deletion finished and the user closed the confirmation. */
    fun onAccountDeleted() { request(ReadAloudSignals.TRIGGER_DELETE, FormFamily.EXIT, Origin.USER_ACTION) }

    /**
     * The user picked an answer and tapped Send: the only way an answer leaves the phone. The id sent with it is chosen now
     * ([FeedbackConsent.sigId]): the install id with usage statistics on, otherwise a one-time random id.
     */
    fun answer(handle: PromptHandle, answer: Answer): AnswerResult {
        try { signals?.resetSigId() } catch (_: Throwable) {}
        return handle.answer(answer)
    }

    /** The usage-statistics gate changed (called from [LifecycleReporter.refresh]): prompt counters only with the opt-in. */
    fun onGateChanged() {
        try { signals?.setAggregateCountersEnabled(FeedbackConsent.countersAllowed(LifecycleReporter.enabled)) } catch (_: Throwable) {}
    }

    fun finished(handle: PromptHandle) {
        if (_pending.value === handle) _pending.value = null
        flushAsync()
    }

    /** Returns the kit's answer, or null when nothing was asked (feature off, engine missing, or the kit threw). */
    private fun request(trigger: String, family: FormFamily, origin: Origin): PromptResult? {
        val e = signals ?: return null
        if (!FeedbackConsent.mayAsk(family, LifecycleReporter.featureOn, LifecycleReporter.enabled)) return null
        val ctx = buildMap {
            LifecycleReporter.lastScreen()?.let { put("screen", it) }
            LifecycleReporter.lastError()?.let { put("error", it) }
        }
        val r = try { e.requestPrompt(trigger, origin, family, PromptContext(ctx = ctx)) } catch (_: Throwable) { return null }
        if (r is PromptResult.Granted) {
            _pending.value?.ignore()
            _pending.value = r.handle
        }
        return r
    }

    private fun flushAsync() {
        val e = signals ?: return
        Thread { try { e.flush() } catch (_: Throwable) {} }.apply { isDaemon = true }.start()
    }

    private fun engine(context: Context? = null): Signals? {
        signals?.let { return it }
        val c = context?.applicationContext ?: return null
        if (!LifecycleReporter.featureOn) return null
        return synchronized(this) {
            signals ?: ReadAloudSignals.create(
                stores = AndroidSignalStores.create(c),
                transport = Transports.create(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY),
                installId = { FeedbackConsent.sigId(LifecycleReporter.installId()) },
                device = DeviceInfo(appVersion = BuildConfig.LIFECYCLE_VERSION, osSdk = Build.VERSION.SDK_INT, locale = java.util.Locale.getDefault().toLanguageTag()),
                host = ReadAloudSignals.busyWhenPlaying { playing },
            ).also { engine ->
                engine.setAggregateCountersEnabled(FeedbackConsent.countersAllowed(LifecycleReporter.enabled))
                // Exit-question counts without the usage-statistics opt-in (ExitCounters; with the opt-in the kit sends them).
                ExitCounters.robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(c) } catch (_: Throwable) { null }
                engine.setEventListener { ev -> ExitCounters.onEvent(ev) { engine.isOptedOut() } }
                signals = engine
            }
        }
    }
}
