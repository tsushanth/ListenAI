package com.listenai.service.notification

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.listenai.MainActivity
import com.listenai.R
import com.listenai.data.local.ArticleDao
import com.listenai.service.FirebaseAnalyticsHelper
import com.listenai.service.playback.AudioPlaybackState
import com.listenai.service.playback.AudioPlaybackStatus
import com.listenai.service.playback.PlayerMode
import com.listenai.widget.ReadAloudWidget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import org.koin.core.context.GlobalContext
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * "Pick up where you left off" (proposed 2026-12-25, wording awaiting owner OK).
 *
 * An article paused (or stopped) in full-audio mode with more than 2 minutes left, and not played again, gets one local notice
 * the next day at the hour the user usually starts listening. At most once per article and at most 2 a week. Off switch:
 * Settings > Playback ("Continue-listening reminders"). The notice opens that article. Events (Firebase Analytics, names only):
 * notif_shown / notif_opened {kind=continue_listening}, notif_setting {kind, enabled}. No titles or text leave the phone.
 */
object ContinueListening {
    const val KIND = "continue_listening"
    const val EXTRA_NOTIF_KIND = "com.listenai.NOTIF_KIND"
    private const val CHANNEL = "continue_listening"
    private const val WORK = "continue_listening_reminder"
    internal const val PREFS = "continue_listening"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_PENDING_ID = "pending_article"
    private const val KEY_PENDING_MIN = "pending_minutes"
    private const val KEY_PENDING_AT = "pending_at"
    private const val KEY_NOTIFIED = "notified_articles"
    private const val KEY_SHOWN_AT = "shown_at"
    private const val KEY_HOURS = "start_hours"
    private const val KEY_LAST_HOUR_SLOT = "last_hour_slot"
    private const val NOTIF_ID_BASE = 7300

    private fun prefs(c: Context): SharedPreferences = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isEnabled(c: Context): Boolean = prefs(c).getBoolean(KEY_ENABLED, true)

    fun setEnabled(c: Context, on: Boolean) {
        prefs(c).edit().putBoolean(KEY_ENABLED, on).apply()
        if (!on) WorkManager.getInstance(c).cancelUniqueWork(WORK)
        FirebaseAnalyticsHelper.logNotifSetting(KIND, on)
    }

    /** Called from AudioPlaybackService: watches play/pause transitions. Never throws. */
    fun watch(context: Context, states: Flow<AudioPlaybackState>, scope: CoroutineScope) {
        val c = context.applicationContext
        scope.launch {
            var last: AudioPlaybackState? = null
            states.collect { s ->
                // Progress ticks while playing keep [last] at the latest playing snapshot, so a stop() (which resets the
                // state to empty, position 0) is judged on where playback really was.
                runCatching { onTransition(c, last, s, System.currentTimeMillis()) }
                last = s
            }
        }
    }

    private fun onTransition(c: Context, prev: AudioPlaybackState?, s: AudioPlaybackState, now: Long) {
        val p = prefs(c)
        if (s.status == AudioPlaybackStatus.PLAYING && prev?.status != AudioPlaybackStatus.PLAYING) {
            recordStartHour(p, now)
            if (s.articleId != null && s.articleId == p.getString(KEY_PENDING_ID, null)) clearPending(c)
            return
        }
        if (prev?.status != AudioPlaybackStatus.PLAYING) return
        if (s.status != AudioPlaybackStatus.PAUSED && s.status != AudioPlaybackStatus.IDLE) return
        val id = prev.articleId ?: return
        // Use the paused state's numbers when it still describes the same article, else the last playing snapshot.
        val snap = if (s.articleId == id && s.duration > 0) s else prev
        val remaining = snap.duration - snap.currentTime
        val notified = p.getStringSet(KEY_NOTIFIED, emptySet()) ?: emptySet()
        if (!Rules.qualifies(snap.playerMode == PlayerMode.FULL, remaining, id in notified)) return
        p.edit()
            .putString(KEY_PENDING_ID, id)
            .putInt(KEY_PENDING_MIN, Rules.minutesLeft(remaining))
            .putLong(KEY_PENDING_AT, now)
            .apply()
        if (!isEnabled(c)) return
        val fireAt = Rules.nextFireAt(now, Rules.usualHour(hours(p), hourOf(now)), TimeZone.getDefault())
        val req = OneTimeWorkRequestBuilder<ContinueListeningWorker>()
            .setInitialDelay(fireAt - now, TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(c).enqueueUniqueWork(WORK, ExistingWorkPolicy.REPLACE, req)
    }

    private fun clearPending(c: Context) {
        prefs(c).edit().remove(KEY_PENDING_ID).remove(KEY_PENDING_MIN).remove(KEY_PENDING_AT).apply()
        WorkManager.getInstance(c).cancelUniqueWork(WORK)
    }

    private fun hourOf(now: Long): Int = Calendar.getInstance().apply { timeInMillis = now }.get(Calendar.HOUR_OF_DAY)

    private fun hours(p: SharedPreferences): IntArray {
        val raw = p.getString(KEY_HOURS, null)?.split(',')?.mapNotNull { it.toIntOrNull() }
        return if (raw != null && raw.size == 24) raw.toIntArray() else IntArray(24)
    }

    /** One count per hour slot (day + hour), so a pause/resume burst does not outweigh other days. */
    private fun recordStartHour(p: SharedPreferences, now: Long) {
        val slot = now / TimeUnit.HOURS.toMillis(1)
        if (p.getLong(KEY_LAST_HOUR_SLOT, -1) == slot) return
        val h = hours(p)
        h[hourOf(now)]++
        p.edit().putString(KEY_HOURS, h.joinToString(",")).putLong(KEY_LAST_HOUR_SLOT, slot).apply()
    }

    fun canPost(c: Context): Boolean =
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(c).areNotificationsEnabled()

    /** Worker body: posts the notice if every rule still holds. Returns true when posted. */
    internal suspend fun fire(c: Context, now: Long = System.currentTimeMillis()): Boolean {
        val p = prefs(c)
        val id = p.getString(KEY_PENDING_ID, null) ?: return false
        val minutes = p.getInt(KEY_PENDING_MIN, 0)
        val dao = runCatching { GlobalContext.getOrNull()?.get<ArticleDao>() }.getOrNull()
        val article = runCatching { dao?.getArticleById(id) }.getOrNull()
        val shown = p.getString(KEY_SHOWN_AT, "")!!.split(',').mapNotNull { it.toLongOrNull() }
        val notified = p.getStringSet(KEY_NOTIFIED, emptySet()) ?: emptySet()
        val ok = Rules.shouldPost(
            switchOn = isEnabled(c),
            permitted = canPost(c),
            articleAvailable = article != null && !article.isCompleted && !article.isArchived,
            alreadyNotified = id in notified,
            shownTimes = shown,
            now = now,
        )
        // Whatever happens, this pause has had its one chance.
        p.edit().remove(KEY_PENDING_ID).remove(KEY_PENDING_MIN).remove(KEY_PENDING_AT).apply()
        if (!ok || article == null) return false
        ensureChannel(c)
        val req = NOTIF_ID_BASE + (id.hashCode() and 0x3FF)
        val open = Intent(c, MainActivity::class.java)
            .setAction(ReadAloudWidget.ACTION_RESUME)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(ReadAloudWidget.EXTRA_ARTICLE_ID, id)
            .putExtra(EXTRA_NOTIF_KIND, KIND)
        val pi = PendingIntent.getActivity(c, req, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(c.getString(R.string.notif_continue_title))
            .setContentText(c.getString(R.string.notif_continue_body, article.displayTitle, minutes))
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .build()
        return try {
            @Suppress("MissingPermission") // canPost checked in shouldPost
            NotificationManagerCompat.from(c).notify(req, n)
            p.edit()
                .putStringSet(KEY_NOTIFIED, (notified + id).toList().takeLast(500).toSet())
                .putString(KEY_SHOWN_AT, Rules.keepRecent(shown + now, now).joinToString(","))
                .apply()
            FirebaseAnalyticsHelper.logNotifShown(KIND)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    private fun ensureChannel(c: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = c.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, c.getString(R.string.notif_continue_setting_title), NotificationManager.IMPORTANCE_DEFAULT)
        )
    }

    /** MainActivity: a launch from one of the app's notices logs notif_opened {kind} once. Returns the kind, if any. */
    fun onLaunchIntent(intent: Intent?): String? {
        intent ?: return null
        val kind = intent.getStringExtra(EXTRA_NOTIF_KIND)
            ?: intent.getStringExtra(TTSNotificationService.EXTRA_NOTIFICATION_TYPE)
            ?: return null
        intent.removeExtra(EXTRA_NOTIF_KIND)
        intent.removeExtra(TTSNotificationService.EXTRA_NOTIFICATION_TYPE)
        FirebaseAnalyticsHelper.logNotifOpened(kind)
        return kind
    }

    /** Pure rules, unit tested. */
    object Rules {
        const val MIN_LEFT_SEC = 120.0
        const val MAX_PER_WEEK = 2
        val WEEK_MS = TimeUnit.DAYS.toMillis(7)
        const val DEFAULT_HOUR = 19

        fun qualifies(fullAudio: Boolean, remainingSec: Double, alreadyNotified: Boolean): Boolean =
            fullAudio && remainingSec > MIN_LEFT_SEC && !alreadyNotified

        fun minutesLeft(remainingSec: Double): Int = Math.round(remainingSec / 60.0).toInt()

        /** The hour with most listening starts; [fallback] (the pause hour) when nothing is known. Ties go to the later hour. */
        fun usualHour(hours: IntArray, fallback: Int): Int {
            val max = hours.maxOrNull() ?: 0
            if (max <= 0) return fallback.coerceIn(0, 23)
            return hours.indices.last { hours[it] == max }
        }

        /** Tomorrow (local time) at [hour]:00. */
        fun nextFireAt(now: Long, hour: Int, tz: TimeZone): Long {
            val cal = Calendar.getInstance(tz).apply {
                timeInMillis = now
                add(Calendar.DAY_OF_YEAR, 1)
                set(Calendar.HOUR_OF_DAY, hour.coerceIn(0, 23))
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
            }
            return cal.timeInMillis
        }

        fun keepRecent(times: List<Long>, now: Long): List<Long> = times.filter { now - it < WEEK_MS }

        fun shouldPost(
            switchOn: Boolean,
            permitted: Boolean,
            articleAvailable: Boolean,
            alreadyNotified: Boolean,
            shownTimes: List<Long>,
            now: Long,
        ): Boolean = switchOn && permitted && articleAvailable && !alreadyNotified && keepRecent(shownTimes, now).size < MAX_PER_WEEK
    }
}

class ContinueListeningWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        runCatching { ContinueListening.fire(applicationContext) }
        return Result.success()
    }
}
