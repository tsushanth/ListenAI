package com.listenai.ui.playback

/** Whether to start the Settings "Sleep timer default" when playback first begins in the player. */
object SleepTimerDefault {
    /**
     * Minutes to start, or null to leave the timer alone. Starts at most once per player session
     * ([alreadyApplied]), so auto-advanced chapters don't restart it and a timer the user cancelled stays off.
     * Never replaces a timer the user already set (minutes or end of chapter).
     */
    fun minutesToStart(
        defaultMinutes: Int,
        timerRemainingSeconds: Int?,
        stopAtEndOfArticle: Boolean,
        alreadyApplied: Boolean,
    ): Int? = when {
        alreadyApplied -> null
        defaultMinutes <= 0 -> null
        timerRemainingSeconds != null || stopAtEndOfArticle -> null
        else -> defaultMinutes
    }
}
