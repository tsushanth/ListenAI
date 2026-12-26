package com.listenai.service

import com.listenai.data.models.VoicePreset

/**
 * Feature-usage events sent to GA4 through [FirebaseAnalyticsHelper] (owner 2026-12-26, feature events wave).
 * Names and small fixed codes only: never article text, titles, voice names, voice ids or anything the user typed.
 * Like every GA4 event in this app they are dropped unless the user allowed usage statistics.
 */
object FeatureEvents {
    const val LIBRARY_OPENED = "library_opened"
    const val READ_TEXT_STARTED = "read_text_started"
    const val QUEUE_ADDED = "queue_added"
    const val VOICE_CHANGED = "voice_changed"
    const val VOICE_CLONING_STARTED = "voice_cloning_started"
    const val VOICE_CLONING_COMPLETED = "voice_cloning_completed"
    const val MARKETPLACE_OPENED = "marketplace_opened"

    /** Every name above; the unit test keeps them GA4-valid (<= 40 chars, letters/digits/underscore). */
    val ALL = listOf(
        LIBRARY_OPENED, READ_TEXT_STARTED, QUEUE_ADDED, VOICE_CHANGED,
        VOICE_CLONING_STARTED, VOICE_CLONING_COMPLETED, MARKETPLACE_OPENED
    )

    /** A fixed code for the kind of voice: cloned, character, built_in or other. Never the voice's name or id. */
    fun voiceKind(voice: VoicePreset): String = when {
        voice.id.startsWith("cloned_") -> "cloned"
        voice.isCharacterVoice -> "character"
        voice.isBuiltIn -> "built_in"
        else -> "other"
    }

    /** Params for [VOICE_CHANGED]: voice kind, provider enum name, and whether the audio is being regenerated. */
    fun voiceChangedParams(voice: VoicePreset, regenerate: Boolean): Map<String, String> = mapOf(
        "voice_kind" to voiceKind(voice),
        "provider" to voice.provider.name.lowercase(),
        "regenerate" to regenerate.toString()
    )

    /** Params for [VOICE_CLONING_STARTED] / [VOICE_CLONING_COMPLETED]: mode is "consent" or "attested". */
    fun cloningParams(attested: Boolean): Map<String, String> = mapOf("mode" to if (attested) "attested" else "consent")

    /** Params for [READ_TEXT_STARTED]: a length bucket of the recognized text, never the text. */
    fun readTextParams(chars: Int): Map<String, String> = mapOf("length_bucket" to lengthBucket(chars))

    fun lengthBucket(chars: Int): String = when { // i18n-ok: wire values, never shown
        chars <= 0 -> "0"
        chars < 200 -> "lt200"
        chars < 1000 -> "lt1k"
        chars < 5000 -> "lt5k"
        else -> "5k_plus" // i18n-ok
    }
}
