package com.listenai.service.update

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallState
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import com.google.android.play.core.ktx.requestAppUpdateInfo
import com.listenai.service.FirebaseAnalyticsHelper
import kotlinx.coroutines.launch

/**
 * Offers the Google Play in-app update (flexible) from [MainActivity]; see [UpdatePromptPolicy] for when.
 * Every failure (no Play, no network, a Play error) is logged and swallowed: this must never crash or block the app.
 *
 * Wiring: create it as a property of the activity (it registers the result launcher), call [onResume] and [onPause]
 * from the activity, and [onDestroy] from onDestroy. [onDownloaded] is told when an update is ready to install
 * (true) or no longer pending (false); the activity shows "Update ready / Restart" and calls [completeUpdate].
 */
class InAppUpdateManager(
    private val activity: ComponentActivity,
    private val canInterrupt: () -> Boolean,
    private val onDownloaded: (Boolean) -> Unit,
) {
    private val appContext: Context = activity.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private var manager: AppUpdateManager? = null
    private var listenerRegistered = false
    private var downloadedLogged = false

    /** Version code Play offered when the flow was started, kept to log the accept result. */
    private var pendingVersion = 0

    private val launcher = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        try {
            when (result.resultCode) {
                Activity.RESULT_OK -> {
                    FirebaseAnalyticsHelper.logUpdateEvent("update_accepted")
                    prefs.edit().putInt(KEY_ACCEPTED_VERSION, pendingVersion).apply()
                }
                Activity.RESULT_CANCELED -> Log.d(TAG, "Update declined")
                else -> Log.w(TAG, "Update flow failed: ${result.resultCode}")
            }
        } catch (e: Exception) {
            Log.w(TAG, "Update result handling failed", e)
        }
    }

    private val listener = InstallStateUpdatedListener { state: InstallState ->
        try {
            handleStatus(state.installStatus())
        } catch (e: Exception) {
            Log.w(TAG, "Install state handling failed", e)
        }
    }

    /** Call from the activity's onResume. */
    fun onResume() {
        try {
            val m = manager ?: AppUpdateManagerFactory.create(appContext).also { manager = it }
            logCompletedIfUpdated()
            activity.lifecycleScope.launch {
                try {
                    val info = m.requestAppUpdateInfo()
                    evaluate(m, info)
                } catch (e: Exception) {
                    // No Play, no network, not installed from Play: all expected, all ignored.
                    Log.d(TAG, "Update check skipped: ${e.javaClass.simpleName}: ${e.message}")
                }
            }
        } catch (e: Exception) {
            Log.d(TAG, "Update manager unavailable: ${e.message}")
        }
    }

    /** Call from the activity's onPause. The download carries on in Play; onResume picks the state up again. */
    fun onPause() = unregister()

    fun onDestroy() = unregister()

    /** Installs the downloaded update and restarts the app. */
    fun completeUpdate() {
        try {
            manager?.completeUpdate()
        } catch (e: Exception) {
            Log.w(TAG, "completeUpdate failed", e)
        }
    }

    private fun evaluate(m: AppUpdateManager, info: AppUpdateInfo) {
        // An update that finished downloading while the app was away: offer the restart again.
        if (info.installStatus() == InstallStatus.DOWNLOADED) {
            handleStatus(InstallStatus.DOWNLOADED)
            return
        }
        // A flexible download still running (we were backgrounded): follow it to the end.
        if (info.installStatus() == InstallStatus.DOWNLOADING || info.installStatus() == InstallStatus.PENDING) {
            register(m)
            return
        }

        val immediate = UpdatePromptPolicy.useImmediate(info.updatePriority(), info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))
        val type = if (immediate) AppUpdateType.IMMEDIATE else AppUpdateType.FLEXIBLE
        val now = System.currentTimeMillis()
        val offer = UpdatePromptPolicy.shouldPrompt(
            installerIsPlay = installedByPlay(),
            updateAvailable = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE,
            flexibleAllowed = info.isUpdateTypeAllowed(type),
            stalenessDays = info.clientVersionStalenessDays(),
            versionCode = info.availableVersionCode(),
            lastPromptedVersion = prefs.getInt(KEY_PROMPTED_VERSION, 0),
            lastPromptedAtMillis = prefs.getLong(KEY_PROMPTED_AT, 0L),
            nowMillis = now,
            canInterrupt = canInterrupt,
        )
        if (!offer) return

        pendingVersion = info.availableVersionCode()
        // Record first: a crash or a declined dialog must not bring the prompt back on every resume.
        prefs.edit().putInt(KEY_PROMPTED_VERSION, pendingVersion).putLong(KEY_PROMPTED_AT, now).apply()
        if (type == AppUpdateType.FLEXIBLE) register(m)
        downloadedLogged = false
        val started = m.startUpdateFlowForResult(info, launcher, AppUpdateOptions.newBuilder(type).build())
        if (started) FirebaseAnalyticsHelper.logUpdateEvent("update_prompt_shown")
    }

    private fun handleStatus(status: Int) {
        when (status) {
            InstallStatus.DOWNLOADED -> {
                if (!downloadedLogged) {
                    downloadedLogged = true
                    FirebaseAnalyticsHelper.logUpdateEvent("update_downloaded")
                }
                onDownloaded(true)
            }
            InstallStatus.INSTALLED, InstallStatus.FAILED, InstallStatus.CANCELED -> {
                onDownloaded(false)
                unregister()
            }
        }
    }

    private fun register(m: AppUpdateManager) {
        if (listenerRegistered) return
        m.registerListener(listener)
        listenerRegistered = true
    }

    private fun unregister() {
        if (!listenerRegistered) return
        try {
            manager?.unregisterListener(listener)
        } catch (e: Exception) {
            Log.w(TAG, "unregisterListener failed", e)
        }
        listenerRegistered = false
    }

    /** After a restart into the new version, count the accepted update as completed (once). */
    private fun logCompletedIfUpdated() {
        val accepted = prefs.getInt(KEY_ACCEPTED_VERSION, 0)
        if (accepted == 0) return
        val current = currentVersionCode()
        if (current >= accepted) {
            prefs.edit().remove(KEY_ACCEPTED_VERSION).apply()
            FirebaseAnalyticsHelper.logUpdateEvent("update_completed")
        }
    }

    @Suppress("DEPRECATION")
    private fun currentVersionCode(): Int = try {
        val info = appContext.packageManager.getPackageInfo(appContext.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt() else info.versionCode
    } catch (e: Exception) {
        Log.w(TAG, "Could not read the version code: ${e.message}")
        0
    }

    @Suppress("DEPRECATION")
    private fun installedByPlay(): Boolean = try {
        val pm = appContext.packageManager
        val installer = if (Build.VERSION.SDK_INT >= 30) {
            pm.getInstallSourceInfo(appContext.packageName).installingPackageName
        } else {
            pm.getInstallerPackageName(appContext.packageName)
        }
        installer == UpdatePromptPolicy.PLAY_INSTALLER
    } catch (e: PackageManager.NameNotFoundException) {
        false
    } catch (e: Exception) {
        Log.d(TAG, "Installer lookup failed: ${e.message}")
        false
    }

    private companion object {
        const val TAG = "InAppUpdate"
        const val PREFS = "in_app_update"
        const val KEY_PROMPTED_VERSION = "prompted_version"
        const val KEY_PROMPTED_AT = "prompted_at"
        const val KEY_ACCEPTED_VERSION = "accepted_version"
    }
}
