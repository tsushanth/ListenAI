package com.listenai.service.lifecycle

import com.listenai.R

/**
 * Localized question and option texts for the feedback forms in [ReadAloudSignals]. The forms keep their English text (the kit's
 * fallback and what the JVM tests pin); the dialog asks here first. An unknown form or option returns null = use the English.
 */
object FeedbackText {
    private val prompts = mapOf(
        "friction_tts_no_audio" to R.string.feedback_q_friction,
        "return_after_gap" to R.string.feedback_q_return,
        "exit_settings" to R.string.feedback_q_settings,
        "exit_delete" to R.string.feedback_q_exit,
        "exit_cancel" to R.string.feedback_q_cancel,
    )

    private val options = mapOf(
        ("friction_tts_no_audio" to "no_sound") to R.string.feedback_o_no_sound_came_out,
        ("friction_tts_no_audio" to "too_slow") to R.string.feedback_o_too_slow,
        ("friction_tts_no_audio" to "wrong_voice") to R.string.feedback_o_wrong_voice,
        ("friction_tts_no_audio" to "other") to R.string.feedback_o_something_else,
        ("return_after_gap" to "was_broken") to R.string.feedback_o_not_working_well,
        ("return_after_gap" to "forgot") to R.string.feedback_o_forgot,
        ("return_after_gap" to "other_app") to R.string.feedback_o_used_another_app,
        ("return_after_gap" to "busy") to R.string.feedback_o_busy,
        ("exit_settings" to "no_sound") to R.string.feedback_o_sound_playback,
        ("exit_settings" to "voices") to R.string.feedback_o_voices,
        ("exit_settings" to "too_slow") to R.string.feedback_o_speed,
        ("exit_settings" to "price") to R.string.feedback_o_price,
        ("exit_settings" to "missing_feature") to R.string.feedback_o_missing,
        ("exit_settings" to "other") to R.string.feedback_o_something_else,
        ("exit_delete" to "not_working") to R.string.feedback_o_did_not_work,
        ("exit_delete" to "voices") to R.string.feedback_o_voices,
        ("exit_delete" to "price") to R.string.feedback_o_price,
        ("exit_delete" to "other_app") to R.string.feedback_o_found_another_app,
        ("exit_delete" to "not_needed") to R.string.feedback_o_not_needed,
        ("exit_delete" to "privacy") to R.string.feedback_o_privacy,
        ("exit_delete" to "other") to R.string.feedback_o_something_else,
        ("exit_cancel" to "not_working") to R.string.feedback_o_did_not_work,
        ("exit_cancel" to "voices") to R.string.feedback_o_voices,
        ("exit_cancel" to "price") to R.string.feedback_o_price,
        ("exit_cancel" to "other_app") to R.string.feedback_o_found_another_app,
        ("exit_cancel" to "not_needed") to R.string.feedback_o_not_needed,
        ("exit_cancel" to "other") to R.string.feedback_o_something_else,
    )

    fun prompt(formId: String): Int? = prompts[formId]
    fun option(formId: String, optionId: String): Int? = options[formId to optionId]

    /** For tests: every form and option in [ReadAloudSignals] has a resource. */
    internal fun promptIds(): Map<String, Int> = prompts
    internal fun optionIds(): Map<Pair<String, String>, Int> = options
}
