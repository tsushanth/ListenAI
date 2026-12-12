package com.listenai.service.update

import java.util.concurrent.TimeUnit

/**
 * Whether to offer the Google Play in-app update (flexible) right now. Pure, so every rule is a JVM test.
 *
 * The prompt is offered only when ALL of these hold:
 *  - the app was installed by Google Play (in-app updates do nothing for sideloaded builds);
 *  - Play reports an update and allows the flexible type for it;
 *  - the update has been out for at least [MIN_STALENESS_DAYS] days (Play reports null when it cannot tell: treated as old enough),
 *    so a bad release can be pulled before we nudge everyone;
 *  - we did not already prompt for this same version code within [REPROMPT_MILLIS];
 *  - [canInterrupt] says the user is not in the middle of something.
 */
object UpdatePromptPolicy {
    const val PLAY_INSTALLER = "com.android.vending"
    const val MIN_STALENESS_DAYS = 2
    val REPROMPT_MILLIS: Long = TimeUnit.DAYS.toMillis(7)

    /** Immediate (blocking) updates are only used for priority >= [IMMEDIATE_MIN_PRIORITY], and only while [IMMEDIATE_ENABLED]. Off by default. */
    const val IMMEDIATE_ENABLED = false
    const val IMMEDIATE_MIN_PRIORITY = 4

    /**
     * @param versionCode the version code Play offers (AppUpdateInfo.availableVersionCode), the key for the re-prompt window.
     * @param lastPromptedVersion version code of the last prompt, 0 if never.
     * @param lastPromptedAtMillis wall-clock time of the last prompt, 0 if never.
     */
    fun shouldPrompt(
        installerIsPlay: Boolean,
        updateAvailable: Boolean,
        flexibleAllowed: Boolean,
        stalenessDays: Int?,
        versionCode: Int,
        lastPromptedVersion: Int,
        lastPromptedAtMillis: Long,
        nowMillis: Long,
        canInterrupt: () -> Boolean = { true },
    ): Boolean {
        if (!installerIsPlay) return false
        if (!updateAvailable || !flexibleAllowed) return false
        if (stalenessDays != null && stalenessDays < MIN_STALENESS_DAYS) return false
        if (lastPromptedVersion == versionCode) {
            val sincePrompt = nowMillis - lastPromptedAtMillis
            if (sincePrompt in 0 until REPROMPT_MILLIS) return false
        }
        return canInterrupt()
    }

    /** True when the blocking flow may be used for this update. Never true while [IMMEDIATE_ENABLED] is false. */
    fun useImmediate(updatePriority: Int, immediateAllowed: Boolean): Boolean =
        IMMEDIATE_ENABLED && immediateAllowed && updatePriority >= IMMEDIATE_MIN_PRIORITY
}
