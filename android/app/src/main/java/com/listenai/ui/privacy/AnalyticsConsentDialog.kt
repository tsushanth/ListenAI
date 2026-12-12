package com.listenai.ui.privacy

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.window.DialogProperties
import com.listenai.BuildConfig
import com.listenai.R
import com.listenai.service.AnalyticsConsent
import com.listenai.service.lifecycle.ConsentPrompt
import com.listenai.service.lifecycle.ConsentWording
import com.listenai.service.lifecycle.LifecycleReporter

/**
 * First-run (and once for existing installs) analytics choice. Shown while the choice is unset, and, only once the install
 * lifecycle feature is switched on, once more to people who agreed under the older Firebase-only wording.
 * While the feature is off the text is exactly the old Firebase wording. Both buttons have equal weight. Nothing is collected
 * before an answer; declining turns everything off.
 */
@Composable
fun AnalyticsConsentDialog() {
    if (BuildConfig.FLAVOR == "voice") return
    val manager = AnalyticsConsent.get() ?: return
    val state by manager.state.collectAsState()
    val featureOn = LifecycleReporter.featureOn
    if (ConsentWording.prompt(featureOn, state, LifecycleReporter.wordingAcked) == ConsentPrompt.NONE) return

    AlertDialog(
        onDismissRequest = {},
        properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
        title = { Text(stringResource(R.string.analytics_consent_title)) },
        text = { Text(stringResource(if (featureOn) R.string.analytics_consent_body_lifecycle else R.string.analytics_consent_body)) },
        confirmButton = {
            TextButton(onClick = {
                manager.setGranted(true)
                LifecycleReporter.acknowledgeWording()
            }) {
                Text(stringResource(R.string.analytics_consent_allow))
            }
        },
        dismissButton = {
            TextButton(onClick = { manager.setGranted(false) }) {
                Text(stringResource(R.string.analytics_consent_decline))
            }
        }
    )
}
