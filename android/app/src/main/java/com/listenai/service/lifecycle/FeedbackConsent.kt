package com.listenai.service.lifecycle

import com.kreativekoala.usersignal.FormFamily

/**
 * Which feedback questions need the usage-statistics opt-in (owner decision 2026-12-22, version 2.15.10 (123)).
 *
 * The exit questions (Settings row "Tell us what is not working", after account deletion, back from Google Play's
 * subscription page) and the return question ("Welcome back. What kept you away?") may be asked of everyone, whatever the
 * usage-statistics choice. Something is sent only when the person picks an answer and taps Send. For someone without the
 * opt-in that answer carries no install ID (a one-time random id instead), no last screen and no error code. From 2.15.15
 * (owner 2026-12-25) the exit question's id-free counts (shown / answered / dismissed / ignored) are sent for them too, by
 * [ExitCounters], like the other apps; the kit's own aggregate counters stay off for them.
 *
 * Everything else stays behind the opt-in: the question after a failed read (friction), the other prompt counters, the daily record.
 */
object FeedbackConsent {
    /** The families that may be asked without the usage-statistics opt-in. */
    val ASK_WITHOUT_USAGE_STATS: Set<FormFamily> = setOf(FormFamily.EXIT, FormFamily.RETURN)

    /** May a question of [family] be asked? [featureOn] = the lifecycle switch (flag, endpoint, key); [usageStatsOn] = opt-in and wording. */
    fun mayAsk(family: FormFamily, featureOn: Boolean, usageStatsOn: Boolean): Boolean =
        featureOn && (usageStatsOn || family in ASK_WITHOUT_USAGE_STATS)

    /** The kit's aggregate prompt counters are telemetry, not an answer: only with the opt-in. */
    fun countersAllowed(usageStatsOn: Boolean): Boolean = usageStatsOn

    /**
     * The id sent with an answer. With the opt-in: the install id, so the answer joins the install's daily record (as before).
     * Without it: a fresh random id used for this one answer only, linked to nothing.
     */
    fun sigId(installIdWhenOptedIn: String?, random: () -> String = { java.util.UUID.randomUUID().toString() }): String =
        installIdWhenOptedIn ?: random()

    private const val MS_PER_DAY = 86_400_000L

    /**
     * Whole days since the previous cold start, from a timestamp kept on the phone only (never sent). Used for the return
     * question when the daily record is off. null = no previous open known, or a clock set back.
     */
    fun daysAway(previousOpenMs: Long?, nowMs: Long): Long? {
        val prev = previousOpenMs ?: return null
        if (prev <= 0L || prev > nowMs) return null
        return (nowMs - prev) / MS_PER_DAY
    }
}
