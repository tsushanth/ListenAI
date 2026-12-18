package com.listenai.service.lifecycle

import android.content.Context
import android.os.Build
import com.kreativekoala.usersignal.AndroidSignalStores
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
 * (engine = no-op) while the lifecycle feature is off. The kit decides whether a request is allowed; a denial just means nothing is shown.
 */
object FeedbackPrompts {
    private val _pending = MutableStateFlow<PromptHandle?>(null)
    val pending: StateFlow<PromptHandle?> = _pending.asStateFlow()

    @Volatile private var signals: Signals? = null
    @Volatile private var playing = false
    @Volatile private var uiVisible = false
    @Volatile private var deferredNoAudio = false

    /** True while a prompt can exist at all (feature on). The Settings row is shown only then. */
    fun isAvailable(): Boolean = LifecycleReporter.enabled && engine() != null

    /** Follows the player so no automatic prompt appears while audio plays. */
    fun watchPlayback(states: Flow<AudioPlaybackState>, scope: CoroutineScope) {
        scope.launch { states.collect { playing = it.status == AudioPlaybackStatus.PLAYING } }
    }

    /** Call from MainActivity.onCreate on a fresh launch (not a rotation). */
    fun onColdStart(context: Context, daysAway: Long?) {
        val e = engine(context) ?: return
        e.onSessionStart()
        flushAsync()
        if (daysAway != null && daysAway >= ReadAloudSignals.RETURN_AFTER_DAYS) request(ReadAloudSignals.TRIGGER_RETURN, FormFamily.RETURN, Origin.AUTOMATIC)
    }

    fun onNavigation() { signals?.onNavigation() }

    /** MainActivity onStart / onStop. A prompt is never raised while the app is in the background. */
    fun onUiVisible(visible: Boolean) {
        uiVisible = visible
        if (!visible) {
            _pending.value?.let { it.ignore() }
            _pending.value = null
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
    fun onSettingsRow() = request(ReadAloudSignals.TRIGGER_SETTINGS, FormFamily.EXIT, Origin.USER_REQUESTED)

    /** The account deletion finished and the user closed the confirmation. */
    fun onAccountDeleted() = request(ReadAloudSignals.TRIGGER_DELETE, FormFamily.EXIT, Origin.USER_ACTION)

    fun finished(handle: PromptHandle) {
        if (_pending.value === handle) _pending.value = null
        flushAsync()
    }

    private fun request(trigger: String, family: FormFamily, origin: Origin) {
        val e = signals ?: return
        if (!LifecycleReporter.enabled) return
        val ctx = buildMap {
            LifecycleReporter.lastScreen()?.let { put("screen", it) }
            LifecycleReporter.lastError()?.let { put("error", it) }
        }
        val r = try { e.requestPrompt(trigger, origin, family, PromptContext(ctx = ctx)) } catch (_: Throwable) { return }
        if (r is PromptResult.Granted) {
            _pending.value?.ignore()
            _pending.value = r.handle
        }
    }

    private fun flushAsync() {
        val e = signals ?: return
        Thread { try { e.flush() } catch (_: Throwable) {} }.apply { isDaemon = true }.start()
    }

    private fun engine(context: Context? = null): Signals? {
        signals?.let { return it }
        val c = context?.applicationContext ?: return null
        if (!LifecycleReporter.enabled) return null
        return synchronized(this) {
            signals ?: ReadAloudSignals.create(
                stores = AndroidSignalStores.create(c),
                transport = Transports.create(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY),
                installId = { LifecycleReporter.installId() ?: java.util.UUID.randomUUID().toString() },
                device = DeviceInfo(appVersion = BuildConfig.LIFECYCLE_VERSION, osSdk = Build.VERSION.SDK_INT, locale = java.util.Locale.getDefault().toLanguageTag()),
                host = ReadAloudSignals.busyWhenPlaying { playing },
            ).also { signals = it }
        }
    }
}
