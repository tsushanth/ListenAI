package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.BusyReason
import com.kreativekoala.usersignal.Clock
import com.kreativekoala.usersignal.FieldMode
import com.kreativekoala.usersignal.FormConfig
import com.kreativekoala.usersignal.FormFamily
import com.kreativekoala.usersignal.HostState
import com.kreativekoala.usersignal.Localized
import com.kreativekoala.usersignal.Option
import com.kreativekoala.usersignal.Question
import com.kreativekoala.usersignal.QuestionType
import com.kreativekoala.usersignal.SignalConfig
import com.kreativekoala.usersignal.SignalEngine
import com.kreativekoala.usersignal.SignalStores
import com.kreativekoala.usersignal.Signals
import com.kreativekoala.usersignal.SystemClock
import com.kreativekoala.usersignal.Transport
import com.kreativekoala.usersignal.DeviceInfo

/**
 * ReadAloud's feedback forms for UserSignalKit. One question each (single choice) plus an optional note. The kit's own
 * floors apply on top: at most one prompt per session, 3 days between prompts, 14 days snooze after a dismissal, never while
 * audio plays or text is being typed, answers capped at 1 per form per day.
 *
 * Trigger ids are the contract with the app's hooks ([FeedbackPrompts]); option ids are the allow-list the server stores.
 */
object ReadAloudSignals {
    const val TRIGGER_TTS_NO_AUDIO = "tts_no_audio"
    const val TRIGGER_RETURN = "return_after_inactivity"
    const val TRIGGER_SETTINGS = "settings_feedback"
    const val TRIGGER_DELETE = "delete_account"
    const val TRIGGER_CANCEL = "cancel_subscription"

    /** Days away before the "welcome back" question may appear on the next open. */
    const val RETURN_AFTER_DAYS = 14L

    private fun chips(id: String, prompt: String, vararg options: Pair<String, String>) = Question(
        id = id, type = QuestionType.CHIPS, prompt = Localized.en(prompt),
        options = options.map { (oid, label) -> Option(oid, Localized.en(label)) },
    )

    fun config(): SignalConfig = SignalConfig(
        app = HeartbeatPayload.APP,
        forms = listOf(
            FormConfig(
                id = "friction_tts_no_audio", family = FormFamily.FRICTION, triggers = setOf(TRIGGER_TTS_NO_AUDIO),
                questions = listOf(
                    chips(
                        "what_happened", "Reading aloud did not work. What happened?",
                        "no_sound" to "No sound came out", "too_slow" to "It was too slow",
                        "wrong_voice" to "Wrong voice or language", "other" to "Something else",
                    )
                ),
                maxShows = 2, note = FieldMode.OPTIONAL,
            ),
            FormConfig(
                id = "return_after_gap", family = FormFamily.RETURN, triggers = setOf(TRIGGER_RETURN),
                questions = listOf(
                    chips(
                        "kept_away", "Welcome back. What kept you away?",
                        "was_broken" to "It was not working well", "forgot" to "I forgot about it",
                        "other_app" to "I used another app", "busy" to "Just busy",
                    )
                ),
                maxShows = 1, note = FieldMode.OPTIONAL,
            ),
            FormConfig(
                id = "exit_settings", family = FormFamily.EXIT, triggers = setOf(TRIGGER_SETTINGS),
                questions = listOf(
                    chips(
                        "not_working", "What is not working for you?",
                        "no_sound" to "Sound or playback", "voices" to "The voices", "too_slow" to "Speed",
                        "price" to "The price", "missing_feature" to "Something is missing", "other" to "Something else",
                    )
                ),
                maxShows = 3, note = FieldMode.OPTIONAL,
            ),
            FormConfig(
                id = "exit_delete", family = FormFamily.EXIT, triggers = setOf(TRIGGER_DELETE),
                questions = listOf(
                    chips(
                        "why_leaving", "Why are you leaving?",
                        "not_working" to "It did not work", "voices" to "The voices", "price" to "The price",
                        "other_app" to "I found another app", "not_needed" to "I do not need it", "privacy" to "Privacy",
                        "other" to "Something else",
                    )
                ),
                maxShows = 1, note = FieldMode.OPTIONAL,
            ),
            FormConfig(
                id = "exit_cancel", family = FormFamily.EXIT, triggers = setOf(TRIGGER_CANCEL),
                questions = listOf(
                    chips(
                        "why_cancel", "Why are you cancelling?",
                        "not_working" to "It did not work well", "voices" to "The voices", "price" to "The price",
                        "free_enough" to "The free version is enough", "other_app" to "I found another app",
                        "not_needed" to "I do not need it", "other" to "Something else",
                    )
                ),
                maxShows = 1, note = FieldMode.OPTIONAL,
            ),
        ),
        funnelSteps = emptyList(),
        ctxKeys = listOf("screen", "error"),
        sendSigId = true,
        // The install id is the same random id as the heartbeat's, so feedback joins to the install's history.
    )

    /** Everything injectable so the JVM tests drive time, transport and the busy state. */
    fun create(
        stores: SignalStores,
        transport: Transport,
        installId: () -> String,
        device: DeviceInfo,
        host: HostState,
        clock: Clock = SystemClock,
    ): Signals = SignalEngine(
        config = config(), stores = stores, transport = transport, clock = clock, host = host, device = device,
        newId = installId,
    )

    fun busyWhenPlaying(playing: () -> Boolean) = HostState { if (playing()) setOf(BusyReason.PLAYING) else emptySet() }
}
