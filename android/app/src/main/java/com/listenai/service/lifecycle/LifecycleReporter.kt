package com.listenai.service.lifecycle

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.listenai.BuildConfig
import com.listenai.service.AnalyticsConsent
import java.io.File
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Entry point for the install lifecycle record: session count, last screen, last error, and a heartbeat sent at most once per
 * UTC day by WorkManager (network required, never on the main thread, failures are silent and back off).
 *
 * Does nothing at all unless [LifecycleGate] says so: reader flavor, endpoint + key compiled in, the user's analytics
 * opt-in, and the switch on. Default OFF. Declining or withdrawing the analytics choice stops the work and deletes the local record.
 * Why this cannot see an uninstall itself: Android sends the app no signal when it is removed, so "gone" is inferred
 * server-side from missing heartbeats (see docs/uninstall-capture.md).
 */
object LifecycleReporter {
    private const val TAG = "Lifecycle"
    private const val PREFS = "lifecycle_flags"
    private const val WORK_DAILY = "lifecycle_heartbeat"
    private const val WORK_NOW = "lifecycle_heartbeat_now"

    @Volatile private var appCtx: Context? = null
    @Volatile private var recorder: LifecycleRecorder? = null
    @Volatile private var on = false
    @Volatile private var switchedOn = false
    @Volatile private var wasOn = false
    /** Cached at each [refresh] (every process start and every consent change); true until first computed = fail closed. */
    @Volatile private var allowStep = true

    val enabled: Boolean get() = on

    /** The switch (flag, endpoint, key) is on, whatever the user has agreed to: the consent screens then show the new wording. */
    val featureOn: Boolean get() = switchedOn

    /** How the person agreed ([ConsentBasis]), or null. Stored per install; wiped when the analytics choice is withdrawn. */
    private fun storedBasis(): String? = appCtx?.let { prefs(it).getString("ack_basis", null) }

    /** This phone's region needs an explicit Allow step (EU, EEA, UK, CH, or no usable country signal). Fails closed on any error. */
    val needsAllow: Boolean get() = allowStep

    /** The user accepted wording or a notice that names our own server, and it still counts for this region. */
    val wordingAcked: Boolean get() = ConsentBasis.satisfied(storedBasis(), needsAllow)

    /** Call when the user taps Allow (or switches the Settings toggle on). No-op while the feature is off. */
    fun acknowledgeWording() = acknowledge(ConsentBasis.ALLOW)

    /** Call when the person taps OK on the one-time notice (notice-only regions); since 2.15.11 not when it is merely shown. Capture starts now. No-op while the feature is off. */
    fun acknowledgeNotice() = acknowledge(ConsentBasis.NOTICE)

    private fun acknowledge(basis: String) {
        val c = appCtx ?: return
        if (!switchedOn) return
        // An Allow always wins over an earlier notice; a notice never replaces an Allow.
        if (storedBasis() == ConsentBasis.ALLOW && basis == ConsentBasis.NOTICE) { refresh(); return }
        prefs(c).edit().putString("ack_basis", basis).apply()
        refresh()
    }

    private fun regionNeedsAllow(c: Context): Boolean = try {
        val tm = c.getSystemService(Context.TELEPHONY_SERVICE) as? android.telephony.TelephonyManager
        val sys = android.content.res.Resources.getSystem().configuration.locales
        val signals = ArrayList<String?>()
        signals += Locale.getDefault().country
        for (i in 0 until sys.size()) signals += sys.get(i).country
        signals += tm?.simCountryIso
        signals += tm?.networkCountryIso
        ConsentRegion.needsAllow(signals)
    } catch (t: Throwable) {
        true
    }

    /** Call once from Application.onCreate, after AnalyticsConsent.init. Cheap; never throws. */
    fun init(context: Context) {
        appCtx = context.applicationContext
        refresh()
    }

    /** Recomputes the gate and schedules or cancels the daily work. Call after the consent or the remote flag changes. */
    fun refresh() {
        val c = appCtx ?: return
        try {
            allowStep = regionNeedsAllow(c)
            val voice = BuildConfig.FLAVOR == "voice"
            switchedOn = LifecycleGate.featureOn(voice, BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY, opt(c, "override"), opt(c, "remote"), BuildConfig.LIFECYCLE_DEFAULT)
            on = LifecycleGate.active(
                voiceFlavor = voice,
                baseUrl = BuildConfig.LIFECYCLE_BASE_URL, appKey = BuildConfig.LIFECYCLE_APP_KEY,
                consentGranted = AnalyticsConsent.get()?.isGranted == true, wordingAcked = wordingAcked,
                override = opt(c, "override"), remote = opt(c, "remote"), buildDefault = BuildConfig.LIFECYCLE_DEFAULT,
            )
            val wm = WorkManager.getInstance(c)
            val justOn = on && !wasOn
            wasOn = on
            if (on) {
                wm.enqueueUniquePeriodicWork(
                    WORK_DAILY, ExistingPeriodicWorkPolicy.KEEP,
                    // 24 h period with a 6 h flex window: the phones of one day do not all call in the same minute.
                    PeriodicWorkRequestBuilder<HeartbeatWorker>(24, TimeUnit.HOURS, 6, TimeUnit.HOURS)
                        .setConstraints(constraints()).build()
                )
                // Just switched on (notice OK tapped, Allow tapped, Settings switch): make the id now and send the first heartbeat soon,
                // instead of waiting for the next cold start.
                if (justOn) recorder()?.let { r -> r.installId(); nudgeIfDue(r, System.currentTimeMillis()) }
            } else {
                wm.cancelUniqueWork(WORK_DAILY)
                wm.cancelUniqueWork(WORK_NOW)
            }
        } catch (t: Throwable) {
            on = false
            Log.d(TAG, "lifecycle off: ${t.message}")
        }
        FeedbackPrompts.onGateChanged()
    }

    /** The analytics choice changed. Withdrawing it removes the on-phone record too. */
    fun onConsentChanged(granted: Boolean) {
        if (!granted) {
            recorder?.wipe() ?: appCtx?.let { LifecycleRecorder(FileLifecycleStore(stateFile(it))).wipe() }
            appCtx?.let { prefs(it).edit().remove("ack_basis").apply() }
        }
        refresh()
    }

    /** Remote switch from `GET /api/config` -> `lifecycle.enabled`. An absent field clears it (back to the build default). */
    fun storeRemote(c: Context, configJson: String) {
        val v = LifecycleGate.parseRemote(configJson)
        prefs(c).edit().apply { if (v == null) remove("remote") else putBoolean("remote", v) }.apply()
        if (c.applicationContext === appCtx) refresh()
    }

    /** Once per cold start. Returns days since the previous cold start (null: first ever, or feature off). */
    fun onSessionStart(): Long? {
        if (!on) return null
        val r = recorder() ?: return null
        val now = System.currentTimeMillis()
        val gap = r.onSessionStart(now)
        nudgeIfDue(r, now)
        return gap
    }

    /** WorkManager's daily slot can be delayed for days by battery buckets; a cold start (or switching on) nudges one run. */
    private fun nudgeIfDue(r: LifecycleRecorder, now: Long) {
        if (!r.heartbeatDue(now)) return
        runCatching {
            WorkManager.getInstance(appCtx!!).enqueueUniqueWork(
                WORK_NOW, ExistingWorkPolicy.KEEP, OneTimeWorkRequestBuilder<HeartbeatWorker>().setConstraints(constraints()).build()
            )
        }
    }

    fun onScreen(route: String?) { if (on) recorder()?.onScreen(route) }
    fun onError(code: String) { if (on) recorder()?.onError(code) }
    fun lastScreen(): String? = if (on) recorder()?.snapshot()?.lastScreen else null
    fun lastError(): String? = if (on) recorder()?.snapshot()?.lastError else null

    /** The same random id the heartbeat uses, or null while the feature is off. Also becomes the feedback sig_id. */
    fun installId(): String? = if (on) recorder()?.installId() else null

    /** The user's reset: a new random id, local history cleared. */
    fun resetInstallId() { recorder()?.reset() }

    /** Debug/adb override. null = follow the remote value and the build default. */
    fun setOverride(c: Context, value: Boolean?) {
        prefs(c).edit().apply { if (value == null) remove("override") else putBoolean("override", value) }.apply()
        refresh()
    }

    /** Called by [HeartbeatWorker]. Blocking network; never throws. */
    internal fun runHeartbeat() {
        if (!on) return
        val c = appCtx ?: return
        val r = recorder() ?: return
        val now = System.currentTimeMillis()
        if (!r.heartbeatDue(now)) return
        val sender = HeartbeatSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY)
        if (!sender.configured) return
        val body = HeartbeatPayload.build(r.snapshot(), facts(c))
        LifecycleDeletion.afterHeartbeat(sender.send(body), r, now, ::stopCapture)
    }

    /**
     * Settings > "Delete my data". Blocking network call: run it off the main thread. Asks the server to delete every record for
     * this install id; only when the server confirms does capture switch off on this phone (the local id and counters are wiped).
     * A failure changes nothing, so the person can try again.
     */
    fun deleteMyData(): DeleteOutcome = LifecycleDeletion.deleteMyData(
        active = on, installId = recorder()?.snapshot()?.installId?.takeIf { it.isNotEmpty() },
        deleter = DataDeleter(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY), stopCapture = ::stopCapture,
    )

    /** Capture off on this device after a deletion (the person's, or the server's 410): same path as withdrawing the analytics choice. */
    private fun stopCapture() {
        val m = AnalyticsConsent.get()
        if (m != null) m.setGranted(false) else onConsentChanged(false)
    }

    private fun facts(c: Context): DeviceFacts {
        val info = try { c.packageManager.getPackageInfo(c.packageName, 0) } catch (e: PackageManager.NameNotFoundException) { null }
        val locale = Locale.getDefault()
        return DeviceFacts(
            appVersion = BuildConfig.LIFECYCLE_VERSION, versionCode = BuildConfig.VERSION_CODE, osSdk = Build.VERSION.SDK_INT,
            model = Build.MODEL ?: "", country = locale.country.takeIf { it.length == 2 }, lang = locale.language.takeIf { it.length in 2..3 },
            installedDay = info?.firstInstallTime?.takeIf { it > 0 }?.let { epochDay(it) },
            basis = storedBasis() ?: ConsentBasis.ALLOW,
            tags = try { com.kreativekoala.ratingkit.DeviceTags.fields(c) } catch (_: Throwable) { emptyMap() },
        )
    }

    private fun recorder(): LifecycleRecorder? {
        recorder?.let { return it }
        val c = appCtx ?: return null
        return synchronized(this) { recorder ?: LifecycleRecorder(FileLifecycleStore(stateFile(c))).also { recorder = it } }
    }

    /** noBackupFilesDir: not part of Auto Backup, so a restore onto a new phone starts a new install id (one record per install). */
    private fun stateFile(c: Context) = File(c.noBackupFilesDir, "lifecycle_v1.json")
    private fun constraints() = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build()
    private fun prefs(c: Context) = c.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun opt(c: Context, key: String): Boolean? = prefs(c).takeIf { it.contains(key) }?.getBoolean(key, false)
}

/** Runs [LifecycleReporter.runHeartbeat]. Always reports success: a failed heartbeat is retried by the recorder's own back-off, not by WorkManager. */
class HeartbeatWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        try { LifecycleReporter.runHeartbeat() } catch (_: Throwable) {}
        return Result.success()
    }
}
